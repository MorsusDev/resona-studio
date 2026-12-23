"""Clean dual-track MIDI (.mid) and Grand-Staff MusicXML (.musicxml) export slice."""

from __future__ import annotations

import io
import re
from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
import pretty_midi

from app.core import db

router = APIRouter(prefix="/api/songs", tags=["export"])


def _safe_filename(title: str) -> str:
    clean = re.sub(r"[^A-Za-z0-9._-]+", "_", title.strip()).strip("_")
    return clean or "resona_piano"


@router.get("/{song_id}/export/midi")
def export_midi(
    song_id: str,
    program: int = 0,
    transpose: int = 0,
    rh_gain: float = 1.0,
    lh_gain: float = 1.0,
) -> Response:
    song = db.get_song(song_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Song not found")

    prog = max(0, min(127, int(program)))
    pm = pretty_midi.PrettyMIDI(initial_tempo=float(song["bpm"]))
    rh = pretty_midi.Instrument(program=prog, is_drum=False, name="Right Hand")
    lh = pretty_midi.Instrument(program=prog, is_drum=False, name="Left Hand")

    for n in sorted(song["notes"], key=lambda x: (float(x["onset"]), int(x["pitch"]))):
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

    # Attach continuous CC64/66/67 pedal data to Right Hand (primary piano track)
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
    fname = f"{_safe_filename(song['title'])}.mid"
    return Response(
        content=buf.getvalue(),
        media_type="audio/midi",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@router.get("/{song_id}/export/musicxml")
def export_musicxml(song_id: str) -> Response:
    song = db.get_song(song_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Song not found")
    xml_text = song.get("musicxml", "")
    if not xml_text:
        raise HTTPException(status_code=404, detail="MusicXML not available")
    fname = f"{_safe_filename(song['title'])}.musicxml"
    return Response(
        content=xml_text.encode("utf-8"),
        media_type="application/vnd.recordare.musicxml+xml",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )
