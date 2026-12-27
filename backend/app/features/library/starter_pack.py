"""Bundled Public-Domain Classical Starter Repertoire (5 playable pieces).

Allows brand-new users to open Resona Studio and start playing Grand Staff + Falling Notes
within 3 seconds with zero external downloads or copyright issues.
"""

from __future__ import annotations

import time
import uuid
from typing import Any, Dict, List, Tuple

from app.core import db
from app.core.config import SCORES_DIR
from app.features.engrave.service import ENGRAVER_VERSION, engrave_piano_score


def _mk_note(idx: int, pitch: int, onset: float, dur: float, vel: int, hand: str) -> Dict[str, Any]:
    return {
        "id": f"st_{idx}",
        "pitch": int(pitch),
        "onset": round(float(onset), 4),
        "offset": round(float(onset + max(0.08, dur)), 4),
        "velocity": int(max(30, min(120, vel))),
        "hand": hand,
        "hand_locked": True,
        "hand_confidence": 1.0,
    }


def _bach_prelude_c() -> Tuple[str, float, str, str, List[Dict[str, Any]]]:
    """J.S. Bach — Prelude in C Major, BWV 846 (Opening 8-bar harmonic progression)."""
    bpm = 78.0
    step = (60.0 / bpm) / 4.0  # 16th notes
    chords = [
        (48, 52, 55, 60, 64),  # C
        (48, 50, 57, 62, 65),  # Dm7/C
        (47, 50, 55, 62, 65),  # G7/B
        (48, 52, 55, 60, 64),  # C
        (48, 52, 57, 64, 69),  # Am/C
        (48, 50, 54, 57, 62),  # D7/C
        (47, 50, 55, 62, 67),  # G/B
        (47, 48, 52, 55, 60),  # Cmaj7/B -> resolve
    ]
    notes: List[Dict[str, Any]] = []
    idx = 0
    for bar, (b1, b2, r1, r2, r3) in enumerate(chords):
        bar_t = bar * 16 * step
        for half in range(2):
            t0 = bar_t + half * 8 * step
            notes.append(_mk_note(idx, b1, t0, 7.6 * step, 74, "L")); idx += 1
            notes.append(_mk_note(idx, b2, t0 + step, 6.6 * step, 70, "L")); idx += 1
            for k, p in enumerate((r1, r2, r3, r1, r2, r3)):
                notes.append(_mk_note(idx, p, t0 + (2 + k) * step, 1.4 * step, 78 + (k % 3) * 3, "R")); idx += 1
    # Final C major chord
    end_t = len(chords) * 16 * step
    for p, h in ((48, "L"), (55, "L"), (60, "R"), (64, "R"), (67, "R")):
        notes.append(_mk_note(idx, p, end_t, 8 * step, 82, h)); idx += 1
    return "Bach — Prelude in C Major (BWV 846)", bpm, "C Major", "4/4", notes


def _satie_gymnopedie_1() -> Tuple[str, float, str, str, List[Dict[str, Any]]]:
    """Erik Satie — Gymnopédie No. 1 (Opening 12 bars in D Major / 3/4)."""
    bpm = 74.0
    beat = 60.0 / bpm
    notes: List[Dict[str, Any]] = []
    idx = 0
    # LH alternating Gmaj7 and Dmaj7 waltz accompaniment
    accomps = [
        (43, (54, 59, 62)),  # G - F# B D
        (38, (54, 57, 61)),  # D - F# A C#
    ]
    melody = {
        4: [(1, 66, 1.0), (2, 69, 1.0)],
        5: [(0, 67, 1.0), (1, 66, 1.0), (2, 61, 1.0)],
        6: [(0, 59, 1.0), (1, 61, 1.0), (2, 62, 1.0)],
        7: [(0, 57, 3.0)],
        8: [(0, 66, 3.0)],
        9: [(0, 66, 1.0), (1, 69, 1.0), (2, 67, 1.0)],
        10: [(0, 66, 1.0), (1, 61, 1.0), (2, 59, 1.0)],
        11: [(0, 61, 1.0), (1, 62, 2.0)],
    }
    for bar in range(12):
        t0 = bar * 3 * beat
        bass, chord = accomps[bar % 2]
        notes.append(_mk_note(idx, bass, t0, 2.8 * beat, 64, "L")); idx += 1
        for cp in chord:
            notes.append(_mk_note(idx, cp, t0 + beat, 1.8 * beat, 56, "L")); idx += 1
        for b_off, mp, b_dur in melody.get(bar, []):
            notes.append(_mk_note(idx, mp, t0 + b_off * beat, b_dur * beat * 0.94, 78, "R")); idx += 1
    return "Satie — Gymnopédie No. 1 (Theme)", bpm, "D Major", "3/4", notes


def _beethoven_fur_elise() -> Tuple[str, float, str, str, List[Dict[str, Any]]]:
    """Ludwig van Beethoven — Für Elise (WoO 59, Opening Theme in A Minor)."""
    bpm = 112.0
    eighth = (60.0 / bpm) / 2.0
    notes: List[Dict[str, Any]] = []
    idx = 0
    rh_seq = [
        (0, 76, 1), (1, 75, 1), (2, 76, 1), (3, 75, 1), (4, 76, 1), (5, 71, 1), (6, 74, 1), (7, 72, 1),
        (8, 69, 2), (11, 60, 1), (12, 64, 1), (13, 69, 1), (14, 71, 2), (17, 64, 1), (18, 68, 1), (19, 71, 1),
        (20, 72, 2), (23, 64, 1), (24, 76, 1), (25, 75, 1), (26, 76, 1), (27, 75, 1), (28, 76, 1), (29, 71, 1),
        (30, 74, 1), (31, 72, 1), (32, 69, 2), (35, 60, 1), (36, 64, 1), (37, 69, 1), (38, 71, 2), (41, 64, 1),
        (42, 72, 1), (43, 71, 1), (44, 69, 4),
    ]
    lh_seq = [
        (8, 45, 1), (9, 52, 1), (10, 57, 1),
        (14, 40, 1), (15, 52, 1), (16, 56, 1),
        (20, 45, 1), (21, 52, 1), (22, 57, 1),
        (32, 45, 1), (33, 52, 1), (34, 57, 1),
        (38, 40, 1), (39, 52, 1), (40, 56, 1),
        (44, 45, 4), (44, 52, 4),
    ]
    for st, p, d in rh_seq:
        notes.append(_mk_note(idx, p, st * eighth, d * eighth * 0.92, 82, "R")); idx += 1
    for st, p, d in lh_seq:
        notes.append(_mk_note(idx, p, st * eighth, d * eighth * 0.92, 68, "L")); idx += 1
    return "Beethoven — Für Elise (Opening Theme)", bpm, "A Minor", "3/4", notes


def _chopin_prelude_em() -> Tuple[str, float, str, str, List[Dict[str, Any]]]:
    """Frédéric Chopin — Prelude in E Minor, Op. 28 No. 4 (Opening 8 bars)."""
    bpm = 64.0
    eighth = (60.0 / bpm) / 2.0
    notes: List[Dict[str, Any]] = []
    idx = 0
    lh_chords = [
        (55, 59, 64),  # Em/G
        (54, 59, 63),  # B7/F#
        (53, 57, 62),  # Dm/F
        (52, 57, 60),  # Am/E
        (52, 56, 59),  # E
        (50, 57, 60),  # Am7/D
        (48, 55, 60),  # C
        (47, 54, 59),  # B
    ]
    rh_mel = [
        (0, 71, 6), (6, 72, 2),
        (8, 71, 8),
        (16, 71, 6), (22, 72, 2),
        (24, 71, 8),
        (32, 69, 6), (38, 71, 2),
        (40, 69, 8),
        (48, 67, 6), (54, 69, 2),
        (56, 66, 8),
    ]
    for bar, ch in enumerate(lh_chords):
        for k in range(8):
            t = (bar * 8 + k) * eighth
            for p in ch:
                notes.append(_mk_note(idx, p, t, eighth * 0.85, 54 + (2 if k == 0 else 0), "L")); idx += 1
    for st, p, d in rh_mel:
        notes.append(_mk_note(idx, p, st * eighth, d * eighth * 0.96, 80, "R")); idx += 1
    return "Chopin — Prelude in E Minor (Op. 28 No. 4)", bpm, "E Minor", "4/4", notes


def _joplin_entertainer() -> Tuple[str, float, str, str, List[Dict[str, Any]]]:
    """Scott Joplin — The Entertainer (Ragtime Intro & Opening Phrase in C Major)."""
    bpm = 88.0
    s16 = (60.0 / bpm) / 4.0
    notes: List[Dict[str, Any]] = []
    idx = 0
    # Classic octave ragtime pickup & syncopated intro
    intro = [
        (0, 74, 1), (1, 76, 1), (2, 72, 1), (3, 69, 2), (5, 71, 1), (6, 67, 2),
        (8, 62, 1), (9, 64, 1), (10, 60, 1), (11, 57, 2), (13, 59, 1), (14, 55, 2),
        (16, 62, 1), (17, 64, 1), (18, 60, 1), (19, 57, 2), (21, 59, 1), (22, 57, 1), (23, 56, 1), (24, 55, 4),
    ]
    for st, p, d in intro:
        notes.append(_mk_note(idx, p, st * s16, d * s16 * 0.88, 86, "R")); idx += 1
        notes.append(_mk_note(idx, p - 12, st * s16, d * s16 * 0.88, 76, "L")); idx += 1
    # 4 bars of syncopated C major stride groove
    base = 32
    stride = [
        (0, 48, (55, 60, 64), (72, 76)),
        (4, 43, (55, 60, 64), (72, 76)),
        (8, 48, (55, 60, 64), (74, 79)),
        (12, 43, (53, 59, 62), (71, 74)),
        (16, 48, (55, 60, 64), (72, 76)),
    ]
    for off, bass, mid, top in stride:
        t = (base + off) * s16
        notes.append(_mk_note(idx, bass, t, 1.8 * s16, 80, "L")); idx += 1
        for mp in mid:
            notes.append(_mk_note(idx, mp, t + 2 * s16, 1.6 * s16, 72, "L")); idx += 1
        for tp in top:
            notes.append(_mk_note(idx, tp, t + 1 * s16, 2.4 * s16, 88, "R")); idx += 1
    return "Joplin — The Entertainer (Ragtime Intro)", bpm, "C Major", "4/4", notes


def install_starter_repertoire() -> List[Dict[str, Any]]:
    """Install any missing starter pieces into SQLite and return the newly created summaries."""
    existing_titles = {s["title"].lower() for s in db.list_songs()}
    builders = [
        _bach_prelude_c,
        _satie_gymnopedie_1,
        _beethoven_fur_elise,
        _chopin_prelude_em,
        _joplin_entertainer,
    ]
    created: List[Dict[str, Any]] = []

    for fn in builders:
        title, bpm, key_sig, time_sig, raw_notes = fn()
        if title.lower() in existing_titles:
            continue
        raw_notes.sort(key=lambda n: (n["onset"], n["pitch"]))
        duration = max((float(n["offset"]) for n in raw_notes), default=8.0) + 0.6
        song_id = uuid.uuid4().hex[:12]

        engraved = engrave_piano_score(
            raw_notes,
            title=title,
            bpm=bpm,
            key_signature=key_sig,
            time_signature=time_sig,
            quantize_grid=4,
            split_point=60,
            show_chords=True,
            show_fingerings=True,
            show_dynamics=True,
            preserve_manual_hands=True,
            skip_hand_split=True,
        )
        xml_path = SCORES_DIR / f"{song_id}.musicxml"
        xml_path.write_text(engraved.musicxml, encoding="utf-8")

        n_bars = 200
        wf = [0.08] * n_bars
        for n in engraved.notes:
            b0 = max(0, min(n_bars - 1, int((float(n["onset"]) / max(0.5, duration)) * n_bars)))
            b1 = max(b0, min(n_bars - 1, int((float(n["offset"]) / max(0.5, duration)) * n_bars)))
            amp = 0.28 + 0.68 * (float(n.get("velocity", 80)) / 127.0)
            for bi in range(b0, b1 + 1):
                wf[bi] = max(wf[bi], round(amp, 3))

        song = {
            "id": song_id,
            "title": title,
            "created_at": time.time(),
            "duration_sec": round(duration, 3),
            "bpm": engraved.bpm,
            "key_signature": engraved.key_signature,
            "time_signature": engraved.time_signature,
            "note_count": len(engraved.notes),
            "has_audio": False,
            "audio_path": None,
            "favorite": False,
            "status": "learning",
            "tags": ["Starter Pack", "Classical"],
            "settings": {
                "quantize_grid": 4,
                "split_point": 60,
                "show_chords": True,
                "show_fingerings": True,
                "show_dynamics": True,
                "hand_size": "M",
                "source": "starter-pack",
                "key_locked": True,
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
        created.append({"id": song_id, "title": title})
    return created
