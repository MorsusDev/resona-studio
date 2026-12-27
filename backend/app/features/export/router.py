"""Clean dual-track MIDI (.mid) and Grand-Staff MusicXML (.musicxml) export slice."""

from __future__ import annotations

import io
import re
from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
import pretty_midi

from app.core import db
from app.features.engrave.arranger import simplify_song_arrangement
from app.features.engrave.service import engrave_piano_score

router = APIRouter(prefix="/api/songs", tags=["export"])

_ARRANGEMENT_SUFFIX = {
    "original": "",
    "block_chords": "_easy",
    "simple_bass": "_beginner",
}


def _safe_filename(title: str) -> str:
    clean = re.sub(r"[^A-Za-z0-9._-]+", "_", title.strip()).strip("_")
    return clean or "resona_piano"


def _normalize_arrangement(arrangement: str) -> str:
    norm = (arrangement or "original").strip().lower()
    if norm in ("easy", "block_chords"):
        return "block_chords"
    if norm in ("beginner", "simple_bass"):
        return "simple_bass"
    return "original"


@router.get("/{song_id}/export/midi")
def export_midi(
    song_id: str,
    program: int = 0,
    transpose: int = 0,
    rh_gain: float = 1.0,
    lh_gain: float = 1.0,
    arrangement: str = "original",
    easy_key: bool = False,
) -> Response:
    song = db.get_song(song_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Song not found")

    arr_mode = _normalize_arrangement(arrangement)
    notes_to_export, _eff_key = simplify_song_arrangement(
        song["notes"],
        song.get("measures") or [],
        mode=arr_mode,
        time_signature=song.get("time_signature", "4/4"),
        key_signature=song.get("key_signature", "C Major"),
        easy_key=easy_key,
    )

    prog = max(0, min(127, int(program)))
    pm = pretty_midi.PrettyMIDI(initial_tempo=float(song["bpm"]))
    rh = pretty_midi.Instrument(program=prog, is_drum=False, name="Right Hand")
    lh = pretty_midi.Instrument(program=prog, is_drum=False, name="Left Hand")

    for n in sorted(notes_to_export, key=lambda x: (float(x["onset"]), int(x["pitch"]))):
        is_lh = n.get("hand") == "L"
        gain = lh_gain if is_lh else rh_gain
        if gain <= 0.01:
            continue
        onset = max(0.0, float(n["onset"]))
        offset = max(onset + 0.02, float(n["offset"]))
        vel = max(1, min(127, int(round(int(n.get("velocity", 80)) * gain))))
        pitch = max(21, min(108, int(n["pitch"]) + int(transpose)))
        note_obj = pretty_midi.Note(
            velocity=vel,
            pitch=pitch,
            start=onset,
            end=offset,
        )
        if is_lh:
            lh.notes.append(note_obj)
        else:
            rh.notes.append(note_obj)

    # Attach continuous CC64/66/67 pedal data to Right Hand (skip dense original pedals on beginner mode)
    if arr_mode != "simple_bass":
        last_cc = {64: -99, 66: -99, 67: -99}
        for p in song.get("pedals", []):
            t = float(p["time"])
            for cc_num, key in ((64, "cc64"), (66, "cc66"), (67, "cc67")):
                v = max(0, min(127, int(round(float(p.get(key, 0.0)) * 127.0))))
                if v < 10:
                    v = 0
                elif v > 118:
                    v = 127
                if abs(v - last_cc[cc_num]) >= 8 or (v in (0, 127) and v != last_cc[cc_num]):
                    rh.control_changes.append(pretty_midi.ControlChange(number=cc_num, value=v, time=t))
                    last_cc[cc_num] = v

    pm.instruments.append(rh)
    if lh.notes:
        pm.instruments.append(lh)

    buf = io.BytesIO()
    pm.write(buf)
    suffix = _ARRANGEMENT_SUFFIX[arr_mode] + ("_easykey" if easy_key else "")
    fname = f"{_safe_filename(song['title'])}{suffix}.mid"
    return Response(
        content=buf.getvalue(),
        media_type="audio/midi",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@router.get("/{song_id}/export/musicxml")
def export_musicxml(
    song_id: str,
    arrangement: str = "original",
    easy_key: bool = False,
) -> Response:
    song = db.get_song(song_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Song not found")

    arr_mode = _normalize_arrangement(arrangement)
    if arr_mode == "original" and not easy_key:
        xml_text = song.get("musicxml", "")
        if not xml_text:
            raise HTTPException(status_code=404, detail="MusicXML not available")
    else:
        arr_notes, eff_key = simplify_song_arrangement(
            song["notes"],
            song.get("measures") or [],
            mode=arr_mode,
            time_signature=song.get("time_signature", "4/4"),
            key_signature=song.get("key_signature", "C Major"),
            easy_key=easy_key,
        )
        settings = song.get("settings") or {}
        use_bg = song.get("beat_grid") if settings.get("rubato_beat_track") else None
        arr_label = "Easy" if arr_mode == "block_chords" else ("Beginner" if arr_mode == "simple_bass" else "Easy Key")
        engraved = engrave_piano_score(
            arr_notes,
            title=f"{song['title']} ({arr_label})",
            bpm=None if use_bg else song.get("bpm"),
            key_signature=eff_key,
            time_signature=song.get("time_signature", "4/4"),
            quantize_grid=2 if arr_mode == "simple_bass" else int(settings.get("quantize_grid", 4)),
            show_chords=bool(settings.get("show_chords", True)),
            show_fingerings=bool(settings.get("show_fingerings", True)),
            show_dynamics=bool(settings.get("show_dynamics", True)),
            pedals=[] if arr_mode == "simple_bass" else song.get("pedals", []),
            preserve_manual_hands=True,
            beat_grid=use_bg,
            skip_hand_split=True,
        )
        xml_text = engraved.musicxml

    suffix = _ARRANGEMENT_SUFFIX[arr_mode] + ("_easykey" if easy_key else "")
    fname = f"{_safe_filename(song['title'])}{suffix}.musicxml"
    return Response(
        content=xml_text.encode("utf-8"),
        media_type="application/vnd.recordare.musicxml+xml",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )
