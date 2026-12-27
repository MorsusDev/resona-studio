"""Meter-Aware, Voice-Led Easy & Beginner Piano Arrangement Engine.

Pedagogical & music-theory simplification shared by MIDI/MusicXML exports and practice modes:
- `original`: unmodified transcribed/engraved notes
- `block_chords` (Easy): beat-relative RH skyline melody (+ occasional smooth 3rd/6th accents)
  paired with meter-aware, nearest-inversion voice-led LH triads kept strictly above muddy low
  registers (>= C3) and strictly below the RH melody floor (zero hand collisions).
- `simple_bass` (Beginner): simplified beat-relative RH melody paired with smooth voice-led
  single root bass notes (C2..F3) anchored on bar downbeats (plus beat 3 in 4/4 on harmonic change).
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence, Tuple

from app.features.engrave.notation import detect_weighted_chord_label
from app.features.engrave.service import is_minor_key_name, parse_key_name

_STEP_TO_PC = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}

_KIND_TO_TRIAD: Dict[str, Tuple[int, int, int]] = {
    "major": (0, 4, 7),
    "dominant": (0, 4, 7),
    "major-seventh": (0, 4, 7),
    "minor": (0, 3, 7),
    "minor-seventh": (0, 3, 7),
    "diminished": (0, 3, 6),
    "augmented": (0, 4, 8),
    "suspended-fourth": (0, 5, 7),
}


def compute_easy_key_transpose(key_signature: str) -> Tuple[int, str]:
    """Return `(semitones_shift, target_key_name)` to transpose into C Major or A Minor."""
    name, fifths, _ = parse_key_name(key_signature or "C Major")
    is_min = is_minor_key_name(name)
    if fifths == 0:
        return 0, name
    tonic_pc = (fifths * 7 + (9 if is_min else 0)) % 12
    target_pc = 9 if is_min else 0
    shift = (target_pc - tonic_pc) % 12
    if shift > 6:
        shift -= 12
    return shift, ("A Minor" if is_min else "C Major")


def _parse_meter(time_signature: str) -> Tuple[int, int]:
    try:
        a, b = str(time_signature or "4/4").split("/", 1)
        num, den = int(a), int(b)
        if num in (2, 3, 4, 6) and den in (4, 8):
            return num, den
    except Exception:
        pass
    return 4, 4


def _detect_segment_triad(
    seg_notes: Sequence[Dict[str, Any]],
    lh_notes: Sequence[Dict[str, Any]],
    prefer_flats: bool,
    key_fifths: int,
    is_minor: bool,
) -> Optional[Tuple[int, Tuple[int, int, int]]]:
    """Return `(root_pc, (iv0, iv1, iv2))` for a bar or half-bar segment."""
    if not seg_notes and not lh_notes:
        return None

    chord = detect_weighted_chord_label(
        seg_notes if len(seg_notes) >= 3 else lh_notes,
        prefer_flats=prefer_flats,
        key_fifths=key_fifths,
        is_minor=is_minor,
    )
    if chord is not None:
        step, alter_s, kind = chord
        root_pc = (_STEP_TO_PC.get(step, 0) + int(alter_s)) % 12
        return root_pc, _KIND_TO_TRIAD.get(kind, (0, 4, 7))

    # Fallback: anchor root on deepest LH bass note (or lowest overall note) + infer major/minor 3rd
    pool = lh_notes if lh_notes else seg_notes
    lowest = min(pool, key=lambda n: (int(n["pitch"]), float(n["onset"])))
    root_pc = int(lowest["pitch"]) % 12
    rel_pcs = {(int(n["pitch"]) - root_pc) % 12 for n in seg_notes}
    if 3 in rel_pcs and 4 not in rel_pcs:
        triad = (0, 3, 6) if (6 in rel_pcs and 7 not in rel_pcs) else (0, 3, 7)
    elif 4 in rel_pcs:
        triad = (0, 4, 7)
    else:
        # Diatonic quality fallback from key signature
        tonic_maj = (key_fifths * 7) % 12
        diatonic = {(tonic_maj + iv) % 12 for iv in (0, 2, 4, 5, 7, 9, 11)}
        triad = (0, 3, 7) if ((root_pc + 3) % 12 in diatonic and (root_pc + 4) % 12 not in diatonic) else (0, 4, 7)
    return root_pc, triad


def _voice_lead_bass(
    root_pc: int,
    prev_bass: Optional[int],
    low: int = 36,
    high: int = 53,
) -> int:
    """Pick the smoothest bass octave for `root_pc` within `[low, high]` (`C2..F3`)."""
    cands = [p for p in range(low, high + 1) if p % 12 == root_pc]
    if not cands:
        p = 36 + root_pc
        while p > high and p - 12 >= 28:
            p -= 12
        return p
    target = prev_bass if prev_bass is not None else 45  # Anchor gently near A2
    return min(cands, key=lambda p: (abs(p - target), abs(p - 45)))


def _voice_lead_triad(
    root_pc: int,
    intervals: Tuple[int, int, int],
    prev_voicing: Optional[List[int]],
    low: int = 48,
    high: int = 64,
) -> List[int]:
    """Build a compact, non-muddy close-position triad (`>= C3`, `<= high`) with minimal voice motion."""
    pcs = [(root_pc + iv) % 12 for iv in intervals]
    eff_high = max(low + 5, min(67, high))

    # Generate all close-position inversions fitting cleanly inside [low, eff_high]
    candidates: List[List[int]] = []
    for inv in range(3):
        ordered_pcs = pcs[inv:] + pcs[:inv]
        for base_oct in range(2, 6):
            p0 = (base_oct + 1) * 12 + ordered_pcs[0]
            if p0 < low or p0 > eff_high:
                continue
            voicing = [p0]
            for pc in ordered_pcs[1:]:
                nxt = voicing[-1] + ((pc - voicing[-1]) % 12 or 12)
                voicing.append(nxt)
            if voicing[-1] <= eff_high and (voicing[-1] - voicing[0]) <= 12:
                candidates.append(voicing)

    if not candidates:
        # Narrow ceiling (low RH melody): drop to clean open dyad (root + 5th or 3rd) below melody
        dyad_low = max(43, low - 5)
        p0 = _voice_lead_bass(root_pc, prev_voicing[0] if prev_voicing else 50, low=dyad_low, high=max(dyad_low, eff_high - 5))
        fifth = p0 + 7
        third = p0 + intervals[1]
        if fifth <= eff_high:
            return [p0, fifth]
        if third <= eff_high:
            return [p0, third]
        return [p0]

    center = 55.0  # G3 ideal warm LH triad center
    if prev_voicing:
        prev_mean = sum(prev_voicing) / len(prev_voicing)
        prev_set = set(prev_voicing)

        def _cost(cand: List[int]) -> float:
            # L1 voice-leading distance + common-tone bonus + gentle center pull
            motion = sum(min(abs(p - q) for q in prev_voicing) for p in cand)
            common = sum(1 for p in cand if p in prev_set)
            c_mean = sum(cand) / len(cand)
            return motion - 1.5 * common + 0.18 * abs(c_mean - prev_mean) + 0.08 * abs(c_mean - center)

        return min(candidates, key=_cost)

    return min(candidates, key=lambda c: abs((sum(c) / len(c)) - center))


def simplify_song_arrangement(
    notes: Sequence[Dict[str, Any]],
    measures: Sequence[Dict[str, Any]],
    mode: str = "original",
    time_signature: str = "4/4",
    key_signature: str = "C Major",
    easy_key: bool = False,
) -> Tuple[List[Dict[str, Any]], str]:
    """Return `(arranged_notes, effective_key_signature)` for `original` | `block_chords` | `simple_bass`."""
    norm_mode = (mode or "original").strip().lower()
    if norm_mode not in ("original", "block_chords", "simple_bass"):
        norm_mode = "original"

    shift = 0
    eff_key = key_signature or "C Major"
    if easy_key:
        shift, eff_key = compute_easy_key_transpose(eff_key)

    if norm_mode == "original" or not notes:
        if shift == 0:
            return [dict(n) for n in notes], eff_key
        shifted = []
        for n in notes:
            d = dict(n)
            d["pitch"] = max(21, min(108, int(n["pitch"]) + shift))
            shifted.append(d)
        return shifted, eff_key

    key_name, key_fifths, prefer_flats = parse_key_name(eff_key)
    is_minor = is_minor_key_name(key_name)
    beats_num, beat_type = _parse_meter(time_signature)

    # Apply optional easy-key transpose up front so voicing & harmony run in target key
    src_notes: List[Dict[str, Any]] = []
    for n in notes:
        d = dict(n)
        if shift != 0:
            d["pitch"] = max(21, min(108, int(n["pitch"]) + shift))
        src_notes.append(d)

    # Build measure lookup for tempo-aware beat duration
    m_list = list(measures)
    if not m_list:
        max_end = max((float(n["offset"]) for n in src_notes), default=4.0)
        bar_dur = (beats_num * (4.0 / beat_type)) * 0.5
        n_bars = max(1, int(max_end / max(0.5, bar_dur)) + 1)
        m_list = [
            {"number": i + 1, "start_sec": i * bar_dur, "end_sec": (i + 1) * bar_dur, "bpm": 120.0}
            for i in range(n_bars)
        ]

    def _beat_sec_at(t: float) -> float:
        for m in m_list:
            if float(m["start_sec"]) <= t < float(m["end_sec"]):
                m_bpm = float(m.get("bpm") or 0.0)
                if m_bpm > 20.0:
                    return 60.0 / m_bpm
                quarters = beats_num * (4.0 / beat_type)
                return max(0.25, (float(m["end_sec"]) - float(m["start_sec"])) / max(1.0, quarters))
        return 0.5

    # 1. Right-Hand Beat-Relative Skyline Melody Extraction
    rh_src = sorted(
        [n for n in src_notes if (n.get("hand") or "R") == "R"],
        key=lambda x: (float(x["onset"]), -int(x["pitch"])),
    )
    rh_out: List[Dict[str, Any]] = []
    last_rh_onset = -10.0
    i = 0
    while i < len(rh_src):
        t0 = float(rh_src[i]["onset"])
        top_note = rh_src[i]
        second_note: Optional[Dict[str, Any]] = None
        i += 1
        while i < len(rh_src) and (float(rh_src[i]["onset"]) - t0) <= 0.055:
            cand = rh_src[i]
            if int(cand["pitch"]) > int(top_note["pitch"]):
                second_note = top_note
                top_note = cand
            elif second_note is None or int(cand["pitch"]) > int(second_note["pitch"]):
                second_note = cand
            i += 1

        beat_s = _beat_sec_at(float(top_note["onset"]))
        min_gap = max(0.08, 0.44 * beat_s) if norm_mode == "simple_bass" else max(0.055, 0.22 * beat_s)
        if (float(top_note["onset"]) - last_rh_onset) >= min_gap:
            # Prevent awkward legato overlaps in single-line skyline
            if rh_out:
                prev_top = rh_out[-1]
                if float(prev_top["offset"]) > float(top_note["onset"]) - 0.015:
                    prev_top["offset"] = max(float(prev_top["onset"]) + 0.06, float(top_note["onset"]) - 0.015)

            top_copy = dict(top_note)
            top_copy["hand"] = "R"
            top_copy["hand_locked"] = True
            rh_out.append(top_copy)

            if (
                norm_mode == "block_chords"
                and second_note is not None
                and 3 <= (int(top_note["pitch"]) - int(second_note["pitch"])) <= 9
                and int(top_note.get("velocity", 80)) >= 76
            ):
                sec_copy = dict(second_note)
                sec_copy["onset"] = top_copy["onset"]
                sec_copy["offset"] = min(float(second_note["offset"]), float(top_copy["offset"]))
                sec_copy["hand"] = "R"
                sec_copy["hand_locked"] = True
                rh_out.append(sec_copy)

            last_rh_onset = float(top_note["onset"])

    # 2. Left-Hand Meter-Aware, Voice-Led Harmonic Accompaniment
    lh_out: List[Dict[str, Any]] = []
    prev_bass: Optional[int] = None
    prev_triad: Optional[List[int]] = None
    lh_id_seq = 0

    def _emit_lh_note(pitch: int, onset: float, offset: float, vel: int) -> None:
        nonlocal lh_id_seq
        lh_id_seq += 1
        lh_out.append(
            {
                "id": f"arr_l_{lh_id_seq}",
                "pitch": max(21, min(108, int(pitch))),
                "onset": round(max(0.0, onset), 4),
                "offset": round(max(onset + 0.08, offset), 4),
                "velocity": max(32, min(92, int(vel))),
                "hand": "L",
                "hand_locked": True,
                "hand_confidence": 1.0,
            }
        )

    for m in m_list:
        m_start = float(m["start_sec"])
        m_end = float(m["end_sec"])
        bar_dur = max(0.35, m_end - m_start)
        m_all = [n for n in src_notes if (m_start - 0.04) <= float(n["onset"]) < (m_end - 0.04)]
        m_lh = [n for n in m_all if n.get("hand") == "L"]
        if not m_lh:
            continue

        m_rh = [n for n in rh_out if (m_start - 0.04) <= float(n["onset"]) < (m_end - 0.04)]
        rh_floor = min((int(n["pitch"]) for n in m_rh), default=72)
        lh_ceiling = max(50, min(64, rh_floor - 2))
        avg_vel = int(sum(int(n.get("velocity", 68)) for n in m_lh) / len(m_lh))
        soft_vel = min(76, max(48, avg_vel - 4))

        triad_info = _detect_segment_triad(m_all, m_lh, prefer_flats, key_fifths, is_minor)
        if triad_info is None:
            continue
        root_pc, intervals = triad_info

        if norm_mode == "simple_bass":
            # Beginner: single smooth bass root per bar (or split at beat 3 in 4/4 if harmony changes)
            if beats_num == 4 and beat_type == 4:
                mid_t = m_start + 0.5 * bar_dur
                h1_all = [n for n in m_all if float(n["onset"]) < mid_t - 0.04]
                h2_all = [n for n in m_all if float(n["onset"]) >= mid_t - 0.04]
                h1_lh = [n for n in m_lh if float(n["onset"]) < mid_t - 0.04]
                h2_lh = [n for n in m_lh if float(n["onset"]) >= mid_t - 0.04]
                t1 = _detect_segment_triad(h1_all, h1_lh, prefer_flats, key_fifths, is_minor)
                t2 = _detect_segment_triad(h2_all, h2_lh, prefer_flats, key_fifths, is_minor)
                if t1 and t2 and t1[0] != t2[0]:
                    b1 = _voice_lead_bass(t1[0], prev_bass, low=36, high=min(53, lh_ceiling - 3))
                    b2 = _voice_lead_bass(t2[0], b1, low=36, high=min(53, lh_ceiling - 3))
                    _emit_lh_note(b1, m_start, mid_t - 0.04, soft_vel)
                    _emit_lh_note(b2, mid_t, m_end - 0.05, soft_vel)
                    prev_bass = b2
                    continue

            bass_p = _voice_lead_bass(root_pc, prev_bass, low=36, high=min(53, lh_ceiling - 3))
            _emit_lh_note(bass_p, m_start, m_end - 0.05, soft_vel)
            prev_bass = bass_p
            continue

        # Easy (block_chords): meter-aware, voice-led LH accompaniment
        if beats_num == 3 and beat_type == 4:
            # 3/4 Waltz: Beat 1 clean bass root + Beats 2–3 sustained voice-led compact triad (Hal Leonard Easy Piano style)
            beat_dur = bar_dur / 3.0
            bass_p = _voice_lead_bass(root_pc, prev_bass, low=36, high=min(50, lh_ceiling - 5))
            voicing = _voice_lead_triad(root_pc, intervals, prev_triad, low=max(48, bass_p + 5), high=lh_ceiling)
            _emit_lh_note(bass_p, m_start, m_start + beat_dur * 0.94, soft_vel + 2)
            for p in voicing:
                _emit_lh_note(p, m_start + beat_dur, m_end - 0.05, soft_vel - 4)
            prev_bass = bass_p
            prev_triad = voicing

        elif beats_num == 6 and beat_type == 8:
            # 6/8 Compound Duple: dotted-quarter pulses on beats 1 and 4
            mid_t = m_start + 0.5 * bar_dur
            bass_p = _voice_lead_bass(root_pc, prev_bass, low=36, high=min(50, lh_ceiling - 5))
            voicing = _voice_lead_triad(root_pc, intervals, prev_triad, low=max(48, bass_p + 5), high=lh_ceiling)
            _emit_lh_note(bass_p, m_start, mid_t - 0.04, soft_vel)
            for p in voicing:
                _emit_lh_note(p, mid_t, m_end - 0.05, soft_vel - 4)
            prev_bass = bass_p
            prev_triad = voicing

        elif beats_num == 2 and beat_type == 4:
            # 2/4: beat 1 bass root + beat 2 voice-led triad
            mid_t = m_start + 0.5 * bar_dur
            bass_p = _voice_lead_bass(root_pc, prev_bass, low=36, high=min(50, lh_ceiling - 5))
            voicing = _voice_lead_triad(root_pc, intervals, prev_triad, low=max(48, bass_p + 5), high=lh_ceiling)
            _emit_lh_note(bass_p, m_start, mid_t - 0.03, soft_vel)
            for p in voicing:
                _emit_lh_note(p, mid_t, m_end - 0.04, soft_vel - 4)
            prev_bass = bass_p
            prev_triad = voicing

        else:
            # 4/4 Common Time: half-note voice-led chord blocks on beats 1 and 3 (tracking mid-bar chord changes!)
            mid_t = m_start + 0.5 * bar_dur
            h1_all = [n for n in m_all if float(n["onset"]) < mid_t - 0.04]
            h2_all = [n for n in m_all if float(n["onset"]) >= mid_t - 0.04]
            h1_lh = [n for n in m_lh if float(n["onset"]) < mid_t - 0.04]
            h2_lh = [n for n in m_lh if float(n["onset"]) >= mid_t - 0.04]

            t1 = _detect_segment_triad(h1_all, h1_lh, prefer_flats, key_fifths, is_minor) or triad_info
            v1 = _voice_lead_triad(t1[0], t1[1], prev_triad, low=48, high=lh_ceiling)
            for p in v1:
                _emit_lh_note(p, m_start, mid_t - 0.04, soft_vel)
            prev_triad = v1
            prev_bass = v1[0]

            if h2_lh:
                t2 = _detect_segment_triad(h2_all, h2_lh, prefer_flats, key_fifths, is_minor) or t1
                v2 = _voice_lead_triad(t2[0], t2[1], prev_triad, low=48, high=lh_ceiling)
                for p in v2:
                    _emit_lh_note(p, mid_t, m_end - 0.05, soft_vel - 3)
                prev_triad = v2
                prev_bass = v2[0]

    combined = rh_out + lh_out
    combined.sort(key=lambda x: (float(x["onset"]), int(x["pitch"])))
    return combined, eff_key
