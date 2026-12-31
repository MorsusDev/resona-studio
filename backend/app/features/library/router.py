"""Local song library, audio streaming, note editing, and score re-engraving slice."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app.core import db
from app.core.config import SCORES_DIR
from app.features.engrave.beat_tracker import build_tapped_beat_grid, detect_rubato_beat_grid
from app.features.engrave.cleanup import detect_wrong_notes_in_measures
from app.features.engrave.musicxml_importer import update_musicxml_tempo
from app.features.engrave.service import ENGRAVER_VERSION, engrave_piano_score, transpose_key_name
from app.features.library.starter_pack import install_starter_repertoire
from app.features.practice.dtw_review import compare_take_against_reference

router = APIRouter(prefix="/api/songs", tags=["library"])


class NotePatch(BaseModel):
    id: str
    pitch: int
    onset: float
    offset: float
    velocity: int = 80
    hand: str = "R"
    hand_locked: bool = False
    hand_confidence: Optional[float] = None
    finger: Optional[int] = None
    finger_locked: bool = False
    deactivated: bool = False


class MeasureClefRule(BaseModel):
    start_bar: int
    end_bar: int
    staff: int = 2  # 1 = RH, 2 = LH
    clef: str = "G"  # "G" (treble) | "F" (bass)


class MeasureSplitRule(BaseModel):
    start_bar: int
    end_bar: int
    split_point: int = 60


class ScoreRules(BaseModel):
    """Clef and hand-split overrides that travel with a note edit, so undo restores both together."""

    staff1_clef: str = "G"
    staff2_clef: str = "auto"
    measure_clefs: List[MeasureClefRule] = []
    measure_split_points: List[MeasureSplitRule] = []


class UpdateNotesRequest(BaseModel):
    notes: List[NotePatch]
    re_engrave: bool = True
    rules: Optional[ScoreRules] = None


class ReEngraveRequest(BaseModel):
    title: Optional[str] = None
    bpm: Optional[float] = None
    key_signature: Optional[str] = None
    time_signature: str = "4/4"
    quantize_grid: int = 4
    split_point: int = 60
    show_chords: bool = True
    show_fingerings: bool = True
    show_dynamics: bool = True
    hand_size: str = "M"
    preserve_manual_hands: bool = True
    rubato_beat_track: bool = False
    transpose: int = 0
    auto_ottava: bool = True
    staff1_clef: str = "G"
    staff2_clef: str = "auto"
    measure_clefs: List[MeasureClefRule] = []
    measure_split_points: List[MeasureSplitRule] = []


class CleanupNotesRequest(BaseModel):
    start_bar: int = 1
    end_bar: Optional[int] = None
    staff: str = "both"  # "both" | "R" | "L"
    mode: str = "stem_ghosts"  # "stem_ghosts" | "stem_monophonic" | "quiet_notes"
    action: str = "preview"  # "preview" | "deactivate" | "delete" | "restore" | "delete_deactivated"
    vel_ratio: float = 0.62
    min_vel: int = 32


def _extra_engrave_opts(settings: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "transpose": max(-12, min(12, int(settings.get("transpose", 0) or 0))),
        "auto_ottava": bool(settings.get("auto_ottava", True)),
        "staff1_clef": str(settings.get("staff1_clef", "G") or "G"),
        "staff2_clef": str(settings.get("staff2_clef", "auto") or "auto"),
        "measure_clefs": list(settings.get("measure_clefs") or []),
        "measure_split_points": list(settings.get("measure_split_points") or []),
    }


class BookmarkItem(BaseModel):
    id: str
    time_sec: float
    label: str


class UpdateBookmarksRequest(BaseModel):
    bookmarks: List[BookmarkItem]


class UpdateMasteryRequest(BaseModel):
    mastery: Dict[str, float]


class AnnotationItem(BaseModel):
    id: str
    measure: int
    text: str = ""
    color: Optional[str] = None


class UpdateAnnotationsRequest(BaseModel):
    annotations: List[AnnotationItem]


class UpdateMetaRequest(BaseModel):
    status: Optional[str] = None
    tags: Optional[List[str]] = None


class PedalSamplePatch(BaseModel):
    time: float
    cc64: float = 0.0
    cc66: float = 0.0
    cc67: float = 0.0


class CompareTakeRequest(BaseModel):
    take_song_id: Optional[str] = None
    take_notes: Optional[List[NotePatch]] = None
    take_pedals: Optional[List[PedalSamplePatch]] = None
    start_sec: Optional[float] = None
    end_sec: Optional[float] = None


class TapBeatGridRequest(BaseModel):
    tap_times: List[float]
    time_signature: str = "4/4"
    snap_to_onsets: bool = True


class CreateMidiTakeRequest(BaseModel):
    title: str
    notes: List[NotePatch]
    bpm: Optional[float] = None
    time_signature: str = "4/4"


class CreateBlankSongRequest(BaseModel):
    title: str = "Untitled Piece"
    bpm: float = 100.0
    time_signature: str = "4/4"
    key_signature: str = "C Major"
    bars: int = 16


def _upgrade_song_engraving_if_needed(song: Dict[str, Any]) -> Dict[str, Any]:
    """Auto-upgrade cached Resona-engraved MusicXML from older engraver versions (e.g. missing accidentals).

    Never touches lossless external imports (`musicxml_import`, `omr_scan`) or blank sheets.
    """
    settings = dict(song.get("settings") or {})
    source = str(settings.get("source") or "")
    if source in ("musicxml_import", "omr_scan", "blank"):
        return song
    if int(settings.get("engraver_version", 1)) >= ENGRAVER_VERSION:
        return song
    notes = song.get("notes") or []
    if not notes:
        return song

    key_locked = bool(settings.get("key_locked")) or source == "starter-pack"
    use_bg = song.get("beat_grid") if settings.get("rubato_beat_track") else None
    engraved = engrave_piano_score(
        notes,
        title=song["title"],
        bpm=None if use_bg else song.get("bpm"),
        key_signature=song.get("key_signature") if key_locked else None,
        time_signature=song.get("time_signature") or "auto",
        quantize_grid=int(settings.get("quantize_grid", 4)),
        split_point=int(settings.get("split_point", 60)),
        show_chords=bool(settings.get("show_chords", True)),
        show_fingerings=bool(settings.get("show_fingerings", True)),
        show_dynamics=bool(settings.get("show_dynamics", True)),
        hand_size=str(settings.get("hand_size", "M")),
        pedals=song.get("pedals", []),
        preserve_manual_hands=True,
        beat_grid=use_bg,
        skip_hand_split=True,
        **_extra_engrave_opts(settings),
    )
    xml_path = Path(song["musicxml_path"]) if song.get("musicxml_path") else (SCORES_DIR / f"{song['id']}.musicxml")
    xml_path.write_text(engraved.musicxml, encoding="utf-8")

    settings["engraver_version"] = ENGRAVER_VERSION
    song["bpm"] = engraved.bpm
    song["key_signature"] = engraved.key_signature
    song["time_signature"] = engraved.time_signature
    song["notes"] = engraved.notes
    song["note_count"] = sum(1 for n in engraved.notes if not n.get("deactivated"))
    song["measures"] = engraved.measures
    song["beat_grid"] = engraved.beat_grid
    song["settings"] = settings
    song["musicxml"] = engraved.musicxml
    song["musicxml_path"] = str(xml_path)
    db.save_song(song)
    return song


@router.get("")
def get_songs() -> List[Dict[str, Any]]:
    return db.list_songs()


@router.get("/{song_id}")
def get_song_detail(song_id: str) -> Dict[str, Any]:
    song = db.get_song(song_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Song not found")
    song = _upgrade_song_engraving_if_needed(song)
    # Strip internal filesystem paths from client response
    song.pop("audio_path", None)
    song.pop("piano_stem_path", None)
    song.pop("musicxml_path", None)
    return song


@router.get("/{song_id}/audio")
def stream_song_audio(song_id: str, source: str = Query("mix")):
    song = db.get_song(song_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Song not found")
    if source == "piano":
        stem_path = song.get("piano_stem_path")
        if not stem_path:
            raise HTTPException(status_code=404, detail="Isolated piano stem not available for this song")
        p = Path(stem_path)
    else:
        if not song.get("audio_path"):
            raise HTTPException(status_code=404, detail="Audio file not available for this song")
        p = Path(song["audio_path"])
    if not p.exists():
        raise HTTPException(status_code=404, detail="Audio file missing on disk")
    return FileResponse(path=str(p), filename=p.name)


@router.put("/{song_id}/notes")
def update_song_notes(song_id: str, payload: UpdateNotesRequest) -> Dict[str, Any]:
    song = db.get_song(song_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Song not found")

    notes_dicts = [n.model_dump() for n in payload.notes]
    settings = dict(song.get("settings") or {})
    if payload.rules is not None:
        settings.update(payload.rules.model_dump())

    if payload.re_engrave:
        engraved = engrave_piano_score(
            notes_dicts,
            title=song["title"],
            bpm=song["bpm"],
            key_signature=song["key_signature"],
            time_signature=song["time_signature"],
            quantize_grid=int(settings.get("quantize_grid", 4)),
            split_point=int(settings.get("split_point", 60)),
            show_chords=bool(settings.get("show_chords", True)),
            show_fingerings=bool(settings.get("show_fingerings", True)),
            show_dynamics=bool(settings.get("show_dynamics", True)),
            hand_size=str(settings.get("hand_size", "M")),
            pedals=song.get("pedals", []),
            preserve_manual_hands=True,
            beat_grid=song.get("beat_grid") if settings.get("rubato_beat_track") else None,
            skip_hand_split=True,
            **_extra_engrave_opts(settings),
        )
        xml_path = Path(song["musicxml_path"]) if song.get("musicxml_path") else (SCORES_DIR / f"{song_id}.musicxml")
        xml_path.write_text(engraved.musicxml, encoding="utf-8")
        settings["engraver_version"] = ENGRAVER_VERSION
        song["notes"] = engraved.notes
        song["measures"] = engraved.measures
        song["settings"] = settings
        song["musicxml"] = engraved.musicxml
        song["musicxml_path"] = str(xml_path)
    else:
        song["notes"] = notes_dicts

    song["note_count"] = sum(1 for n in song["notes"] if not n.get("deactivated"))
    db.save_song(song)
    song.pop("audio_path", None)
    song.pop("piano_stem_path", None)
    song.pop("musicxml_path", None)
    return song


def _rescale_song_timing_for_bpm(song: Dict[str, Any], old_bpm: float, new_bpm: float) -> None:
    """Rescale timestamps proportionally when changing BPM on a non-audio score (OMR/MusicXML/MIDI/blank)."""
    if old_bpm <= 0 or new_bpm <= 0:
        return
    scale = float(old_bpm) / float(new_bpm)
    if abs(scale - 1.0) < 1e-4:
        return

    for n in song.get("notes") or []:
        onset = round(max(0.0, float(n["onset"]) * scale), 4)
        offset = round(max(onset + 0.04, float(n["offset"]) * scale), 4)
        n["onset"] = onset
        n["offset"] = offset

    for p in song.get("pedals") or []:
        if "time" in p:
            p["time"] = round(max(0.0, float(p["time"]) * scale), 3)

    for bm in song.get("bookmarks") or []:
        if "time_sec" in bm:
            bm["time_sec"] = round(max(0.0, float(bm["time_sec"]) * scale), 3)

    bpm_ratio = float(new_bpm) / float(old_bpm)
    for m in song.get("measures") or []:
        m_start = round(max(0.0, float(m["start_sec"]) * scale), 4)
        m_end = round(max(m_start + 0.08, float(m["end_sec"]) * scale), 4)
        m["start_sec"] = m_start
        m["end_sec"] = m_end
        if m.get("bpm") is not None:
            m["bpm"] = round(max(20.0, min(280.0, float(m["bpm"]) * bpm_ratio)), 2)

    bg = song.get("beat_grid")
    if isinstance(bg, dict) and bg:
        if isinstance(bg.get("beats"), list):
            bg["beats"] = [round(float(t) * scale, 4) for t in bg["beats"]]
        if isinstance(bg.get("downbeats"), list):
            bg["downbeats"] = [round(float(t) * scale, 4) for t in bg["downbeats"]]
        if isinstance(bg.get("measures"), list):
            for bm in bg["measures"]:
                bm["start_sec"] = round(max(0.0, float(bm["start_sec"]) * scale), 4)
                bm["end_sec"] = round(max(bm["start_sec"] + 0.08, float(bm["end_sec"]) * scale), 4)
                if bm.get("bpm") is not None:
                    bm["bpm"] = round(max(20.0, min(280.0, float(bm["bpm"]) * bpm_ratio)), 2)
        if bg.get("median_bpm") is not None:
            bg["median_bpm"] = round(float(new_bpm), 1)

    max_note_end = max((float(n["offset"]) for n in (song.get("notes") or [])), default=0.0)
    max_meas_end = max((float(m["end_sec"]) for m in (song.get("measures") or [])), default=0.0)
    base_end = max(max_note_end, max_meas_end, float(song.get("duration_sec") or 4.0) * scale)
    song["duration_sec"] = round(max(1.0, base_end + 0.4), 3)


def _is_lossless_tempo_only_change(song: Dict[str, Any], payload: ReEngraveRequest, settings: Dict[str, Any]) -> bool:
    """True when changing ONLY BPM/title on an imported MusicXML/OMR score without layout overrides."""
    source = str(settings.get("source") or "")
    if source not in ("musicxml_import", "omr_scan"):
        return False
    if bool(song.get("has_audio")):
        return False
    if payload.bpm is None or payload.bpm <= 20:
        return False
    if int(payload.transpose or 0) != int(settings.get("transpose", 0) or 0):
        return False
    if payload.rubato_beat_track != bool(settings.get("rubato_beat_track", False)):
        return False
    if payload.time_signature != (song.get("time_signature") or "4/4"):
        return False
    if (
        payload.key_signature
        and payload.key_signature.lower() != "auto"
        and payload.key_signature.strip().lower() != str(song.get("key_signature", "")).strip().lower()
    ):
        return False
    if int(payload.quantize_grid) != int(settings.get("quantize_grid", 4)):
        return False
    if int(payload.split_point) != int(settings.get("split_point", 60)):
        return False
    if str(payload.staff1_clef or "G") != str(settings.get("staff1_clef", "G") or "G"):
        return False
    if str(payload.staff2_clef or "auto") != str(settings.get("staff2_clef", "auto") or "auto"):
        return False
    if [r.model_dump() for r in payload.measure_clefs] != list(settings.get("measure_clefs") or []):
        return False
    if [r.model_dump() for r in payload.measure_split_points] != list(settings.get("measure_split_points") or []):
        return False
    return True


@router.post("/{song_id}/engrave")
def re_engrave_song(song_id: str, payload: ReEngraveRequest) -> Dict[str, Any]:
    song = db.get_song(song_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Song not found")

    new_title = payload.title.strip() if payload.title else song["title"]
    settings = dict(song.get("settings", {}))
    old_bpm = float(song.get("bpm") or 120.0)
    has_audio = bool(song.get("has_audio"))
    requested_bpm = float(payload.bpm) if (payload.bpm is not None and payload.bpm > 20) else None
    bpm_changed = requested_bpm is not None and abs(requested_bpm - old_bpm) >= 0.05

    # Lossless fast path: updating BPM (or title) on a MusicXML / OMR import scales playback timings
    # and patches `<metronome>` / `<sound tempo>` in place while keeping original beams, slurs & repeats intact.
    if bpm_changed and requested_bpm is not None and _is_lossless_tempo_only_change(song, payload, settings):
        _rescale_song_timing_for_bpm(song, old_bpm, requested_bpm)
        patched_xml = update_musicxml_tempo(
            song.get("musicxml", ""),
            requested_bpm,
            old_bpm=old_bpm,
            new_title=new_title,
        )
        xml_path = Path(song["musicxml_path"]) if song.get("musicxml_path") else (SCORES_DIR / f"{song_id}.musicxml")
        xml_path.write_text(patched_xml, encoding="utf-8")
        song["title"] = new_title
        song["bpm"] = round(requested_bpm, 1)
        song["musicxml"] = patched_xml
        song["musicxml_path"] = str(xml_path)
        db.save_song(song)
        song.pop("audio_path", None)
        song.pop("piano_stem_path", None)
        song.pop("musicxml_path", None)
        return song

    # On non-audio scores (OMR, MusicXML, MIDI, Blank), changing BPM also rescales playback note timings
    # so slowing 120 -> 65 BPM actually slows playback instead of only re-bucketing fast notes.
    if not has_audio and bpm_changed and requested_bpm is not None and not payload.rubato_beat_track:
        _rescale_song_timing_for_bpm(song, old_bpm, requested_bpm)

    beat_grid = None
    if payload.rubato_beat_track:
        cached_bg = song.get("beat_grid")
        if cached_bg and cached_bg.get("time_signature") == payload.time_signature:
            beat_grid = cached_bg
        else:
            audio_p = Path(song["audio_path"]) if song.get("audio_path") else None
            beat_grid = detect_rubato_beat_grid(
                song["notes"],
                audio_path=audio_p if (audio_p and audio_p.exists()) else None,
                requested_time_sig=payload.time_signature,
                fallback_bpm=float(payload.bpm or song["bpm"]),
            )

    prev_transpose = int(settings.get("transpose", 0) or 0)
    eff_transpose = max(-12, min(12, int(payload.transpose or 0)))

    # If Transpose changed while the user left Key Signature on the song's previous key,
    # shift the key signature automatically so C Major +2 becomes D Major instead of staying locked.
    eff_key_sig = payload.key_signature
    if (
        eff_transpose != prev_transpose
        and eff_key_sig
        and eff_key_sig.lower() != "auto"
        and eff_key_sig.strip().lower() == str(song.get("key_signature", "")).strip().lower()
    ):
        eff_key_sig = transpose_key_name(eff_key_sig, eff_transpose - prev_transpose)

    mc_dicts = [r.model_dump() for r in payload.measure_clefs]
    ms_dicts = [r.model_dump() for r in payload.measure_split_points]

    engraved = engrave_piano_score(
        song["notes"],
        title=new_title,
        bpm=None if payload.rubato_beat_track else payload.bpm,
        key_signature=eff_key_sig,
        time_signature=payload.time_signature,
        quantize_grid=payload.quantize_grid,
        split_point=payload.split_point,
        show_chords=payload.show_chords,
        show_fingerings=payload.show_fingerings,
        show_dynamics=payload.show_dynamics,
        hand_size=payload.hand_size,
        pedals=song.get("pedals", []),
        preserve_manual_hands=payload.preserve_manual_hands,
        beat_grid=beat_grid,
        transpose=eff_transpose,
        auto_ottava=payload.auto_ottava,
        staff1_clef=payload.staff1_clef,
        staff2_clef=payload.staff2_clef,
        measure_clefs=mc_dicts,
        measure_split_points=ms_dicts,
    )
    xml_path = Path(song["musicxml_path"]) if song.get("musicxml_path") else (SCORES_DIR / f"{song_id}.musicxml")
    xml_path.write_text(engraved.musicxml, encoding="utf-8")

    settings.update(
        {
            "quantize_grid": payload.quantize_grid,
            "split_point": payload.split_point,
            "show_chords": payload.show_chords,
            "show_fingerings": payload.show_fingerings,
            "show_dynamics": payload.show_dynamics,
            "hand_size": payload.hand_size,
            "rubato_beat_track": bool(engraved.beat_grid is not None),
            "beat_source": engraved.beat_grid["source"] if engraved.beat_grid else "constant",
            "key_locked": bool(eff_key_sig and eff_key_sig.lower() != "auto"),
            "transpose": eff_transpose,
            "auto_ottava": payload.auto_ottava,
            "staff1_clef": payload.staff1_clef,
            "staff2_clef": payload.staff2_clef,
            "measure_clefs": mc_dicts,
            "measure_split_points": ms_dicts,
            "engraver_version": ENGRAVER_VERSION,
        }
    )
    song["title"] = new_title
    song["bpm"] = engraved.bpm
    song["key_signature"] = engraved.key_signature
    song["time_signature"] = engraved.time_signature
    song["notes"] = engraved.notes
    song["note_count"] = sum(1 for n in engraved.notes if not n.get("deactivated"))
    song["measures"] = engraved.measures
    song["beat_grid"] = engraved.beat_grid
    if not has_audio:
        max_note_end = max((float(n["offset"]) for n in engraved.notes), default=0.0)
        max_meas_end = max((float(m["end_sec"]) for m in engraved.measures), default=0.0)
        if max(max_note_end, max_meas_end) > 0:
            song["duration_sec"] = round(max(max_note_end, max_meas_end) + 0.4, 3)
    song["settings"] = settings
    song["musicxml"] = engraved.musicxml
    song["musicxml_path"] = str(xml_path)
    db.save_song(song)

    song.pop("audio_path", None)
    song.pop("piano_stem_path", None)
    song.pop("musicxml_path", None)
    return song


@router.post("/{song_id}/favorite")
def toggle_song_favorite(song_id: str) -> Dict[str, Any]:
    fav = db.toggle_favorite(song_id)
    if fav is None:
        raise HTTPException(status_code=404, detail="Song not found")
    return {"id": song_id, "favorite": fav}


@router.delete("/{song_id}")
def remove_song(song_id: str) -> Dict[str, Any]:
    ok = db.delete_song(song_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Song not found")
    return {"deleted": True, "id": song_id}


@router.put("/{song_id}/bookmarks")
def save_bookmarks(song_id: str, payload: UpdateBookmarksRequest) -> Dict[str, Any]:
    items = [b.model_dump() for b in payload.bookmarks]
    ok = db.update_bookmarks(song_id, items)
    if not ok:
        raise HTTPException(status_code=404, detail="Song not found")
    return {"id": song_id, "bookmarks": items}


@router.put("/{song_id}/mastery")
def save_mastery(song_id: str, payload: UpdateMasteryRequest) -> Dict[str, Any]:
    ok = db.update_mastery(song_id, payload.mastery)
    if not ok:
        raise HTTPException(status_code=404, detail="Song not found")
    return {"id": song_id, "mastery": payload.mastery}


@router.put("/{song_id}/annotations")
def save_annotations(song_id: str, payload: UpdateAnnotationsRequest) -> Dict[str, Any]:
    items = [a.model_dump() for a in payload.annotations]
    ok = db.update_annotations(song_id, items)
    if not ok:
        raise HTTPException(status_code=404, detail="Song not found")
    return {"id": song_id, "annotations": items}


@router.put("/{song_id}/meta")
def save_song_meta(song_id: str, payload: UpdateMetaRequest) -> Dict[str, Any]:
    valid_statuses = {"learning", "polishing", "repertoire"}
    clean_status = None
    if payload.status is not None:
        st = payload.status.strip().lower()
        if st not in valid_statuses:
            raise HTTPException(status_code=400, detail="Status must be learning, polishing, or repertoire")
        clean_status = st

    clean_tags = None
    if payload.tags is not None:
        seen = set()
        clean_tags = []
        for raw in payload.tags:
            t = raw.strip()
            if t and t.lower() not in seen:
                seen.add(t.lower())
                clean_tags.append(t[:24])
            if len(clean_tags) >= 10:
                break

    res = db.update_song_meta(song_id, status=clean_status, tags=clean_tags)
    if res is None:
        raise HTTPException(status_code=404, detail="Song not found")
    return res


@router.post("/{song_id}/compare-take")
def compare_midi_take(song_id: str, payload: CompareTakeRequest) -> Dict[str, Any]:
    ref_song = db.get_song(song_id)
    if ref_song is None:
        raise HTTPException(status_code=404, detail="Reference song not found")

    if payload.take_notes:
        take_notes = [n.model_dump() for n in payload.take_notes]
    elif payload.take_song_id:
        take_song = db.get_song(payload.take_song_id)
        if take_song is None:
            raise HTTPException(status_code=404, detail="Recorded take not found")
        take_notes = take_song.get("notes", [])
    else:
        raise HTTPException(status_code=400, detail="Provide take_song_id or take_notes to compare")

    take_pedals = [p.model_dump() for p in payload.take_pedals] if payload.take_pedals else None
    return compare_take_against_reference(
        ref_song.get("notes", []),
        take_notes,
        ref_song.get("measures", []),
        start_sec=payload.start_sec,
        end_sec=payload.end_sec,
        take_pedals=take_pedals,
    )


@router.post("/{song_id}/beat-grid/tap")
def apply_tapped_beat_grid(song_id: str, payload: TapBeatGridRequest) -> Dict[str, Any]:
    """Non-destructively realign barlines using user-tapped beat timestamps."""
    song = db.get_song(song_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Song not found")
    if len(payload.tap_times) < 4:
        raise HTTPException(status_code=400, detail="Tap at least 4 beats to build a beat grid")

    grid = build_tapped_beat_grid(
        payload.tap_times,
        song.get("notes", []),
        float(song.get("duration_sec", 30.0)),
        requested_time_sig=payload.time_signature or song.get("time_signature", "4/4"),
        snap_to_onsets=payload.snap_to_onsets,
        fallback_bpm=float(song.get("bpm", 110.0)),
    )
    if grid is None:
        raise HTTPException(status_code=400, detail="Could not derive a valid beat grid from those taps")

    settings = dict(song.get("settings", {}))
    engraved = engrave_piano_score(
        song["notes"],
        title=song["title"],
        bpm=None,
        key_signature=song["key_signature"],
        time_signature=grid["time_signature"],
        quantize_grid=int(settings.get("quantize_grid", 4)),
        split_point=int(settings.get("split_point", 60)),
        show_chords=bool(settings.get("show_chords", True)),
        show_fingerings=bool(settings.get("show_fingerings", True)),
        show_dynamics=bool(settings.get("show_dynamics", True)),
        hand_size=str(settings.get("hand_size", "M")),
        pedals=song.get("pedals", []),
        preserve_manual_hands=True,
        beat_grid=grid,
        skip_hand_split=True,
        **_extra_engrave_opts(settings),
    )
    xml_path = Path(song["musicxml_path"]) if song.get("musicxml_path") else (SCORES_DIR / f"{song_id}.musicxml")
    xml_path.write_text(engraved.musicxml, encoding="utf-8")

    settings["rubato_beat_track"] = True
    settings["beat_source"] = "user_tap"
    settings["engraver_version"] = ENGRAVER_VERSION
    song["bpm"] = engraved.bpm
    song["time_signature"] = engraved.time_signature
    song["notes"] = engraved.notes
    song["measures"] = engraved.measures
    song["beat_grid"] = grid
    song["settings"] = settings
    song["musicxml"] = engraved.musicxml
    song["musicxml_path"] = str(xml_path)
    db.save_song(song)

    song.pop("audio_path", None)
    song.pop("piano_stem_path", None)
    song.pop("musicxml_path", None)
    return song


@router.post("/midi-take")
def create_midi_take(payload: CreateMidiTakeRequest) -> Dict[str, Any]:
    """Save a live-recorded USB/on-screen MIDI take directly as a full interactive piece."""
    import time
    import uuid

    notes_dicts = [n.model_dump() for n in payload.notes]
    if not notes_dicts:
        raise HTTPException(status_code=400, detail="No MIDI notes captured")
    min_onset = min(float(n["onset"]) for n in notes_dicts)
    for n in notes_dicts:
        n["onset"] = round(max(0.0, float(n["onset"]) - min_onset), 4)
        n["offset"] = round(max(n["onset"] + 0.06, float(n["offset"]) - min_onset), 4)
    duration = max(float(n["offset"]) for n in notes_dicts) + 0.5

    song_id = uuid.uuid4().hex[:12]
    engraved = engrave_piano_score(
        notes_dicts,
        title=payload.title.strip() or "MIDI Take",
        bpm=payload.bpm,
        time_signature=payload.time_signature,
        quantize_grid=4,
        split_point=60,
        show_chords=True,
        show_fingerings=True,
        show_dynamics=True,
        preserve_manual_hands=False,
    )
    xml_path = SCORES_DIR / f"{song_id}.musicxml"
    xml_path.write_text(engraved.musicxml, encoding="utf-8")

    # Synthesize a subtle visual waveform envelope from note densities for the timeline scrubber
    n_bars = 240
    wf = [0.08] * n_bars
    for n in engraved.notes:
        b0 = max(0, min(n_bars - 1, int((float(n["onset"]) / max(0.5, duration)) * n_bars)))
        b1 = max(b0, min(n_bars - 1, int((float(n["offset"]) / max(0.5, duration)) * n_bars)))
        amp = 0.25 + 0.7 * (float(n.get("velocity", 80)) / 127.0)
        for bi in range(b0, b1 + 1):
            wf[bi] = max(wf[bi], round(amp, 3))

    song = {
        "id": song_id,
        "title": payload.title.strip() or "MIDI Take",
        "created_at": time.time(),
        "duration_sec": round(duration, 3),
        "bpm": engraved.bpm,
        "key_signature": engraved.key_signature,
        "time_signature": engraved.time_signature,
        "note_count": len(engraved.notes),
        "has_audio": False,
        "audio_path": None,
        "favorite": False,
        "settings": {
            "quantize_grid": 4,
            "split_point": 60,
            "show_chords": True,
            "show_fingerings": True,
            "show_dynamics": True,
            "hand_size": "M",
            "source": "midi-take",
            "engraver_version": ENGRAVER_VERSION,
        },
        "notes": engraved.notes,
        "pedals": [],
        "measures": engraved.measures,
        "waveform": wf,
        "bookmarks": [],
        "mastery": {},
        "musicxml": engraved.musicxml,
        "musicxml_path": str(xml_path),
    }
    db.save_song(song)
    song.pop("audio_path", None)
    song.pop("piano_stem_path", None)
    song.pop("musicxml_path", None)
    return song


@router.post("/blank")
def create_blank_song(payload: CreateBlankSongRequest) -> Dict[str, Any]:
    """Create a clean empty Grand Staff & Piano Roll track for free-play or composing."""
    import time
    import uuid

    clean_title = payload.title.strip() or "Untitled Piece"
    bpm = max(30.0, min(260.0, float(payload.bpm or 100.0)))
    bars = max(4, min(128, int(payload.bars or 16)))
    song_id = uuid.uuid4().hex[:12]

    engraved = engrave_piano_score(
        [],
        title=clean_title,
        bpm=bpm,
        key_signature=payload.key_signature or "C Major",
        time_signature=payload.time_signature or "4/4",
        quantize_grid=4,
        split_point=60,
        show_chords=True,
        show_fingerings=True,
        show_dynamics=True,
        preserve_manual_hands=True,
        min_measures=bars,
    )
    duration = float(engraved.measures[-1]["end_sec"]) if engraved.measures else round(bars * 4 * (60.0 / bpm), 3)
    xml_path = SCORES_DIR / f"{song_id}.musicxml"
    xml_path.write_text(engraved.musicxml, encoding="utf-8")

    song = {
        "id": song_id,
        "title": clean_title,
        "created_at": time.time(),
        "duration_sec": round(duration, 3),
        "bpm": engraved.bpm,
        "key_signature": engraved.key_signature,
        "time_signature": engraved.time_signature,
        "note_count": 0,
        "has_audio": False,
        "audio_path": None,
        "favorite": False,
        "settings": {
            "quantize_grid": 4,
            "split_point": 60,
            "show_chords": True,
            "show_fingerings": True,
            "show_dynamics": True,
            "hand_size": "M",
            "source": "blank",
        },
        "notes": [],
        "pedals": [],
        "measures": engraved.measures,
        "waveform": [0.06] * 240,
        "bookmarks": [],
        "mastery": {},
        "musicxml": engraved.musicxml,
        "musicxml_path": str(xml_path),
    }
    db.save_song(song)
    song.pop("audio_path", None)
    song.pop("piano_stem_path", None)
    song.pop("musicxml_path", None)
    return song


@router.post("/{song_id}/apply-pedal")
def apply_pedal_sustain(song_id: str, threshold: float = Query(0.5, ge=0.2, le=0.9)) -> Dict[str, Any]:
    """Extend a song's note offsets using its stored CC64 sustain pedal curve and re-engrave."""
    song = db.get_song(song_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Song not found")
    notes = song.get("notes") or []
    pedals = song.get("pedals") or []
    if not notes or not pedals:
        song.pop("audio_path", None)
        song.pop("piano_stem_path", None)
        song.pop("musicxml_path", None)
        return song

    # Build sustain-ON intervals [(t_down, t_up), ...]
    sustain_spans: List[tuple[float, float]] = []
    down_t: Optional[float] = None
    for p in sorted(pedals, key=lambda x: float(x.get("time", 0.0))):
        t = float(p.get("time", 0.0))
        v = float(p.get("cc64", 0.0))
        if v >= threshold and down_t is None:
            down_t = t
        elif v < threshold and down_t is not None:
            sustain_spans.append((down_t, t))
            down_t = None
    if down_t is not None:
        max_t = max((float(n["offset"]) for n in notes), default=down_t)
        sustain_spans.append((down_t, max(max_t, down_t)))

    by_pitch: Dict[int, List[Dict[str, Any]]] = {}
    for n in notes:
        by_pitch.setdefault(int(n["pitch"]), []).append(dict(n))

    extended: List[Dict[str, Any]] = []
    for pitch, p_notes in by_pitch.items():
        p_notes.sort(key=lambda x: float(x["onset"]))
        for idx, n in enumerate(p_notes):
            onset = float(n["onset"])
            new_off = float(n["offset"])
            for s_down, s_up in sustain_spans:
                if s_down <= new_off <= s_up:
                    new_off = max(new_off, s_up)
                    break
            if idx + 1 < len(p_notes):
                new_off = min(new_off, float(p_notes[idx + 1]["onset"]))
            n["offset"] = round(max(new_off, onset + 0.02), 4)
            extended.append(n)

    extended.sort(key=lambda x: (float(x["onset"]), int(x["pitch"])))

    settings = dict(song.get("settings") or {})
    settings["extend_pedal"] = True
    settings["engraver_version"] = ENGRAVER_VERSION

    engraved = engrave_piano_score(
        extended,
        title=song["title"],
        bpm=song.get("bpm"),
        key_signature=song.get("key_signature"),
        time_signature=song.get("time_signature", "4/4"),
        quantize_grid=int(settings.get("quantize_grid", 4)),
        split_point=int(settings.get("split_point", 60)),
        show_chords=bool(settings.get("show_chords", True)),
        show_fingerings=bool(settings.get("show_fingerings", True)),
        show_dynamics=bool(settings.get("show_dynamics", True)),
        hand_size=str(settings.get("hand_size", "M")),
        pedals=pedals,
        preserve_manual_hands=True,
        beat_grid=song.get("beat_grid"),
        **_extra_engrave_opts(settings),
    )
    xml_path = SCORES_DIR / f"{song_id}.musicxml"
    xml_path.write_text(engraved.musicxml, encoding="utf-8")

    song["notes"] = engraved.notes
    song["note_count"] = sum(1 for n in engraved.notes if not n.get("deactivated"))
    song["measures"] = engraved.measures
    song["beat_grid"] = engraved.beat_grid
    song["settings"] = settings
    song["musicxml_path"] = str(xml_path)
    db.save_song(song)
    song["musicxml"] = engraved.musicxml
    song.pop("audio_path", None)
    song.pop("piano_stem_path", None)
    song.pop("musicxml_path", None)
    return song


@router.post("/{song_id}/cleanup-notes")
def cleanup_song_notes(song_id: str, payload: CleanupNotesRequest) -> Dict[str, Any]:
    """Preview, deactivate (hide from score/print), restore, or delete wrong/ghost notes per measure."""
    song = db.get_song(song_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Song not found")

    notes: List[Dict[str, Any]] = [dict(n) for n in (song.get("notes") or [])]
    measures = song.get("measures") or []
    settings = dict(song.get("settings") or {})
    end_bar = payload.end_bar if payload.end_bar is not None else payload.start_bar

    matches = detect_wrong_notes_in_measures(
        notes,
        measures,
        start_bar=payload.start_bar,
        end_bar=end_bar,
        staff=payload.staff,
        mode=payload.mode,
        quantize_grid=int(settings.get("quantize_grid", 4)),
        bpm=float(song.get("bpm", 120.0)),
        time_signature=str(song.get("time_signature", "4/4")),
        vel_ratio=max(0.1, min(0.99, float(payload.vel_ratio))),
        min_vel=max(1, min(127, int(payload.min_vel))),
    )
    matched_ids = {m["id"] for m in matches}

    # Count deactivated notes inside the requested bar/staff scope (for restore / purge UX)
    bar_starts = [float(m.get("start_sec", 0.0)) for m in measures]
    bar_nums = [int(m.get("number", idx + 1)) for idx, m in enumerate(measures)]
    s_bar = max(1, int(payload.start_bar))
    e_bar = max(s_bar, int(end_bar))
    staff_norm = str(payload.staff or "both").strip().upper()

    def _in_scope(n: Dict[str, Any]) -> bool:
        if staff_norm in ("R", "L"):
            h = "L" if n.get("hand") == "L" else "R"
            if h != staff_norm:
                return False
        if not bar_starts:
            return True
        import bisect

        onset = float(n.get("onset", 0.0))
        idx = bisect.bisect_right(bar_starts, onset + 1e-4) - 1
        idx = max(0, min(len(bar_nums) - 1, idx))
        m_num = bar_nums[idx]
        return s_bar <= m_num <= e_bar

    deact_in_scope_ids = {str(n["id"]) for n in notes if n.get("deactivated") and _in_scope(n)}
    action = str(payload.action or "preview").strip().lower()

    if action == "preview":
        return {
            "matched_ids": [m["id"] for m in matches],
            "matched_count": len(matches),
            "matches": matches,
            "deactivated_in_range": len(deact_in_scope_ids),
        }

    affected = 0
    if action == "deactivate":
        for n in notes:
            if str(n["id"]) in matched_ids and not n.get("deactivated"):
                n["deactivated"] = True
                affected += 1
    elif action == "delete":
        before = len(notes)
        notes = [n for n in notes if str(n["id"]) not in matched_ids]
        affected = before - len(notes)
    elif action == "restore":
        for n in notes:
            if str(n["id"]) in deact_in_scope_ids and n.get("deactivated"):
                n["deactivated"] = False
                affected += 1
    elif action == "delete_deactivated":
        before = len(notes)
        notes = [n for n in notes if str(n["id"]) not in deact_in_scope_ids]
        affected = before - len(notes)
    else:
        raise HTTPException(status_code=400, detail=f"Unknown cleanup action: {payload.action}")

    use_bg = song.get("beat_grid") if settings.get("rubato_beat_track") else None
    engraved = engrave_piano_score(
        notes,
        title=song["title"],
        bpm=None if use_bg else song.get("bpm"),
        key_signature=song["key_signature"],
        time_signature=song.get("time_signature", "4/4"),
        quantize_grid=int(settings.get("quantize_grid", 4)),
        split_point=int(settings.get("split_point", 60)),
        show_chords=bool(settings.get("show_chords", True)),
        show_fingerings=bool(settings.get("show_fingerings", True)),
        show_dynamics=bool(settings.get("show_dynamics", True)),
        hand_size=str(settings.get("hand_size", "M")),
        pedals=song.get("pedals", []),
        preserve_manual_hands=True,
        beat_grid=use_bg,
        skip_hand_split=True,
        **_extra_engrave_opts(settings),
    )
    xml_path = Path(song["musicxml_path"]) if song.get("musicxml_path") else (SCORES_DIR / f"{song_id}.musicxml")
    xml_path.write_text(engraved.musicxml, encoding="utf-8")

    settings["engraver_version"] = ENGRAVER_VERSION
    song["notes"] = engraved.notes
    song["note_count"] = sum(1 for n in engraved.notes if not n.get("deactivated"))
    song["measures"] = engraved.measures
    song["beat_grid"] = engraved.beat_grid
    song["settings"] = settings
    song["musicxml"] = engraved.musicxml
    song["musicxml_path"] = str(xml_path)
    db.save_song(song)

    song.pop("audio_path", None)
    song.pop("piano_stem_path", None)
    song.pop("musicxml_path", None)
    return {
        "matched_ids": [m["id"] for m in matches],
        "matched_count": affected,
        "deactivated_in_range": sum(1 for n in engraved.notes if n.get("deactivated") and _in_scope(n)),
        "song": song,
    }


@router.post("/starter-pack")
def load_starter_pack() -> Dict[str, Any]:
    """Install 5 public-domain classical starter pieces into the local library."""
    created = install_starter_repertoire()
    return {"added_count": len(created), "added": created}
