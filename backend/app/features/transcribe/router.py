"""Transcription & MIDI import vertical slice (with live progress tracking)."""

from __future__ import annotations

import importlib.util
import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
import numpy as np
from pydantic import BaseModel
import soundfile as sf

from app.core import db
from app.core.config import AUDIO_DIR, SCORES_DIR, ensure_data_dirs
from app.core.engine import (
    compute_waveform_peaks,
    get_transcriber,
    transcribe_with_fallback,
    transcriber_session,
)
from app.core.plugins import (
    ensure_ffmpeg_on_path,
    ffmpeg_friendly_message,
    find_ytdlp_js_runtimes,
    resolve_ffmpeg_exe,
)
from app.features.engrave.beat_tracker import detect_rubato_beat_grid
from app.features.engrave.musicxml_importer import import_musicxml_file
from app.features.engrave.service import ENGRAVER_VERSION, engrave_piano_score
from app.features.transcribe.omr_scanner import SUPPORTED_OMR_EXTS, scan_sheet_to_musicxml
from app.features.transcribe.stem_separator import (
    get_stem_model_label,
    isolate_piano_stem,
    normalize_stem_model,
)

router = APIRouter(prefix="/api/transcribe", tags=["transcribe"])


class UrlImportRequest(BaseModel):
    url: str
    title: Optional[str] = None
    tta: bool = False
    note_bias: Optional[float] = None
    extend_pedal: bool = True
    device: str = "cuda"
    quantize_grid: int = 4
    split_point: int = 60
    time_signature: str = "auto"
    show_chords: bool = True
    rubato_beat_track: bool = True
    isolate_piano: bool = False
    stem_model: str = "bs_roformer_sw"

_jobs_lock = threading.Lock()
_jobs: Dict[str, Dict[str, Any]] = {}


def _set_job(job_id: str, **updates: Any) -> None:
    with _jobs_lock:
        if job_id in _jobs:
            _jobs[job_id].update(updates)


def _format_notes_with_ids(raw_notes: List[Any]) -> List[Dict[str, Any]]:
    out = []
    for idx, n in enumerate(sorted(raw_notes, key=lambda x: (float(x.onset), int(x.pitch)))):
        out.append(
            {
                "id": f"n_{idx}",
                "pitch": int(n.pitch),
                "onset": round(float(n.onset), 4),
                "offset": round(float(n.offset), 4),
                "velocity": int(n.velocity),
                "hand": "R" if int(n.pitch) >= 60 else "L",
                "hand_locked": False,
            }
        )
    return out


def _downsample_pedals(pedals: np.ndarray, dt: float = 0.02, stride: int = 2) -> List[Dict[str, float]]:
    """Compact 25 Hz pedal curve for fast JSON transfer & smooth ribbon rendering."""
    if pedals is None or len(pedals) == 0:
        return []
    out = []
    for t in range(0, len(pedals), stride):
        sustain = float(pedals[t, 0]) if pedals.shape[1] > 0 else 0.0
        sostenuto = float(pedals[t, 1]) if pedals.shape[1] > 1 else 0.0
        soft = float(pedals[t, 2]) if pedals.shape[1] > 2 else 0.0
        out.append(
            {
                "time": round(t * dt, 3),
                "cc64": round(sustain, 3),
                "cc66": round(sostenuto, 3),
                "cc67": round(soft, 3),
            }
        )
    return out


_LOSSY_PRIMING_EXTS = {".mp3", ".m4a", ".aac", ".ogg", ".opus", ".webm"}


def _ensure_decodable_audio(audio_path: Path, song_id: str, job_id: str) -> Path:
    """Decode lossy formats (MP3/M4A/AAC/OGG/Opus/WEBM) to lossless FLAC via FFmpeg on ingest.

    Eliminates cross-decoder LAME/Xing priming delay offsets (12-51 ms) between `libsndfile`,
    `BS-Roformer`, `Resona-AMT`, and browser/WKWebView `decodeAudioData` so sample 0 matches
    identically across backend transcription and frontend playback.
    """
    ext = audio_path.suffix.lower()
    sf_readable = False
    try:
        sf.info(str(audio_path))
        sf_readable = True
    except Exception:
        sf_readable = False

    if sf_readable and ext not in _LOSSY_PRIMING_EXTS:
        return audio_path

    ffmpeg_exe = resolve_ffmpeg_exe()
    if not ffmpeg_exe:
        if sf_readable:
            return audio_path
        raise RuntimeError(
            f"Cannot decode '{audio_path.suffix}' directly without FFmpeg. {ffmpeg_friendly_message()}"
        )

    _set_job(
        job_id,
        status="queued",
        progress=8,
        stage=f"Normalizing {audio_path.suffix.upper().lstrip('.')} audio for sample-locked playback...",
    )
    flac_path = AUDIO_DIR / f"{song_id}.flac"
    if flac_path.resolve() == audio_path.resolve():
        flac_path = AUDIO_DIR / f"{song_id}_decoded.flac"

    cmd = [
        ffmpeg_exe,
        "-y",
        "-i",
        str(audio_path),
        "-vn",
        "-c:a",
        "flac",
        str(flac_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0 or not flac_path.exists() or flac_path.stat().st_size == 0:
        if sf_readable:
            flac_path.unlink(missing_ok=True)
            return audio_path
        err_tail = (proc.stderr or "").strip().splitlines()[-1:] or ["FFmpeg conversion failed."]
        raise RuntimeError(f"Could not decode '{audio_path.name}': {err_tail[0]}")

    if audio_path.exists() and audio_path.resolve() != flac_path.resolve():
        audio_path.unlink(missing_ok=True)
    return flac_path


def _parse_midi_notes_and_pedals(midi_path: Path):
    """Parse MIDI notes & sustain pedal; uses `resona_amt` if present, else `pretty_midi`."""
    try:
        from resona_amt.midi_utils import parse_piano_midi

        return parse_piano_midi(midi_path)
    except ImportError:
        from types import SimpleNamespace
        import pretty_midi

        pm = pretty_midi.PrettyMIDI(str(midi_path))
        notes = []
        pedals = []
        for inst in pm.instruments:
            if inst.is_drum:
                continue
            for n in inst.notes:
                if 21 <= n.pitch <= 108:
                    notes.append(
                        SimpleNamespace(
                            pitch=int(n.pitch),
                            onset=float(n.start),
                            offset=float(max(n.start + 0.04, n.end)),
                            velocity=int(n.velocity),
                        )
                    )
            for cc in inst.control_changes:
                if cc.number == 64:
                    pedals.append({"time": float(cc.time), "cc64": float(cc.value) / 127.0})
        notes.sort(key=lambda x: (x.onset, x.pitch))
        pedals.sort(key=lambda x: x["time"])
        return notes, pedals


def _run_transcription_job_inner(
    job_id: str,
    song_id: str,
    audio_path: Path,
    title: str,
    *,
    tta: bool,
    note_bias: Optional[float],
    extend_pedal: bool,
    device: str,
    quantize_grid: int,
    split_point: int,
    time_signature: str,
    show_chords: bool,
    rubato_beat_track: bool = True,
    isolate_piano: bool = False,
    stem_model: str = "bs_roformer_sw",
) -> None:
    try:
        ensure_ffmpeg_on_path()
        audio_path = _ensure_decodable_audio(audio_path, song_id, job_id)
        amt_audio_path = audio_path
        piano_stem_path: Optional[Path] = None
        norm_stem_model = normalize_stem_model(stem_model)

        if isolate_piano:
            label = get_stem_model_label(norm_stem_model)
            _set_job(job_id, status="loading_model", progress=10, stage=f"Preparing {label} piano stem separator...")
            target_stem = AUDIO_DIR / f"{song_id}_piano.flac"
            piano_stem_path = isolate_piano_stem(
                audio_path,
                target_stem,
                model_key=norm_stem_model,
                device=device,
                on_progress=lambda msg: _set_job(job_id, status="transcribing", progress=22, stage=msg),
            )
            amt_audio_path = piano_stem_path

        _set_job(
            job_id,
            status="loading_model",
            progress=36 if isolate_piano else 12,
            stage="Loading Resona-AMT V1.0 weights...",
        )
        transcriber = get_transcriber(device=device)

        _set_job(
            job_id,
            status="transcribing",
            progress=44 if isolate_piano else 28,
            stage="Extracting waveform preview...",
        )
        waveform = compute_waveform_peaks(audio_path, num_bars=240)

        mode_label = "Studio 3x TTA" if tta else "Fast 1-pass"
        src_label = "isolated piano stem" if isolate_piano else "piano audio"
        _set_job(
            job_id,
            status="transcribing",
            progress=54 if isolate_piano else 45,
            stage=f"Transcribing {src_label} ({mode_label} on {transcriber.device})...",
        )
        res, transcriber = transcribe_with_fallback(
            transcriber,
            amt_audio_path,
            on_retry=lambda msg: _set_job(job_id, stage=msg),
            output_midi=None,
            tta=tta,
            note_bias=note_bias,
            extend_pedal=extend_pedal,
        )

        pedals_compact = _downsample_pedals(res.pedals, dt=transcriber.cfg.audio.frame_duration_sec, stride=2)
        notes_list = _format_notes_with_ids(res.notes)

        beat_grid = None
        if rubato_beat_track:
            _set_job(job_id, status="engraving", progress=76, stage="Tracking rubato beats & downbeats (Beat This!)...")
            beat_grid = detect_rubato_beat_grid(
                notes_list,
                audio_path=audio_path,
                device=device,
                requested_time_sig=time_signature,
            )

        _set_job(job_id, status="engraving", progress=88, stage="Splitting hands & engraving Grand Staff...")
        engraved = engrave_piano_score(
            notes_list,
            title=title,
            time_signature=time_signature,
            quantize_grid=quantize_grid,
            split_point=split_point,
            show_chords=show_chords,
            show_fingerings=True,
            show_dynamics=True,
            pedals=pedals_compact,
            preserve_manual_hands=False,
            beat_grid=beat_grid,
        )

        xml_path = SCORES_DIR / f"{song_id}.musicxml"
        xml_path.write_text(engraved.musicxml, encoding="utf-8")
        db.save_song(
            {
                "id": song_id,
                "title": title,
                "created_at": time.time(),
                "duration_sec": round(res.duration_sec, 3),
                "bpm": engraved.bpm,
                "key_signature": engraved.key_signature,
                "time_signature": engraved.time_signature,
                "note_count": len(engraved.notes),
                "has_audio": True,
                "audio_path": str(audio_path),
                "piano_stem_path": str(piano_stem_path) if piano_stem_path else None,
                "favorite": False,
                "settings": {
                    "tta": tta,
                    "note_bias": transcriber.cfg.calibrated_note_bias if note_bias is None else note_bias,
                    "extend_pedal": extend_pedal,
                    "device": str(transcriber.device),
                    "quantize_grid": quantize_grid,
                    "split_point": split_point,
                    "show_chords": show_chords,
                    "rubato_beat_track": bool(engraved.beat_grid is not None),
                    "beat_source": engraved.beat_grid["source"] if engraved.beat_grid else "constant",
                    "isolate_piano": bool(piano_stem_path is not None),
                    "stem_model": norm_stem_model if piano_stem_path else None,
                    "elapsed_sec": round(res.elapsed_sec, 2),
                    "realtime_factor": round(res.realtime_factor, 1),
                    "engraver_version": ENGRAVER_VERSION,
                },
                "notes": engraved.notes,
                "pedals": pedals_compact,
                "measures": engraved.measures,
                "beat_grid": engraved.beat_grid,
                "waveform": waveform,
                "musicxml_path": str(xml_path),
            }
        )
        _set_job(
            job_id,
            status="done",
            progress=100,
            stage=f"Done! {len(engraved.notes)} notes transcribed in {res.elapsed_sec:.1f}s ({res.realtime_factor:.1f}x RT)",
            song_id=song_id,
        )
    except Exception as exc:
        _set_job(job_id, status="error", progress=100, stage="Transcription failed", error=str(exc))


def _run_transcription_job(*args: Any, **kwargs: Any) -> None:
    with transcriber_session():
        _run_transcription_job_inner(*args, **kwargs)


def _run_omr_scan_job(job_id: str, song_id: str, scan_path: Path, title: str) -> None:
    try:
        skipped_pages: List[int] = []
        xml_text = scan_sheet_to_musicxml(
            scan_path,
            title=title,
            on_progress=lambda pct, msg: _set_job(job_id, status="transcribing", progress=pct, stage=msg),
            skipped_pages_out=skipped_pages,
        )
        xml_path = SCORES_DIR / f"{song_id}.musicxml"
        xml_path.write_text(xml_text, encoding="utf-8")

        _set_job(job_id, status="engraving", progress=92, stage="Parsing scanned Grand Staff notes & timings...")
        imported = import_musicxml_file(xml_path, fallback_title=title)
        final_title = title.strip() if title.strip() else imported.title

        db.save_song(
            {
                "id": song_id,
                "title": final_title,
                "created_at": time.time(),
                "duration_sec": imported.duration_sec,
                "bpm": imported.bpm,
                "key_signature": imported.key_signature,
                "time_signature": imported.time_signature,
                "note_count": len(imported.notes),
                "has_audio": False,
                "audio_path": None,
                "piano_stem_path": None,
                "favorite": False,
                "settings": {
                    "source": "omr_scan",
                    "quantize_grid": 4,
                    "split_point": 60,
                    "show_chords": True,
                    "rubato_beat_track": False,
                },
                "notes": imported.notes,
                "pedals": [],
                "measures": imported.measures,
                "beat_grid": None,
                "waveform": imported.waveform,
                "musicxml_path": str(xml_path),
            }
        )
        skip_suffix = (
            f", skipped non-music page{'s' if len(skipped_pages) != 1 else ''} {', '.join(str(p) for p in skipped_pages)}"
            if skipped_pages
            else ""
        )
        _set_job(
            job_id,
            status="done",
            progress=100,
            stage=f"Scanned sheet music ({len(imported.notes)} notes, {len(imported.measures)} bars{skip_suffix})",
            song_id=song_id,
        )
    except Exception as exc:
        _set_job(job_id, status="error", progress=100, stage="Sheet scan failed", error=str(exc))
    finally:
        scan_path.unlink(missing_ok=True)


def _enqueue_omr_scan(file: UploadFile, title: Optional[str]) -> Dict[str, Any]:
    ensure_data_dirs()
    orig_name = file.filename or "sheet.pdf"
    ext = Path(orig_name).suffix.lower()
    if ext not in SUPPORTED_OMR_EXTS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported sheet format '{ext}'. Try PDF, PNG, JPG, or WEBP.",
        )
    clean_title = (title or Path(orig_name).stem).strip() or "Scanned Sheet Music"
    song_id = uuid.uuid4().hex[:12]
    job_id = uuid.uuid4().hex[:12]
    tmp_scan = SCORES_DIR / f"{song_id}_scan{ext}"
    with tmp_scan.open("wb") as f:
        shutil.copyfileobj(file.file, f)

    with _jobs_lock:
        _jobs[job_id] = {
            "job_id": job_id,
            "status": "queued",
            "progress": 6,
            "stage": "Queued for PDF / Photo sheet scanner...",
            "song_id": None,
            "error": None,
        }

    threading.Thread(
        target=_run_omr_scan_job,
        args=(job_id, song_id, tmp_scan, clean_title),
        daemon=True,
    ).start()
    return _jobs[job_id]


@router.post("")
async def start_transcription(
    file: UploadFile = File(...),
    title: Optional[str] = Form(None),
    tta: bool = Form(False),
    note_bias: Optional[float] = Form(None),
    extend_pedal: bool = Form(True),
    device: str = Form("cuda"),
    quantize_grid: int = Form(4),
    split_point: int = Form(60),
    time_signature: str = Form("auto"),
    show_chords: bool = Form(True),
    rubato_beat_track: bool = Form(True),
    isolate_piano: bool = Form(False),
    stem_model: str = Form("bs_roformer_sw"),
) -> Dict[str, Any]:
    """Upload audio (MP3/WAV/FLAC/OGG/M4A/WEBM), MIDI (.mid), or MusicXML (.musicxml/.xml/.mxl)."""
    ensure_data_dirs()
    orig_name = file.filename or "untitled.wav"
    ext = Path(orig_name).suffix.lower()
    clean_title = (title or Path(orig_name).stem).strip() or "Untitled Piano Piece"
    song_id = uuid.uuid4().hex[:12]
    job_id = uuid.uuid4().hex[:12]

    # Direct PDF / Photo OMR scan path (also available via POST /api/transcribe/scan)
    if ext in SUPPORTED_OMR_EXTS:
        return _enqueue_omr_scan(file, title)

    # Direct lossless MusicXML / .mxl import path (preserves original engraving verbatim!)
    if ext in (".musicxml", ".xml", ".mxl"):
        tmp_xml = SCORES_DIR / f"{song_id}_upload{ext}"
        with tmp_xml.open("wb") as f:
            shutil.copyfileobj(file.file, f)
        try:
            imported = import_musicxml_file(tmp_xml, fallback_title=clean_title)
        except Exception as exc:
            tmp_xml.unlink(missing_ok=True)
            raise HTTPException(
                status_code=400,
                detail=f"Could not read that MusicXML score ({exc}). Make sure it is a valid .musicxml or .mxl file.",
            )
        finally:
            tmp_xml.unlink(missing_ok=True)

        final_title = title.strip() if (title and title.strip()) else imported.title
        xml_path = SCORES_DIR / f"{song_id}.musicxml"
        xml_path.write_text(imported.musicxml, encoding="utf-8")
        db.save_song(
            {
                "id": song_id,
                "title": final_title,
                "created_at": time.time(),
                "duration_sec": imported.duration_sec,
                "bpm": imported.bpm,
                "key_signature": imported.key_signature,
                "time_signature": imported.time_signature,
                "note_count": len(imported.notes),
                "has_audio": False,
                "audio_path": None,
                "favorite": False,
                "settings": {
                    "source": "musicxml_import",
                    "quantize_grid": quantize_grid,
                    "split_point": split_point,
                    "show_chords": show_chords,
                    "rubato_beat_track": False,
                },
                "notes": imported.notes,
                "pedals": [],
                "measures": imported.measures,
                "beat_grid": None,
                "waveform": imported.waveform,
                "musicxml_path": str(xml_path),
            }
        )
        with _jobs_lock:
            _jobs[job_id] = {
                "job_id": job_id,
                "status": "done",
                "progress": 100,
                "stage": f"Imported MusicXML score ({len(imported.notes)} notes, original engraving preserved)",
                "song_id": song_id,
                "error": None,
            }
        return _jobs[job_id]

    # Direct MIDI import path (instant, no AI audio inference required!)
    if ext in (".mid", ".midi"):
        tmp_mid = AUDIO_DIR / f"{song_id}.mid"
        with tmp_mid.open("wb") as f:
            shutil.copyfileobj(file.file, f)
        try:
            raw_notes, raw_pedals = _parse_midi_notes_and_pedals(tmp_mid)
        finally:
            tmp_mid.unlink(missing_ok=True)

        notes_list = _format_notes_with_ids(raw_notes)
        duration_sec = max((n["offset"] for n in notes_list), default=4.0)
        beat_grid = (
            detect_rubato_beat_grid(notes_list, audio_path=None, requested_time_sig=time_signature)
            if rubato_beat_track
            else None
        )
        # Convert parsed CC64 pedal events to compact timeline samples before engraving
        pedals_compact = [
            {"time": round(float(p.time), 3), "cc64": round(float(p.value), 3), "cc66": 0.0, "cc67": 0.0}
            for p in raw_pedals
            if p.cc == 64
        ]

        engraved = engrave_piano_score(
            notes_list,
            title=clean_title,
            time_signature=time_signature,
            quantize_grid=quantize_grid,
            split_point=split_point,
            show_chords=show_chords,
            pedals=pedals_compact,
            preserve_manual_hands=False,
            beat_grid=beat_grid,
        )
        xml_path = SCORES_DIR / f"{song_id}.musicxml"
        xml_path.write_text(engraved.musicxml, encoding="utf-8")

        # Synthesize visual density bars for waveform scrubber on MIDI-only imports
        n_bars = 240
        density = [0.0] * n_bars
        for n in engraved.notes:
            b = min(n_bars - 1, max(0, int((n["onset"] / max(duration_sec, 0.1)) * n_bars)))
            density[b] += 1.0
        mx = max(density) or 1.0
        waveform = [round(d / mx, 3) for d in density]

        db.save_song(
            {
                "id": song_id,
                "title": clean_title,
                "created_at": time.time(),
                "duration_sec": round(duration_sec, 3),
                "bpm": engraved.bpm,
                "key_signature": engraved.key_signature,
                "time_signature": engraved.time_signature,
                "note_count": len(engraved.notes),
                "has_audio": False,
                "audio_path": None,
                "favorite": False,
                "settings": {
                    "source": "midi_import",
                    "quantize_grid": quantize_grid,
                    "split_point": split_point,
                    "show_chords": show_chords,
                    "rubato_beat_track": bool(engraved.beat_grid is not None),
                    "beat_source": engraved.beat_grid["source"] if engraved.beat_grid else "constant",
                    "engraver_version": ENGRAVER_VERSION,
                },
                "notes": engraved.notes,
                "pedals": pedals_compact,
                "measures": engraved.measures,
                "beat_grid": engraved.beat_grid,
                "waveform": waveform,
                "musicxml_path": str(xml_path),
            }
        )
        with _jobs_lock:
            _jobs[job_id] = {
                "job_id": job_id,
                "status": "done",
                "progress": 100,
                "stage": f"Imported {len(engraved.notes)} notes from MIDI",
                "song_id": song_id,
                "error": None,
            }
        return _jobs[job_id]

    if ext not in (".wav", ".flac", ".mp3", ".ogg", ".m4a", ".aac", ".webm", ".opus"):
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file format '{ext}'. Try MP3, WAV, FLAC, M4A, MIDI (.mid), or MusicXML (.musicxml/.mxl).",
        )

    dest_audio = AUDIO_DIR / f"{song_id}{ext}"
    with dest_audio.open("wb") as f:
        shutil.copyfileobj(file.file, f)

    with _jobs_lock:
        _jobs[job_id] = {
            "job_id": job_id,
            "status": "queued",
            "progress": 5,
            "stage": "Queued for Resona-AMT V1.0...",
            "song_id": None,
            "error": None,
        }

    t = threading.Thread(
        target=_run_transcription_job,
        args=(job_id, song_id, dest_audio, clean_title),
        kwargs={
            "tta": tta,
            "note_bias": note_bias,
            "extend_pedal": extend_pedal,
            "device": device,
            "quantize_grid": quantize_grid,
            "split_point": split_point,
            "time_signature": time_signature,
            "show_chords": show_chords,
            "rubato_beat_track": rubato_beat_track,
            "isolate_piano": isolate_piano,
            "stem_model": stem_model,
        },
        daemon=True,
    )
    t.start()
    return _jobs[job_id]


_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


def _strip_ansi(text: str) -> str:
    return _ANSI_RE.sub("", text or "").strip()


def _build_ytdlp_options(
    out_template: str,
    ffmpeg_exe: Optional[str],
    *,
    player_clients: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Build resilient yt-dlp options that avoid ffprobe dependency and enable local JS runtimes."""
    opts: Dict[str, Any] = {
        "format": "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best",
        "outtmpl": out_template,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "retries": 2,
        "fragment_retries": 2,
    }
    if ffmpeg_exe:
        ff_path = Path(ffmpeg_exe)
        opts["ffmpeg_location"] = str(ff_path.parent) if ff_path.name.lower() in ("ffmpeg", "ffmpeg.exe") else str(ff_path)

    js_runtimes = find_ytdlp_js_runtimes()
    if js_runtimes:
        opts["js_runtimes"] = js_runtimes
        if importlib.util.find_spec("yt_dlp_ejs") is None:
            opts["remote_components"] = ["ejs:github"]

    if player_clients:
        opts["extractor_args"] = {"youtube": {"player_client": list(player_clients)}}

    return opts


def _is_youtube_url(url: str) -> bool:
    low = (url or "").lower()
    return "youtube.com/" in low or "youtu.be/" in low or "music.youtube.com/" in low


def _run_url_import_job(job_id: str, song_id: str, req: UrlImportRequest) -> None:
    try:
        try:
            import yt_dlp  # type: ignore
        except ImportError:
            _set_job(
                job_id,
                status="error",
                progress=100,
                stage="YouTube / URL add-on not installed",
                error="Open the AI tab -> Local Add-Ons and click 'Install' on YouTube & Web Link Import first.",
            )
            return

        ffmpeg_exe = ensure_ffmpeg_on_path() or resolve_ffmpeg_exe()
        if not ffmpeg_exe:
            _set_job(
                job_id,
                status="error",
                progress=100,
                stage="FFmpeg required for web audio",
                error=ffmpeg_friendly_message(),
            )
            return

        url = req.url.strip()
        _set_job(job_id, status="queued", progress=8, stage="Fetching audio stream from link...")
        out_template = str(AUDIO_DIR / f"{song_id}.%(ext)s")

        # Let yt-dlp download the best audio container directly (no FFmpegExtractAudio postprocessor,
        # which otherwise requires `ffprobe` that imageio-ffmpeg does not ship). `_ensure_decodable_audio`
        # inside `_run_transcription_job` then decodes it cleanly to lossless FLAC with pure `ffmpeg`.
        info: Optional[Dict[str, Any]] = None
        last_exc: Optional[Exception] = None
        client_attempts: List[Optional[List[str]]] = [None]
        if _is_youtube_url(url):
            client_attempts.append(["android_vr", "tv", "web"])

        for attempt_idx, clients in enumerate(client_attempts):
            if attempt_idx > 0:
                _set_job(
                    job_id,
                    status="queued",
                    progress=10,
                    stage="Retrying YouTube stream with fallback client...",
                )
            ydl_opts = _build_ytdlp_options(out_template, ffmpeg_exe, player_clients=clients)
            try:
                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    info = ydl.extract_info(url, download=True)
                last_exc = None
                break
            except Exception as exc:
                last_exc = exc
                err_low = _strip_ansi(str(exc)).lower()
                # Only retry with alternate YouTube clients on extraction/challenge/403/format failures
                retryable = any(
                    tok in err_low
                    for tok in (
                        "403",
                        "po token",
                        "challenge",
                        "js runtime",
                        "format is not available",
                        "unable to extract",
                        "unable to fetch",
                        "unable to download",
                        "sign in",
                    )
                )
                if not retryable:
                    break

        if last_exc is not None:
            raise last_exc

        extracted_title = (
            req.title.strip()
            if (req.title and req.title.strip())
            else str((info or {}).get("title") or "Imported Piano Recording").strip()
        )
        matches = sorted(
            (p for p in AUDIO_DIR.glob(f"{song_id}.*") if not p.name.endswith(".part")),
            key=lambda p: p.stat().st_size,
            reverse=True,
        )
        if not matches:
            raise RuntimeError("Audio download finished but no audio file was created.")
        audio_path = matches[0]

        _run_transcription_job(
            job_id,
            song_id,
            audio_path,
            extracted_title,
            tta=req.tta,
            note_bias=req.note_bias,
            extend_pedal=req.extend_pedal,
            device=req.device,
            quantize_grid=req.quantize_grid,
            split_point=req.split_point,
            time_signature=req.time_signature,
            show_chords=req.show_chords,
            rubato_beat_track=req.rubato_beat_track,
            isolate_piano=req.isolate_piano,
            stem_model=req.stem_model,
        )
    except Exception as exc:
        msg = _strip_ansi(str(exc))
        low = msg.lower()
        if "ffmpeg" in low or "ffprobe" in low:
            msg = ffmpeg_friendly_message()
        elif any(tok in low for tok in ("po token", "js runtime", "challenge", "nsig", "requested format is not available")):
            msg = (
                f"{msg}. Open AI tab -> Local Add-Ons and click Install/Update on "
                "'YouTube & Web Link Import' to refresh yt-dlp and its JS challenge solver."
            )
        _set_job(job_id, status="error", progress=100, stage="Link import failed", error=msg)


@router.post("/url")
def start_url_transcription(req: UrlImportRequest) -> Dict[str, Any]:
    """Download audio from a YouTube/SoundCloud/web URL and transcribe it to Grand Staff."""
    url = req.url.strip()
    if not (url.startswith("http://") or url.startswith("https://")):
        raise HTTPException(status_code=400, detail="Please paste a valid http:// or https:// audio link.")

    ensure_data_dirs()
    song_id = uuid.uuid4().hex[:12]
    job_id = uuid.uuid4().hex[:12]
    with _jobs_lock:
        _jobs[job_id] = {
            "job_id": job_id,
            "status": "queued",
            "progress": 4,
            "stage": "Preparing web audio download...",
            "song_id": None,
            "error": None,
        }

    threading.Thread(target=_run_url_import_job, args=(job_id, song_id, req), daemon=True).start()
    return _jobs[job_id]


@router.post("/scan")
async def start_omr_scan(
    file: UploadFile = File(...),
    title: Optional[str] = Form(None),
) -> Dict[str, Any]:
    """Scan a PDF or photo of piano sheet music into an interactive Grand Staff score."""
    return _enqueue_omr_scan(file, title)


@router.get("/{job_id}")
def get_job_status(job_id: str) -> Dict[str, Any]:
    with _jobs_lock:
        job = _jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return job
