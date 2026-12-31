"""Publication-grade MusicXML rhythm, meter, beaming, harmony, and voice helpers.

Implements standard music engraving rules (Elaine Gould, *Behind Bars*):
- Automatic meter detection (3/4 vs 4/4) + downbeat phase alignment for constant-tempo scores
- Musical legato duration cleanup (eliminates spurious 16th-rest "rest soup" from human finger lifts)
- Beat-boundary & imaginary-barline splitting for notes (with ties) and rests
- Beat-grouped 8th/16th beaming (`<beam number="1|2">`)
- Conditional 2-voice polyphony within a staff (preserves sustained bass/melody over inner accompaniment)
- Duration- and bass-weighted chord symbol detection (prevents passing-tone false chords like Caug)
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Tuple
import xml.etree.ElementTree as ET

import numpy as np

_SHARP_SPELLING = [
    ("C", 0), ("C", 1), ("D", 0), ("D", 1), ("E", 0), ("F", 0),
    ("F", 1), ("G", 0), ("G", 1), ("A", 0), ("A", 1), ("B", 0),
]
_FLAT_SPELLING = [
    ("C", 0), ("D", -1), ("D", 0), ("E", -1), ("E", 0), ("F", 0),
    ("G", -1), ("G", 0), ("A", -1), ("A", 0), ("B", -1), ("B", 0),
]

_SHARP_ORDER = ("F", "C", "G", "D", "A", "E", "B")
_FLAT_ORDER = ("B", "E", "A", "D", "G", "C", "F")
_STEP_TO_NATURAL_PC = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
_PC_TO_NATURAL_STEP = {v: k for k, v in _STEP_TO_NATURAL_PC.items()}
_ALTER_TO_ACCIDENTAL = {
    -2: "flat-flat",
    -1: "flat",
    0: "natural",
    1: "sharp",
    2: "double-sharp",
}


def key_signature_alters(fifths: int) -> Dict[str, int]:
    """Return active key-signature alteration (`-1`, `0`, `+1`) for each diatonic letter `C..B`."""
    alters = {step: 0 for step in _STEP_TO_NATURAL_PC}
    clamped = max(-7, min(7, int(fifths)))
    if clamped > 0:
        for step in _SHARP_ORDER[:clamped]:
            alters[step] = 1
    elif clamped < 0:
        for step in _FLAT_ORDER[:-clamped]:
            alters[step] = -1
    return alters


def build_key_spelling(fifths: int, is_minor: bool = False) -> List[Tuple[str, int]]:
    """Build a key-aware 12-pitch-class `(step, alter)` table for any Major/Minor key.

    Guarantees:
    - All 7 diatonic scale degrees spell cleanly with zero spurious accidentals
      (e.g., `E#` in `F# Major`, `Cb` in `Gb Major`/`Eb Minor`).
    - Minor keys spell the harmonic-minor leading tone as a raised 7th (e.g., `C#` in `D Minor`,
      `F#` in `G Minor`, `G#` in `A Minor`, `E#` in `F# Minor`, `B#` in `C# Minor`) and the
      Neapolitan `b2` as a flat (`Bb` in `A Minor`, `Eb` in `D Minor`).
    - Major keys follow standard tonal spelling (`#1`/`b2`, `b3`, `#4`, `b6`, `b7`), preferring
      natural white-key spellings over exotic enharmonics whenever available.
    """
    key_alters = key_signature_alters(fifths)
    table: List[Optional[Tuple[str, int]]] = [None] * 12

    # 1. Place all 7 diatonic degrees of the key signature verbatim
    for step, alter in key_alters.items():
        pc = (_STEP_TO_NATURAL_PC[step] + alter) % 12
        table[pc] = (step, alter)

    # 2. In minor keys, spell the harmonic-minor leading tone (#7) cleanly if single-accidental
    if is_minor:
        minor_tonic_pc = (fifths * 7 + 9) % 12
        lead_pc = (minor_tonic_pc - 1) % 12
        if table[lead_pc] is None:
            # Raised 7th letter is one step below tonic letter (e.g., G# for A, C# for D, E# for F#, B# for C#)
            tonic_step = table[minor_tonic_pc][0] if table[minor_tonic_pc] is not None else "A"
            letters = ("C", "D", "E", "F", "G", "A", "B")
            lead_step = letters[(letters.index(tonic_step) - 1) % 7]
            diff = (lead_pc - _STEP_TO_NATURAL_PC[lead_step]) % 12
            if diff > 6:
                diff -= 12
            if abs(diff) <= 1:
                table[lead_pc] = (lead_step, diff)

    # 3. Fill remaining chromatic pitch classes idiomatically
    tonic_pc = (fifths * 7 + (9 if is_minor else 0)) % 12
    for pc in range(12):
        if table[pc] is not None:
            continue
        # White-key chromatic tones are always cleanest as naturals (cancels a key sharp/flat)
        if pc in _PC_TO_NATURAL_STEP:
            table[pc] = (_PC_TO_NATURAL_STEP[pc], 0)
            continue

        rel = (pc - tonic_pc) % 12
        if is_minor:
            # b2 (Neapolitan) -> flat; #3, #4, #6, #7 -> sharp (unless deep flat key <= -4)
            use_flat = (rel == 1) or (fifths <= -4)
        else:
            # Major: b3, b7 -> flat; #4 -> sharp; #1 -> sharp unless deep flat; b6 -> flat unless sharp key
            if rel in (3, 10):
                use_flat = True
            elif rel == 6:
                use_flat = False
            elif rel == 1:
                use_flat = fifths <= -3
            elif rel == 8:
                use_flat = fifths <= 0
            else:
                use_flat = fifths < 0
        table[pc] = _FLAT_SPELLING[pc] if use_flat else _SHARP_SPELLING[pc]

    return [x if x is not None else _SHARP_SPELLING[i] for i, x in enumerate(table)]


def midi_to_step_alter_octave(midi_p: int, spelling: Sequence[Tuple[str, int]]) -> Tuple[str, int, int]:
    """Convert MIDI pitch to exact MusicXML `(step, alter, octave)` including B#/Cb octave wraps."""
    step, alter = spelling[midi_p % 12]
    natural_pc = _STEP_TO_NATURAL_PC[step]
    octave = ((midi_p - alter - natural_pc) // 12) - 1
    return step, alter, octave

# Chord templates: (musicxml_kind, interval_set, min_coverage_ratio, priority_bonus)
_CHORD_TEMPLATES: List[Tuple[str, set, float, float]] = [
    ("major", {0, 4, 7}, 0.72, 1.2),
    ("minor", {0, 3, 7}, 0.72, 1.2),
    ("dominant", {0, 4, 7, 10}, 0.78, 0.9),
    ("major-seventh", {0, 4, 7, 11}, 0.80, 0.85),
    ("minor-seventh", {0, 3, 7, 10}, 0.80, 0.85),
    ("diminished", {0, 3, 6}, 0.84, 0.4),
    ("suspended-fourth", {0, 5, 7}, 0.88, 0.2),
    ("augmented", {0, 4, 8}, 0.92, 0.0),
]


def _extract_attack_clusters(notes: Sequence[Dict]) -> List[Tuple[float, float, int, float, int]]:
    """Collapse simultaneous chord notes within 45ms into `(time, weight, min_pitch, max_dur, count)`."""
    sorted_notes = sorted(notes, key=lambda n: (float(n["onset"]), int(n["pitch"])))
    attacks: List[Tuple[float, float, int, float, int]] = []
    cur_t = float(sorted_notes[0]["onset"])
    cur_group: List[Dict] = [sorted_notes[0]]

    def _flush(grp: List[Dict]) -> None:
        t_avg = sum(float(x["onset"]) for x in grp) / len(grp)
        min_p = min(int(x["pitch"]) for x in grp)
        max_dur = max(max(0.05, float(x["offset"]) - float(x["onset"])) for x in grp)
        max_vel = max(float(x.get("velocity", 75)) for x in grp) / 127.0
        w = 0.6 + 0.35 * min(4, len(grp)) + 0.5 * max_vel
        attacks.append((t_avg, w, min_p, max_dur, len(grp)))

    for n in sorted_notes[1:]:
        if float(n["onset"]) - cur_t <= 0.045:
            cur_group.append(n)
        else:
            _flush(cur_group)
            cur_t = float(n["onset"])
            cur_group = [n]
    _flush(cur_group)
    return attacks


def detect_meter_and_tempo(
    notes: Sequence[Dict],
    bpm: float,
    requested_time_sig: Optional[str] = "auto",
    bpm_locked: bool = False,
) -> Tuple[str, int, int, float, float]:
    """Detect `(time_sig, beats_num, beat_type, first_downbeat_sec, refined_bpm)` robustly under rubato.

    Uses local 14s windowed bass-bar / tactus KDE ratios so human rubato tempo drift across a
    multi-minute performance never washes out 3/4 vs 4/4 periodicity, and catches fast 3/4 waltzes
    (like Rachmaninoff's *Liebesleid*) that naive global IOI estimators half-tempo to ~80 BPM.
    """
    explicit_ts: Optional[Tuple[str, int, int]] = None
    if requested_time_sig and requested_time_sig.lower() != "auto" and "/" in requested_time_sig:
        try:
            num, den = [int(x) for x in requested_time_sig.split("/", 1)]
            if num in (2, 3, 4, 6) and den in (4, 8):
                explicit_ts = (f"{num}/{den}", num, den)
        except Exception:
            pass

    base_bpm = float(bpm) if bpm and bpm > 20 else 110.0
    if len(notes) < 8:
        if explicit_ts:
            return explicit_ts[0], explicit_ts[1], explicit_ts[2], 0.0, base_bpm
        return "4/4", 4, 4, 0.0, base_bpm

    attacks = _extract_attack_clusters(notes)
    if len(attacks) < 6:
        if explicit_ts:
            return explicit_ts[0], explicit_ts[1], explicit_ts[2], 0.0, base_bpm
        return "4/4", 4, 4, 0.0, base_bpm

    # Extract deep-bass structural anchors (local pitch dips / sustained low bass notes)
    bass_anchors: List[Tuple[float, int]] = []
    for i, (t_a, _, min_p, max_dur, _) in enumerate(attacks):
        if min_p >= 58:
            continue
        prev_p = attacks[i - 1][2] if i > 0 else 128
        next_p = attacks[i + 1][2] if i + 1 < len(attacks) else 128
        if min_p <= 48 or (min_p <= prev_p - 4 and min_p <= next_p - 2) or (min_p < 55 and max_dur >= 0.45):
            if not bass_anchors or (t_a - bass_anchors[-1][0]) >= 0.45:
                bass_anchors.append((t_a, min_p))

    # Local-windowed bass-bar / local-tactus ratio voting (rubato-immune!)
    t0, t_end = attacks[0][0], attacks[-1][0]
    votes_3 = 0.0
    votes_4 = 0.0
    local_beats: List[float] = []
    grid = np.linspace(0.28, 1.15, 88)
    cur = t0
    while cur < t_end:
        sub_a = [a for a in attacks if cur <= a[0] < cur + 14.0]
        sub_b = [b for b in bass_anchors if cur <= b[0] < cur + 14.0]
        if len(sub_a) >= 6:
            a_iois = [
                sub_a[i + 1][0] - sub_a[i][0]
                for i in range(len(sub_a) - 1)
                if 0.24 <= (sub_a[i + 1][0] - sub_a[i][0]) <= 1.25
            ]
            if a_iois:
                kde = np.zeros_like(grid)
                for dt in a_iois:
                    kde += np.exp(-0.5 * ((grid - dt) / 0.04) ** 2)
                lb = float(grid[int(np.argmax(kde))])
                local_beats.append(lb)
                for i in range(len(sub_b)):
                    for j in range(i + 1, min(len(sub_b), i + 3)):
                        bdt = sub_b[j][0] - sub_b[i][0]
                        if 0.80 <= bdt <= 4.0:
                            r = bdt / lb
                            votes_3 += math.exp(-0.5 * ((r - 3.0) / 0.22) ** 2) + 0.35 * math.exp(-0.5 * ((r - 6.0) / 0.35) ** 2)
                            votes_4 += math.exp(-0.5 * ((r - 4.0) / 0.25) ** 2) + 0.35 * math.exp(-0.5 * ((r - 2.0) / 0.18) ** 2)
        cur += 7.0

    med_local_beat = float(np.median(local_beats)) if local_beats else (60.0 / base_bpm)
    med_local_bpm = 60.0 / max(0.28, med_local_beat)
    refined_bpm = base_bpm

    # Fallback global salience check for pieces with no deep bass (e.g. high-register etudes)
    beat_sec = 60.0 / base_bpm
    sigma = 0.16 * beat_sec
    sample_attacks = attacks[:240]
    best_phi = 0.0
    best_phi_score = -1.0
    for k in range(36):
        phi = (k / 36.0) * beat_sec
        sc = 0.0
        for t_a, w_a, _, _, _ in sample_attacks:
            rem = (t_a - phi) % beat_sec
            dist = min(rem, beat_sec - rem)
            sc += w_a * math.exp(-0.5 * (dist / sigma) ** 2)
        if sc > best_phi_score:
            best_phi_score = sc
            best_phi = phi

    t_first = attacks[0][0]
    b_start = int(round((t_first - best_phi) / beat_sec))
    t_last = min(attacks[-1][0], t_first + 48.0 * beat_sec)
    n_beats = max(8, int(round((t_last - (best_phi + b_start * beat_sec)) / beat_sec)) + 1)
    sal = [0.0] * n_beats
    bass_pc_at_beat: List[Optional[int]] = [None] * n_beats

    for t_a, w_a, min_p, max_dur, _ in attacks:
        if t_a > t_last + 0.3 * beat_sec:
            break
        bf = (t_a - (best_phi + b_start * beat_sec)) / beat_sec
        bi = int(round(bf))
        if 0 <= bi < n_beats and abs(bf - bi) <= 0.28:
            bass_bonus = 2.6 if min_p < 55 else (1.0 if min_p < 60 else 0.0)
            dur_bonus = 1.0 if max_dur >= 1.4 * beat_sec else 0.0
            sal[bi] += w_a + bass_bonus + dur_bonus
            if min_p < 58 and bass_pc_at_beat[bi] is None:
                bass_pc_at_beat[bi] = min_p % 12

    prev_bpc: Optional[int] = None
    for bi in range(n_beats):
        if bass_pc_at_beat[bi] is not None:
            if prev_bpc is not None and bass_pc_at_beat[bi] != prev_bpc:
                sal[bi] += 1.6
            prev_bpc = bass_pc_at_beat[bi]

    mean_sal = sum(sal) / max(1, len(sal))

    def _best_downbeat_phase(meter_beats: int) -> Tuple[int, float]:
        best_d = 0
        best_sc = -1e9
        for d in range(meter_beats):
            db_vals = [sal[i] for i in range(d, n_beats, meter_beats)]
            off_vals = [sal[i] for i in range(n_beats) if (i % meter_beats) != d]
            if not db_vals or not off_vals:
                continue
            db_m = sum(db_vals) / len(db_vals)
            off_m = sum(off_vals) / len(off_vals)
            sc = (db_m - off_m) / (mean_sal + 1e-6)
            if meter_beats == 4:
                b3_vals = [sal[i] for i in range((d + 2) % 4, n_beats, 4)]
                if b3_vals:
                    b3_m = sum(b3_vals) / len(b3_vals)
                    sc += 0.12 * ((b3_m - off_m) / (mean_sal + 1e-6))
            if sc > best_sc:
                best_sc = sc
                best_d = d
        return best_d, best_sc

    if explicit_ts:
        ts_str, beats_num, beat_type = explicit_ts
        bar_beats = beats_num if beat_type == 4 else (3 if beats_num == 6 else beats_num)
        best_d, _ = _best_downbeat_phase(bar_beats)
        # If user explicitly asked for 3/4 on a half-tempo waltz, snap to true waltz tempo
        if not bpm_locked and beats_num == 3 and beat_type == 4 and base_bpm <= 96.0 and 125.0 <= med_local_bpm <= 185.0:
            if votes_3 > 4.0:
                refined_bpm = round(min(172.0, med_local_bpm), 1)
    else:
        d3, sc3 = _best_downbeat_phase(3)
        d4, sc4 = _best_downbeat_phase(4)
        local_triple_wins = votes_3 > max(1.5, votes_4 * 1.12)
        global_triple_wins = (votes_3 + votes_4 < 3.0) and (sc3 > max(0.24, sc4 * 1.15))
        if local_triple_wins or global_triple_wins:
            ts_str, beats_num, beat_type = "3/4", 3, 4
            best_d = d3
            # Fast 3/4 waltz (e.g. Liebesleid ~155 BPM) half-tempo'd to ~80 BPM -> restore true waltz beat!
            if not bpm_locked and base_bpm <= 96.0 and 125.0 <= med_local_bpm <= 185.0 and votes_3 >= 8.0:
                refined_bpm = round(min(168.0, med_local_bpm), 1)
        else:
            ts_str, beats_num, beat_type = "4/4", 4, 4
            best_d = d4

    # Compute first musical downbeat timestamp >= 0.0
    beat_sec_ref = 60.0 / refined_bpm
    first_db = best_phi + (b_start + best_d) * beat_sec
    if bass_anchors and abs(refined_bpm - base_bpm) > 20.0:
        first_db = bass_anchors[0][0]
    bar_sec = beats_num * beat_sec_ref * (4.0 / beat_type)
    while first_db - bar_sec >= max(0.0, t_first - 0.35 * beat_sec_ref):
        first_db -= bar_sec
    if first_db < 0.0 or first_db <= 0.16:
        first_db = 0.0

    return ts_str, beats_num, beat_type, round(first_db, 4), round(refined_bpm, 1)


def detect_meter_and_downbeat(
    notes: Sequence[Dict],
    bpm: float,
    requested_time_sig: Optional[str] = "auto",
) -> Tuple[str, int, int, float]:
    """Backwards-compatible 4-tuple wrapper around `detect_meter_and_tempo`."""
    ts, num, den, first_db, _ = detect_meter_and_tempo(notes, bpm, requested_time_sig=requested_time_sig)
    return ts, num, den, first_db


def track_midi_beats_dp(
    notes: Sequence[Dict],
    target_bpm: float,
    beats_num: int,
    beat_type: int,
    *,
    only_if_rubato: bool = True,
) -> Optional[Dict[str, Any]]:
    """Pure-NumPy Ellis-style Dynamic Programming rubato beat & deep-bass downbeat tracker.

    - Skips synthetic/quantized MIDI when `only_if_rubato=True` and median beat residual < 42ms,
      preserving exact constant-tempo grids on digital scores.
    - On expressive human audio transcriptions, locks every barline to real bass/chord downbeats
      so rubato tempo drift never causes 16th-rest clutter.
    """
    if len(notes) < 16 or target_bpm <= 25:
        return None

    attacks = _extract_attack_clusters(notes)
    if len(attacks) < 12:
        return None

    t_start = attacks[0][0]
    t_end = max(float(n["offset"]) for n in notes)
    if t_end - t_start < 6.0:
        return None

    beat_sec = 60.0 / float(target_bpm)

    # Check if the recording actually exhibits human rubato (skip if already strictly quantized!)
    if only_if_rubato:
        # Find best global phase on first 24 beats, then measure residual across full piece
        sample = attacks[:160]
        best_phi = 0.0
        best_sc = -1.0
        sigma = 0.15 * beat_sec
        for k in range(24):
            phi = (k / 24.0) * beat_sec
            sc = sum(
                math.exp(-0.5 * (min((a[0] - phi) % beat_sec, beat_sec - ((a[0] - phi) % beat_sec)) / sigma) ** 2)
                for a in sample[:40]
            )
            if sc > best_sc:
                best_sc = sc
                best_phi = phi
        # Compare phase in second half vs first half: constant quantized MIDI has near-zero drift
        sub_step = beat_sec / 4.0  # 16th-note grid
        resids = []
        for a in attacks[:300]:
            rem = (a[0] - best_phi) % sub_step
            resids.append(min(rem, sub_step - rem))
        med_resid = float(np.median(resids)) if resids else 0.0
        if med_resid < 0.018:
            return None

    # Build 10ms onset & deep-bass salience envelopes
    hop = 0.01
    n_frames = int(math.ceil((t_end + 1.0) / hop))
    if n_frames > 120_000:  # Guard against >20min files
        return None

    sal = np.zeros(n_frames, dtype=np.float32)
    bass_sal = np.zeros(n_frames, dtype=np.float32)

    for i, (t, w_base, mp, md, cnt) in enumerate(attacks):
        fi = int(round(t / hop))
        if 0 <= fi < n_frames:
            w = w_base + (0.55 if md >= 0.45 else 0.0)
            bw = 0.0
            if mp < 55:
                bw = 1.2 + (2.5 if mp < 50 else 0.0) + (1.5 if mp < 45 else 0.0)
                prev_mp = attacks[i - 1][2] if i > 0 else 128
                next_mp = attacks[i + 1][2] if i + 1 < len(attacks) else 128
                if mp <= prev_mp - 5:
                    bw += 2.2
                if mp <= next_mp - 5:
                    bw += 2.2
                if md >= beat_sec * 1.4:
                    bw += 1.2
            sal[fi] += w + 0.35 * bw
            bass_sal[fi] += bw

    kx = np.arange(-6, 7, dtype=np.float32)
    kern = np.exp(-0.5 * (kx / 2.2) ** 2)
    sal_s = np.convolve(sal, kern, mode="same")
    bass_s = np.convolve(bass_sal, kern, mode="same")

    sal_nz = sal_s[sal_s > 0.05]
    sal_s /= max(1e-3, float(np.percentile(sal_nz, 75)) if len(sal_nz) else 1.0)
    b_nz = bass_s[bass_s > 0.05]
    bass_s /= max(1e-3, float(np.percentile(b_nz, 75)) if len(b_nz) else 1.0)

    period = int(round(beat_sec / hop))
    p_min = max(18, int(round(period * 0.62)))
    p_max = min(220, int(round(period * 1.48)))
    lags = np.arange(p_min, p_max + 1, dtype=np.float32)
    pen = -7.5 * (np.log(lags / float(period)) ** 2)

    dp = np.copy(sal_s)
    back = np.full(n_frames, -1, dtype=np.int32)
    for t_i in range(p_min, n_frames):
        lo = max(0, t_i - p_max)
        hi = t_i - p_min + 1
        seg = dp[lo:hi]
        # Reverse-slice precomputed penalty table so lag = t_i - idx maps cleanly without allocation
        n_seg = hi - lo
        p_seg = pen[:n_seg][::-1]
        scores = seg + p_seg
        best_rel = int(np.argmax(scores))
        if scores[best_rel] > 0.0:
            dp[t_i] = sal_s[t_i] + scores[best_rel]
            back[t_i] = lo + best_rel

    end_lo = max(0, int(round((t_end - 1.5 * beat_sec) / hop)))
    end_hi = min(n_frames, int(round((t_end + 0.5) / hop)))
    cur_f = end_lo + int(np.argmax(dp[end_lo:end_hi]))
    beat_frames: List[int] = []
    while cur_f >= 0:
        beat_frames.append(cur_f)
        cur_f = int(back[cur_f])
    beat_frames.reverse()

    beats = [f * hop for f in beat_frames if f * hop >= max(0.0, t_start - 0.5)]
    bar_beats = beats_num if beat_type == 4 else (3 if beats_num == 6 else beats_num)
    if len(beats) < bar_beats * 2:
        return None

    # Pick downbeat phase anchored strongly to deep bass attacks (±40ms tolerance)
    nb = len(beats)
    b_val = np.array(
        [
            float(np.max(bass_s[max(0, int(round(t / hop)) - 4) : min(n_frames, int(round(t / hop)) + 5)]))
            for t in beats
        ],
        dtype=np.float32,
    )
    s_val = np.array([float(sal_s[min(n_frames - 1, int(round(t / hop)))]) for t in beats], dtype=np.float32)

    best_ph = max(
        range(bar_beats),
        key=lambda ph: sum(b_val[i] + 0.08 * s_val[i] for i in range(ph, nb, bar_beats))
        / max(1, len(range(ph, nb, bar_beats))),
    )
    downbeats = [beats[i] for i in range(best_ph, nb, bar_beats)]

    from app.features.engrave.beat_tracker import build_rubato_beat_grid

    return build_rubato_beat_grid(
        beats,
        downbeats,
        t_end,
        requested_time_sig=f"{beats_num}/{beat_type}",
        fallback_bpm=target_bpm,
        source="dp_rubato",
        first_note_sec=t_start,
    )


def detect_weighted_chord_label(
    bar_notes: Sequence[Dict],
    prefer_flats: bool,
    key_fifths: int = 0,
    is_minor: bool = False,
) -> Optional[Tuple[str, str, str]]:
    """Duration- and bass-weighted chord detector (avoids passing-tone false labels like Caug)."""
    if len(bar_notes) < 3:
        return None

    pc_weights = [0.0] * 12
    lowest_pitch = min(int(n["pitch"]) for n in bar_notes)
    bass_pc = lowest_pitch % 12

    for n in bar_notes:
        p = int(n["pitch"])
        dur = max(0.06, float(n["offset"]) - float(n["onset"]))
        vel_w = 0.6 + 0.4 * (float(n.get("velocity", 75)) / 127.0)
        is_bass = (p <= lowest_pitch + 2) or (p < 55 and n.get("hand") == "L")
        pc_weights[p % 12] += dur * vel_w * (2.2 if is_bass else 1.0)

    total_w = sum(pc_weights)
    if total_w <= 1e-6:
        return None

    # Keep pitch classes contributing at least 7% of bar harmonic weight (filters quick passing tones!)
    active_pcs = [pc for pc in range(12) if (pc_weights[pc] / total_w) >= 0.07]
    if len(active_pcs) < 3:
        return None

    # Build diatonic scale set for mild in-key preference
    tonic_maj = (key_fifths * 7) % 12
    diatonic = {(tonic_maj + iv) % 12 for iv in (0, 2, 4, 5, 7, 9, 11)}

    best: Optional[Tuple[float, int, str]] = None
    for root in active_pcs:
        for kind, tmpl, min_cov, prio in _CHORD_TEMPLATES:
            chord_pcs = {(root + iv) % 12 for iv in tmpl}
            # Require all core triad tones to be present among active pitch classes
            if not chord_pcs.issubset(set(active_pcs)):
                continue
            covered = sum(pc_weights[pc] for pc in chord_pcs) / total_w
            if covered < min_cov:
                continue
            score = covered * 10.0 + prio
            if root == bass_pc:
                score += 1.6  # Root position bass strongly confirms root
            elif bass_pc in chord_pcs:
                score += 0.6  # Clean 1st/2nd inversion
            else:
                score -= 1.2  # Non-chord bass note -> unlikely
            if chord_pcs.issubset(diatonic):
                score += 0.45
            if best is None or score > best[0]:
                best = (score, root, kind)

    if best is None:
        return None
    _, root_pc, kind = best
    spelling = build_key_spelling(key_fifths, is_minor=is_minor)
    step, alter = spelling[root_pc]
    return step, str(alter), kind


def clean_hand_events(
    attack_map: Dict[int, List[Tuple[int, int, Optional[int], bool, Optional[str]]]],
    measure_ticks: int,
    divisions: int,
    prefer_eighth_grid: bool = False,
    *,
    is_human_timing: bool = False,
    frac_ticks: Optional[Dict[int, float]] = None,
) -> List[Tuple[int, int, int, List[Tuple[int, Optional[int], bool, Optional[str]]]]]:
    """Convert quantized tick attacks into clean musical events `(start, clipped_end, raw_end, pf_list)`.

    - On human rubato performances (`is_human_timing=True`), snaps isolated odd-16th jitter
      attacks (attacks with NO adjacent 16th neighbor in that hand) to the closest clean 8th/beat
      using fractional tick position while preserving 100% of genuine 16th runs, arpeggios, and
      dotted-8th+16th rhythms.
    - Absorbs tiny 1-tick articulation release gaps and rounds spurious odd-16th release tails
      followed by silence (`dur=3,5,7,9,11` -> clean beat/8th) to eliminate rest/tie soup.
    - Preserves `raw_end` so 2-voice polyphony can keep genuinely sustained bass/melody ringing.
    """
    if not attack_map:
        return []

    def _pick_even_target(
        st: int,
        occupied: set,
        raw_t: float,
    ) -> int:
        cand_lo = st - 1
        cand_hi = st + 1
        if cand_hi >= measure_ticks:
            return cand_lo
        if cand_lo < 0:
            return cand_hi
        strong_mod = 4 if divisions == 4 else 4  # beat in divs=4; 8th/beat in divs=8
        # Distance from continuous fractional tick to each even neighbor, with mild strong-grid prior
        d_lo = abs(raw_t - float(cand_lo)) - (0.18 if cand_lo % strong_mod == 0 else 0.0)
        d_hi = abs(float(cand_hi) - raw_t) - (0.18 if cand_hi % strong_mod == 0 else 0.0)
        # Avoid colliding into an already-occupied neighbor when the other even neighbor is free
        if cand_lo in occupied and cand_hi not in occupied:
            d_lo += 0.45
        elif cand_hi in occupied and cand_lo not in occupied:
            d_hi += 0.45
        return cand_lo if d_lo <= d_hi else cand_hi

    working: Dict[int, List[Tuple[int, int, Optional[int], bool, Optional[str]]]] = {}
    if divisions in (4, 8) and (prefer_eighth_grid or is_human_timing):
        orig_keys = set(attack_map.keys())
        for st in sorted(orig_keys):
            items = attack_map[st]
            snapped = st
            if st % 2 == 1:
                raw_t = float(frac_ticks.get(st, float(st))) if frac_ticks is not None else float(st)
                if prefer_eighth_grid:
                    snapped = _pick_even_target(st, orig_keys, raw_t)
                elif is_human_timing:
                    # Only snap ISOLATED odd-grid attacks (neither st-1 nor st+1 exists in this hand).
                    # Preserves all consecutive 16th/32nd runs & dotted-8th+16th / dotted-16th+32nd intact!
                    has_left = (st - 1) in orig_keys
                    has_right = (st + 1) in orig_keys
                    if not has_left and not has_right:
                        is_tight_pickup = (
                            divisions == 4
                            and st == measure_ticks - 1
                            and (st - 3) in orig_keys
                            and raw_t >= (float(st) - 0.25)
                            and any(d >= 2 for _, d, *_ in attack_map[st - 3])
                        )
                        if not is_tight_pickup:
                            snapped = _pick_even_target(st, orig_keys, raw_t)
            snapped = max(0, min(measure_ticks - 1, snapped))
            # Adjust note duration by the tiny snap shift so end time stays musically consistent
            shift = snapped - st
            if shift != 0:
                adj_items = [
                    (p, max(1, min(measure_ticks - snapped, d - shift)), f, fl, nid)
                    for p, d, f, fl, nid in items
                ]
                working.setdefault(snapped, []).extend(adj_items)
            else:
                working.setdefault(snapped, []).extend(items)
    else:
        working = attack_map

    starts = sorted(working.keys())
    events: List[Tuple[int, int, int, List[Tuple[int, Optional[int], bool, Optional[str]]]]] = []

    for idx, st in enumerate(starts):
        items = working[st]
        pf_list = [(p, f, fl, nid) for p, _, f, fl, nid in items]
        durs = sorted(d for _, d, *_ in items)
        # Upper-quartile duration represents the true chord hold (not the earliest finger lift)
        rep_dur = durs[min(len(durs) - 1, int(len(durs) * 0.75))]
        if prefer_eighth_grid and divisions in (4, 8) and rep_dur == 1:
            rep_dur = 2

        next_st = starts[idx + 1] if idx + 1 < len(starts) else measure_ticks
        raw_end = min(measure_ticks, st + max(1, rep_dur))
        end_t = min(next_st, raw_end)

        # Absorb tiny articulation gaps before the next attack or barline ("anti-rest-soup")
        gap = next_st - end_t
        dur_so_far = end_t - st
        if divisions in (4, 8) and dur_so_far == 1 and st % 2 == 0 and next_st >= st + 2:
            # Crisp staccato chord/note on an even grid -> clean 8th (divs=4) or 16th (divs=8), not 1-tick + 1-tick rest
            end_t = st + 2
            dur_so_far = 2
            gap = next_st - end_t
        if divisions <= 8 and gap == 1 and dur_so_far >= 2:
            end_t = next_st
            dur_so_far = end_t - st
            gap = 0
        elif divisions <= 8 and gap == 1 and next_st == measure_ticks and dur_so_far >= 1:
            end_t = measure_ticks
            dur_so_far = end_t - st
            gap = 0
        elif divisions == 4:
            # Round ugly odd durations cleanly to beat/8th boundaries when followed by silence (never into an active odd-16th)
            if st % 4 == 0 and dur_so_far in (3, 7, 11, 15) and st + dur_so_far + 1 <= next_st:
                end_t = st + dur_so_far + 1
            elif st % 2 == 0 and end_t < next_st and (end_t % 2 == 1):
                if dur_so_far in (5, 9, 13):
                    # 1 tick past a clean quarter/half/dotted-half followed by rest -> trim to clean beat
                    end_t -= 1
                elif dur_so_far in (3, 7, 11) and end_t + 1 <= next_st:
                    end_t += 1
            elif prefer_eighth_grid and gap == 2 and dur_so_far >= 4 and (next_st % 4 == 0):
                end_t = next_st
        elif divisions == 8:
            # Same clean even-grid (16th/8th) duration rounding on 32nd-note grids when followed by silence
            if st % 2 == 0 and end_t < next_st and (end_t % 2 == 1):
                if (end_t + 1) % 4 == 0 and end_t + 1 <= next_st:
                    end_t += 1
                elif dur_so_far >= 3:
                    end_t -= 1
        elif divisions == 16:
            # Preserve rapid 64th/32nd runs (< 8th duration) verbatim, while rounding finger-lift
            # release tails on held notes (>= 8th) to clean 16th/8th boundaries so 1/64 never spawns
            # trailing tied 64th notes + 32nd/64th rest soup before barlines.
            if dur_so_far >= 8:
                if gap <= 4 and (next_st == measure_ticks or next_st % 4 == 0):
                    end_t = next_st
                elif end_t < next_st and (end_t % 4 != 0):
                    snapped_end = int(round(end_t / 4.0)) * 4
                    if snapped_end > st and snapped_end <= next_st:
                        end_t = snapped_end

        # Also clean raw_end similarly so sustained voice-2 notes land on clean beats
        if divisions <= 8 and raw_end < measure_ticks and (measure_ticks - raw_end) == 1 and (raw_end - st) >= 2:
            raw_end = measure_ticks
        elif divisions == 4 and st % 2 == 0 and (raw_end % 2 == 1) and raw_end < measure_ticks:
            r_dur = raw_end - st
            if r_dur in (3, 7, 11, 15) and raw_end + 1 <= measure_ticks:
                raw_end += 1
            elif r_dur in (5, 9, 13):
                raw_end -= 1
        elif divisions == 8 and st % 2 == 0 and (raw_end % 2 == 1) and raw_end < measure_ticks:
            if (raw_end + 1) % 4 == 0 and raw_end + 1 <= measure_ticks:
                raw_end += 1
            elif (raw_end - st) >= 3:
                raw_end -= 1
        elif divisions == 16 and (raw_end - st) >= 8 and raw_end < measure_ticks:
            if (measure_ticks - raw_end) <= 4:
                raw_end = measure_ticks
            elif raw_end % 4 != 0:
                snapped_raw = int(round(raw_end / 4.0)) * 4
                if snapped_raw > st and snapped_raw <= measure_ticks:
                    raw_end = snapped_raw

        events.append((st, max(st + 1, end_t), max(st + 1, raw_end), pf_list))

    return events


def split_polyphonic_voices(
    events: List[Tuple[int, int, int, List[Tuple[int, Optional[int], bool, Optional[str]]]]],
    measure_ticks: int,
    divisions: int,
    *,
    pedal_active: bool = False,
    staff: int = 1,
) -> Tuple[
    List[Tuple[int, int, List[Tuple[int, Optional[int], bool, Optional[str]]]]],
    List[Tuple[int, int, List[Tuple[int, Optional[int], bool, Optional[str]]]]],
]:
    """Optionally split a staff's events into `(voice_upper, voice_lower)` when a sustained
    bass/melody note genuinely rings >= 1 beat past an inner accompaniment chord.

    When `pedal_active=True` (sustain pedal `CC64` is held and already printed underneath the
    measure), enforces strict genuine-polyphony criteria so pedal-extended melody/chord tails
    never shatter single-voice writing into colliding 2-voice rests and tie soup.
    Returns `(single_voice, [])` when the measure is cleanly homophonic.
    """
    if len(events) < 2:
        return ([(s, e, pf) for s, e, _, pf in events], [])

    if pedal_active:
        # Under active sustain pedal (`extend_pedal=True`), only allow clean, textbook 2-voice splits:
        # - Staff 2 (LH): a beat-1 low bass anchor (<= 52, 1-2 notes) sustaining >= 2 beats under
        #   distinctly higher accompaniment chord(s) (gap >= 5 semitones).
        # - Staff 1 (RH): a high sustained melody note (>= 2 beats) spanning >= 2 distinct lower
        #   accompaniment attacks underneath it (gap >= 5 semitones).
        if staff == 2:
            st0, _, raw0, pf0 = events[0]
            p0 = [p for p, *_ in pf0]
            if not (st0 == 0 and len(p0) <= 2 and max(p0) <= 52 and raw0 >= 2 * divisions):
                return ([(s, e, pf) for s, e, _, pf in events], [])
            upper_evs = []
            for s, ce, re, pf in events[1:]:
                ps = [p for p, *_ in pf]
                if min(ps) < max(p0) + 5:
                    return ([(es, ee, epf) for es, ee, _, epf in events], [])
                upper_evs.append((s, ce, pf))
            if not upper_evs:
                return ([(s, e, pf) for s, e, _, pf in events], [])
            lower_evs = [(0, min(measure_ticks, raw0), pf0)]
            return upper_evs, lower_evs

        # Staff 1 (RH) under sustain pedal: require a sustained melody over >= 2 lower attacks
        has_genuine_rh_poly = False
        for i, (st, _, raw_end, pf) in enumerate(events):
            if raw_end - st < 2 * divisions:
                continue
            p_cur = [p for p, *_ in pf]
            if len(p_cur) > 2:
                continue
            under_count = 0
            for j in range(i + 1, len(events)):
                nj_st, _, _, nj_pf = events[j]
                if nj_st >= raw_end:
                    break
                p_nxt = [p for p, *_ in nj_pf]
                if max(p_nxt) <= min(p_cur) - 5:
                    under_count += 1
            if under_count >= 2:
                has_genuine_rh_poly = True
                break
        if not has_genuine_rh_poly:
            return ([(s, e, pf) for s, e, _, pf in events], [])

    # Check if any sustained note genuinely overlaps the next attack by >= 1 beat with clear pitch separation
    has_sustained_overlap = False
    for i in range(len(events) - 1):
        st, clipped_end, raw_end, pf = events[i]
        next_st, _, _, next_pf = events[i + 1]
        if raw_end - next_st >= divisions:
            p_cur = [p for p, *_ in pf]
            p_nxt = [p for p, *_ in next_pf]
            # Clean bass pedal under higher chord (e.g. G2 held under B3-D4-F#4)
            # OR sustained high melody note over lower inner chord
            if max(p_cur) < min(p_nxt) or min(p_cur) > max(p_nxt):
                has_sustained_overlap = True
                break

    if not has_sustained_overlap:
        return ([(s, e, pf) for s, e, _, pf in events], [])

    # Assign each event to upper or lower voice based on pitch relative to overlapping neighbor
    upper: List[Tuple[int, int, List[Tuple[int, Optional[int], bool, Optional[str]]]]] = []
    lower: List[Tuple[int, int, List[Tuple[int, Optional[int], bool, Optional[str]]]]] = []

    upper_end = 0
    lower_end = 0
    for i, (st, clipped_end, raw_end, pf) in enumerate(events):
        avg_p = sum(p for p, *_ in pf) / len(pf)
        # Look at next event to see if this event is a sustained bass or sustained melody
        go_lower = False
        if i + 1 < len(events):
            n_st, _, _, n_pf = events[i + 1]
            if raw_end - n_st >= divisions:
                n_avg = sum(p for p, *_ in n_pf) / len(n_pf)
                if avg_p < n_avg:
                    go_lower = True
        if not go_lower and st < lower_end:
            # Lower voice is currently sustaining -> place this accompaniment in upper voice
            go_lower = False
        elif not go_lower and st < upper_end:
            # Upper voice is currently sustaining -> place this accompaniment in lower voice
            go_lower = True

        target_end = raw_end if not pedal_active else clipped_end
        if go_lower:
            if lower and lower[-1][1] > st:
                lower[-1] = (lower[-1][0], max(lower[-1][0] + 1, st), lower[-1][2])
            lower.append((st, min(measure_ticks, raw_end if (not pedal_active or i == 0) else target_end), pf))
            lower_end = lower[-1][1]
        else:
            if upper and upper[-1][1] > st:
                upper[-1] = (upper[-1][0], max(upper[-1][0] + 1, st), upper[-1][2])
            upper.append((st, min(measure_ticks, raw_end if (not pedal_active or (raw_end - st >= 2 * divisions)) else target_end), pf))
            upper_end = upper[-1][1]

    if not upper or not lower:
        return ([(s, e, pf) for s, e, _, pf in events], [])

    return upper, lower


def _ticks_to_single_symbol(dur_ticks: int, divisions: int) -> Optional[Tuple[str, bool]]:
    """Return `(musicxml_type, dotted)` if `dur_ticks` is ONE clean standard note/rest value."""
    if divisions == 16:
        mapping = {
            64: ("whole", False),
            48: ("half", True),
            32: ("half", False),
            24: ("quarter", True),
            16: ("quarter", False),
            12: ("eighth", True),
            8: ("eighth", False),
            6: ("16th", True),
            4: ("16th", False),
            3: ("32nd", True),
            2: ("32nd", False),
            1: ("64th", False),
        }
        return mapping.get(dur_ticks)
    if divisions == 8:
        mapping = {
            32: ("whole", False),
            24: ("half", True),
            16: ("half", False),
            12: ("quarter", True),
            8: ("quarter", False),
            6: ("eighth", True),
            4: ("eighth", False),
            3: ("16th", True),
            2: ("16th", False),
            1: ("32nd", False),
        }
        return mapping.get(dur_ticks)
    if divisions == 4:
        mapping = {
            16: ("whole", False),
            12: ("half", True),
            8: ("half", False),
            6: ("quarter", True),
            4: ("quarter", False),
            3: ("eighth", True),
            2: ("eighth", False),
            1: ("16th", False),
        }
        return mapping.get(dur_ticks)
    if divisions == 2:
        mapping = {
            8: ("whole", False),
            6: ("half", True),
            4: ("half", False),
            3: ("quarter", True),
            2: ("quarter", False),
            1: ("eighth", False),
        }
        return mapping.get(dur_ticks)
    return None


def _split_interval_cleanly(
    start: int,
    end: int,
    measure_ticks: int,
    divisions: int,
    beats_num: int,
    beat_type: int,
    is_rest: bool,
) -> List[Tuple[int, int, str, bool]]:
    """Split `[start, end)` into beat-grouped standard MusicXML durations respecting imaginary barlines.

    Returns list of `(seg_start, seg_end, ntype, dotted)` covering `[start, end)` exactly.
    """
    if end <= start:
        return []

    dur = end - start

    # Whole-measure rest or full-bar note
    if start == 0 and end == measure_ticks:
        sym = _ticks_to_single_symbol(dur, divisions)
        if sym is not None:
            return [(start, end, sym[0], sym[1])]

    is_4_4 = (beats_num == 4 and beat_type == 4 and measure_ticks == 4 * divisions)
    is_3_4 = (beats_num == 3 and beat_type == 4 and measure_ticks == 3 * divisions)
    mid_bar = 2 * divisions  # tick 8 in 4/4 (divisions=4)

    # Rule 1: Imaginary barline in 4/4 (never cross beat 3 unless full-bar or dotted-half from beat 1)
    if is_4_4 and start < mid_bar < end:
        allow_cross = (not is_rest) and start == 0 and dur in (3 * divisions, 4 * divisions)
        if not allow_cross:
            return (
                _split_interval_cleanly(start, mid_bar, measure_ticks, divisions, beats_num, beat_type, is_rest)
                + _split_interval_cleanly(mid_bar, end, measure_ticks, divisions, beats_num, beat_type, is_rest)
            )

    # Rule 2: Clean single-symbol checks (different strictness for rests vs notes)
    sym = _ticks_to_single_symbol(dur, divisions)
    half_q = max(1, divisions // 2)
    quarter_q = max(1, divisions // 4)
    eighth_q = max(1, divisions // 8)
    if sym is not None:
        if is_rest:
            # Rests: half rest only on [0, 2d) or [2d, 4d) in 4/4 (never across beats 2-3, never half rest in 3/4)
            if dur == 2 * divisions:
                if is_4_4 and start in (0, mid_bar):
                    return [(start, end, sym[0], sym[1])]
            elif dur == divisions:
                if start % divisions == 0:
                    return [(start, end, sym[0], sym[1])]
            elif dur == half_q:
                if start % half_q == 0:
                    return [(start, end, sym[0], sym[1])]
            elif divisions >= 8 and dur == quarter_q:
                if start % quarter_q == 0:
                    return [(start, end, sym[0], sym[1])]
            elif divisions >= 16 and dur == eighth_q:
                if start % eighth_q == 0:
                    return [(start, end, sym[0], sym[1])]
            elif dur == 1:
                return [(start, end, sym[0], sym[1])]
            # Never emit dotted rests (e.g. dotted-quarter or dotted-8th rest) in simple meters:
            # quarter + eighth or eighth + 16th is dramatically cleaner to sight-read!
        else:
            # Notes:
            if dur in (4 * divisions, 3 * divisions) and start == 0:
                return [(start, end, sym[0], sym[1])]
            if dur == 2 * divisions:
                if is_4_4 and start in (0, mid_bar):
                    return [(start, end, sym[0], sym[1])]
                if is_3_4 and start in (0, divisions):
                    return [(start, end, sym[0], sym[1])]
                if (not is_4_4 and not is_3_4) and start % divisions == 0:
                    return [(start, end, sym[0], sym[1])]
            if dur == int(divisions * 1.5) and start % divisions == 0:
                # Dotted quarter starting cleanly on a beat (e.g. beat 1 or beat 3 in 4/4, beat 1/2 in 3/4)
                return [(start, end, sym[0], sym[1])]
            if dur == divisions:
                # Quarter note on beat OR clean 8th-note syncopation inside a half-bar
                if start % divisions == 0 or (divisions >= 4 and start % half_q == 0 and (start // mid_bar) == ((end - 1) // mid_bar)):
                    return [(start, end, sym[0], sym[1])]
            if dur == (divisions * 3) // 4 and divisions >= 4 and start % divisions == 0:
                # Dotted 8th starting cleanly on a beat
                return [(start, end, sym[0], sym[1])]
            if dur == half_q and divisions >= 4 and start % half_q == 0:
                return [(start, end, sym[0], sym[1])]
            if divisions >= 8 and dur == (divisions * 3) // 8 and start % half_q == 0:
                # Dotted 16th starting cleanly on an 8th boundary
                return [(start, end, sym[0], sym[1])]
            if divisions >= 8 and dur == quarter_q and start % quarter_q == 0:
                return [(start, end, sym[0], sym[1])]
            if divisions == 16 and dur == 3 and start % quarter_q == 0:
                # Dotted 32nd starting cleanly on a 16th boundary
                return [(start, end, sym[0], sym[1])]
            if divisions == 16 and dur == eighth_q and start % eighth_q == 0:
                return [(start, end, sym[0], sym[1])]
            if dur == 1:
                return [(start, end, sym[0], sym[1])]

    # Rule 3: Complete partial starting beat first (Gould "complete the beat" rule)
    if start % divisions != 0:
        next_beat = ((start // divisions) + 1) * divisions
        cut = min(end, next_beat)
        if cut < end:
            return (
                _split_interval_cleanly(start, cut, measure_ticks, divisions, beats_num, beat_type, is_rest)
                + _split_interval_cleanly(cut, end, measure_ticks, divisions, beats_num, beat_type, is_rest)
            )
        # Inside a single beat: complete partial 8th -> 16th -> 32nd cleanly
        if divisions >= 4:
            half_beat = ((start // half_q) + 1) * half_q
            if start < half_beat < end:
                return (
                    _split_interval_cleanly(start, half_beat, measure_ticks, divisions, beats_num, beat_type, is_rest)
                    + _split_interval_cleanly(half_beat, end, measure_ticks, divisions, beats_num, beat_type, is_rest)
                )
        if divisions >= 8:
            next_16 = ((start // quarter_q) + 1) * quarter_q
            if start < next_16 < end:
                return (
                    _split_interval_cleanly(start, next_16, measure_ticks, divisions, beats_num, beat_type, is_rest)
                    + _split_interval_cleanly(next_16, end, measure_ticks, divisions, beats_num, beat_type, is_rest)
                )
        if divisions >= 16:
            next_32 = ((start // eighth_q) + 1) * eighth_q
            if start < next_32 < end:
                return (
                    _split_interval_cleanly(start, next_32, measure_ticks, divisions, beats_num, beat_type, is_rest)
                    + _split_interval_cleanly(next_32, end, measure_ticks, divisions, beats_num, beat_type, is_rest)
                )

    # Rule 4: Start is beat-aligned; peel off the largest legal clean chunk and recurse
    if is_rest:
        cand_durs = [
            2 * divisions,
            divisions,
            half_q,
            quarter_q if divisions >= 8 else 0,
            eighth_q if divisions >= 16 else 0,
            1,
        ]
    else:
        cand_durs = [
            3 * divisions,
            2 * divisions,
            int(divisions * 1.5),
            divisions,
            (divisions * 3) // 4 if divisions >= 4 else 0,
            half_q,
            (divisions * 3) // 8 if divisions >= 8 else 0,
            quarter_q if divisions >= 8 else 0,
            3 if divisions == 16 else 0,
            eighth_q if divisions >= 16 else 0,
            1,
        ]

    for cd in cand_durs:
        if cd <= 0 or cd >= dur:
            continue
        sub = _split_interval_cleanly(start, start + cd, measure_ticks, divisions, beats_num, beat_type, is_rest)
        if len(sub) == 1:
            return sub + _split_interval_cleanly(start + cd, end, measure_ticks, divisions, beats_num, beat_type, is_rest)

    # Final safety fallback (1-tick granularity)
    mid = start + max(1, dur // 2)
    return (
        _split_interval_cleanly(start, mid, measure_ticks, divisions, beats_num, beat_type, is_rest)
        + _split_interval_cleanly(mid, end, measure_ticks, divisions, beats_num, beat_type, is_rest)
    )


def _beam_group_index(tick: int, divisions: int, beats_num: int, beat_type: int) -> int:
    """Return the beam group bucket for `tick`.

    - Compound 6/8: 2 dotted-quarter groups of 3 eighths (`3 * (divisions // 2)` ticks each).
    - Simple 4/4: 2 half-bar groups of 4 eighths (falls back to quarter-beat when 16ths appear).
    - Simple 3/4, 2/4: quarter-note beat groups.
    """
    if beats_num == 6 and beat_type == 8:
        dotted_q = max(1, (3 * divisions) // 2)
        return tick // dotted_q
    if beats_num == 4 and beat_type == 4:
        return tick // (2 * divisions)
    return tick // divisions


def _tokenize_voice_events(
    events: List[Tuple[int, int, List[Tuple[int, Optional[int], bool, Optional[str]]]]],
    measure_ticks: int,
    divisions: int,
    beats_num: int,
    beat_type: int,
) -> List[Tuple]:
    """Flatten voice events into beat-grouped rest/note segment tokens across `[0, measure_ticks)`."""
    tokens: List[Tuple] = []
    cursor = 0
    for start_t, end_t, pf_list in sorted(events, key=lambda x: x[0]):
        s = max(cursor, min(start_t, measure_ticks - 1))
        if s > cursor:
            for rs, re, rtype, rdot in _split_interval_cleanly(
                cursor, s, measure_ticks, divisions, beats_num, beat_type, is_rest=True
            ):
                tokens.append(("rest", rs, re, rtype, rdot, None, False, False))
            cursor = s
        e = max(cursor + 1, min(end_t, measure_ticks))
        if e <= cursor:
            continue
        segs = _split_interval_cleanly(
            cursor, e, measure_ticks, divisions, beats_num, beat_type, is_rest=False
        )
        for seg_idx, (ns, ne, ntype, ndot) in enumerate(segs):
            tie_start = seg_idx < len(segs) - 1
            tie_stop = seg_idx > 0
            tokens.append(("note", ns, ne, ntype, ndot, pf_list, tie_start, tie_stop))
        cursor = e
        if cursor >= measure_ticks:
            break

    if cursor < measure_ticks:
        for rs, re, rtype, rdot in _split_interval_cleanly(
            cursor, measure_ticks, measure_ticks, divisions, beats_num, beat_type, is_rest=True
        ):
            tokens.append(("rest", rs, re, rtype, rdot, None, False, False))
    return tokens


def _resolve_staff_accidentals(
    voice_token_lists: Sequence[List[Tuple]],
    spelling: Sequence[Tuple[str, int]],
    key_fifths: int,
) -> Dict[Tuple[int, int, int], str]:
    """Resolve printed MusicXML `<accidental>` values chronologically across all voices on one staff.

    Tracks active alteration per `(step, octave)` starting from the key signature at barline start,
    skipping intra-measure tied continuations (`tie_stop=True`). Returns a map
    `(voice_slot, tok_idx, midi_p) -> accidental_text`.
    """
    key_alters = key_signature_alters(key_fifths)
    acc_state: Dict[Tuple[str, int], int] = {}
    items: List[Tuple[int, int, int, int]] = []  # (start_tick, midi_p, voice_slot, tok_idx)

    for v_slot, toks in enumerate(voice_token_lists):
        for tok_idx, tok in enumerate(toks):
            kind, s, _e, _ntype, _dotted, pf_list, _tie_start, tie_stop = tok
            if kind != "note" or tie_stop or not pf_list:
                continue
            seen_p = set()
            for p, *_ in pf_list:
                if p not in seen_p:
                    seen_p.add(p)
                    items.append((s, p, v_slot, tok_idx))

    items.sort(key=lambda x: (x[0], x[1], x[2], x[3]))
    resolved: Dict[Tuple[int, int, int], str] = {}

    for _s, midi_p, v_slot, tok_idx in items:
        step, alter, octave = midi_to_step_alter_octave(midi_p, spelling)
        expected = acc_state.get((step, octave), key_alters[step])
        if alter != expected:
            acc_text = _ALTER_TO_ACCIDENTAL.get(alter)
            if acc_text:
                resolved[(v_slot, tok_idx, midi_p)] = acc_text
            acc_state[(step, octave)] = alter
    return resolved


def _sanitize_chord_fingerings(
    ordered_pf: List[Tuple[int, Tuple[Optional[int], bool]]],
    staff: int,
) -> List[Tuple[int, Tuple[Optional[int], bool]]]:
    """Ensure multi-note chords quantized from arpeggios never display duplicate finger numbers."""
    if len(ordered_pf) <= 1:
        return ordered_pf
    fingers = [f for _, (f, _) in ordered_pf if f in (1, 2, 3, 4, 5)]
    if len(fingers) == len(ordered_pf) and len(set(fingers)) == len(fingers):
        return ordered_pf

    k = len(ordered_pf)
    span = ordered_pf[-1][0] - ordered_pf[0][0]
    presets = {
        2: [1, 5] if span >= 6 else [1, 3],
        3: [1, 3, 5],
        4: [1, 2, 4, 5],
    }
    spread = presets.get(k, [min(5, 1 + round(4 * j / max(1, k - 1))) for j in range(k)])
    if staff == 2:
        # Bass/LH: lowest pitch gets pinky (5), highest pitch gets thumb (1)
        spread = list(reversed(spread))

    out: List[Tuple[int, Tuple[Optional[int], bool]]] = []
    for idx, (midi_p, (finger, locked)) in enumerate(ordered_pf):
        if locked and finger in (1, 2, 3, 4, 5):
            out.append((midi_p, (finger, locked)))
        else:
            out.append((midi_p, (spread[idx], False)))
    return out


def _emit_inline_octave_shift(
    measure_el: ET.Element,
    *,
    staff: int,
    state: int,
    is_stop: bool,
) -> None:
    if state == 0:
        return
    size = "15" if abs(state) == 2 else "8"
    placement = "above" if state > 0 else "below"
    shift_type = "stop" if is_stop else ("down" if state > 0 else "up")
    d_el = ET.SubElement(measure_el, "direction", {"placement": placement})
    dt_el = ET.SubElement(d_el, "direction-type")
    ET.SubElement(
        dt_el,
        "octave-shift",
        {"type": shift_type, "size": size, "number": str(staff)},
    )
    ET.SubElement(d_el, "staff").text = str(staff)


def _compute_inline_ottava_for_tokens(
    tokens: Sequence[Tuple],
    clef: str,
    blocked_ticks: Optional[set] = None,
) -> List[int]:
    """Compute intra-measure octave-shift (`+2`=15ma, `+1`=8va, `0`=loco, `-1`=8vb, `-2`=15mb) per token.

    Used ONLY when whole-bar ottava is inactive (e.g., a measure that starts low on beat 1 and
    climbs 3+ ledger lines high on beats 3-4, or a 2-voice bar where Voice 2 holds a low whole
    note at tick 0 while Voice 1 plays a high passage later in the bar).
    """
    n = len(tokens)
    if n == 0:
        return []
    blocked = blocked_ticks or set()

    def _want_for_range(lo: int, hi: int) -> int:
        if clef == "G":
            if hi >= 96 and lo >= 79:
                return 2
            if hi >= 86 and lo >= 67:
                return 1
            if lo <= 43 and hi <= 60:
                return -2
            if lo <= 53 and hi <= 69:
                return -1
            return 0
        if hi >= 76 and lo >= 60:
            return 2
        if hi >= 67 and lo >= 50:
            return 1
        if lo <= 28 and hi <= 48:
            return -2
        if lo <= 35 and hi <= 55:
            return -1
        return 0

    def _fits_shift(lo: int, hi: int, sh: int) -> bool:
        if sh == 0:
            return True
        if clef == "G":
            if sh == 2:
                return lo >= 76
            if sh == 1:
                return lo >= 67
            if sh == -2:
                return hi <= 62
            if sh == -1:
                return hi <= 71
        else:
            if sh == 2:
                return lo >= 60
            if sh == 1:
                return lo >= 50
            if sh == -2:
                return hi <= 50
            if sh == -1:
                return hi <= 57
        return False

    def _is_extreme_single(lo: int, hi: int, sh: int) -> bool:
        if abs(sh) == 2:
            return True
        if clef == "G":
            return (sh == 1 and hi >= 90) or (sh == -1 and lo <= 50)
        return (sh == 1 and hi >= 72) or (sh == -1 and lo <= 31)

    raw = [0] * n
    ranges: List[Optional[Tuple[int, int]]] = [None] * n
    for idx, tok in enumerate(tokens):
        kind, s, _e, _ntype, _dot, pf_list, _ts, _te = tok
        if kind != "note" or not pf_list or s in blocked:
            continue
        ps = [p for p, *_ in pf_list]
        lo, hi = min(ps), max(ps)
        ranges[idx] = (lo, hi)
        raw[idx] = _want_for_range(lo, hi)

    if not any(raw):
        return [0] * n

    # Expand strong shifts slightly onto immediately adjacent compatible notes (e.g. F5-G5-A5-C6 run)
    states = list(raw)
    for idx in range(n):
        sh = raw[idx]
        if sh == 0:
            continue
        # Expand backward across contiguous compatible note tokens
        j = idx - 1
        while j >= 0 and tokens[j][0] == "note" and tokens[j][1] not in blocked and ranges[j] is not None:
            rlo, rhi = ranges[j]
            if states[j] == 0 and _fits_shift(rlo, rhi, sh):
                # Only absorb notes that are at least moderately in the shifted direction
                if (sh > 0 and rhi >= (76 if clef == "G" else 60)) or (sh < 0 and rlo <= (60 if clef == "G" else 44)):
                    states[j] = sh
                    j -= 1
                    continue
            break
        # Expand forward across contiguous compatible note tokens
        j = idx + 1
        while j < n and tokens[j][0] == "note" and tokens[j][1] not in blocked and ranges[j] is not None:
            rlo, rhi = ranges[j]
            if states[j] == 0 and _fits_shift(rlo, rhi, sh):
                if (sh > 0 and rhi >= (76 if clef == "G" else 60)) or (sh < 0 and rlo <= (60 if clef == "G" else 44)):
                    states[j] = sh
                    j += 1
                    continue
            break

    # Filter out isolated single-token mild 8va/8vb flickers (< 4 ledger lines)
    out = [0] * n
    i = 0
    while i < n:
        sh = states[i]
        if sh == 0:
            i += 1
            continue
        j = i + 1
        while j < n and states[j] == sh:
            j += 1
        run_len = j - i
        if run_len >= 2 or (ranges[i] is not None and _is_extreme_single(ranges[i][0], ranges[i][1], sh)):
            for k in range(i, j):
                out[k] = sh
        i = j
    return out


def score_note_xml_id(note_ids: Sequence[str], tied_segment_tick: Optional[int] = None) -> str:
    """MusicXML `id` linking a printed notehead back to its song note(s), decoded by `scoreNoteIds.ts`.

    Verovio keeps it as the SVG element id. Same-pitch notes merged into one notehead are joined with
    `..`, and tied continuations get a `.s<tick>` suffix because ids must stay unique in the document.
    """
    base = "..".join(note_ids)
    return base if tied_segment_tick is None else f"{base}.s{tied_segment_tick}"


def emit_voice_measure(
    measure_el: ET.Element,
    events: List[Tuple[int, int, List[Tuple[int, Optional[int], bool, Optional[str]]]]],
    measure_ticks: int,
    divisions: int,
    beats_num: int,
    beat_type: int,
    staff: int,
    voice: str,
    prefer_flats: bool,
    show_fingerings: bool = True,
    stem_dir: Optional[str] = None,
    fingering_state: Optional[Dict[str, object]] = None,
    key_fifths: int = 0,
    is_minor: bool = False,
    spelling: Optional[Sequence[Tuple[str, int]]] = None,
    tokens_override: Optional[List[Tuple]] = None,
    accidental_map: Optional[Dict[Tuple[int, int, int], str]] = None,
    voice_slot: int = 0,
    bar_start_tick: int = 0,
    staff_clef: str = "G",
    allow_inline_ottava: bool = False,
    inline_blocked_ticks: Optional[set] = None,
) -> None:
    """Emit one complete voice across `[0, measure_ticks)` with beat-grouped ties, rests, beams, and accidentals."""
    eff_spelling = (
        spelling
        if spelling is not None
        else (build_key_spelling(key_fifths, is_minor=is_minor) if (key_fifths != 0 or is_minor or not prefer_flats) else _FLAT_SPELLING)
    )
    f_state = fingering_state if fingering_state is not None else {}

    # Empty bar -> single clean whole-measure rest
    if not events and not tokens_override:
        n_el = ET.SubElement(measure_el, "note")
        ET.SubElement(n_el, "rest", {"measure": "yes"})
        ET.SubElement(n_el, "duration").text = str(measure_ticks)
        ET.SubElement(n_el, "voice").text = voice
        ET.SubElement(n_el, "staff").text = str(staff)
        f_state["after_rest"] = True
        return

    tokens = (
        tokens_override
        if tokens_override is not None
        else _tokenize_voice_events(events, measure_ticks, divisions, beats_num, beat_type)
    )
    eff_acc_map = (
        accidental_map
        if accidental_map is not None
        else _resolve_staff_accidentals([tokens], eff_spelling, key_fifths)
    )

    # Compute clean beat-grouped beam tags for consecutive beamable notes (8th, 16th, 32nd, & 64th)
    beam1: Dict[int, str] = {}
    beam2: Dict[int, str] = {}
    beam3: Dict[int, str] = {}
    beam4: Dict[int, str] = {}

    def _is_beamable(tok: Tuple) -> bool:
        return tok[0] == "note" and tok[3] in ("eighth", "16th", "32nd", "64th")

    i = 0
    n_tok = len(tokens)
    while i < n_tok:
        if not _is_beamable(tokens[i]):
            i += 1
            continue
        grp = _beam_group_index(tokens[i][1], divisions, beats_num, beat_type)
        # In 4/4, if any 16th/32nd/64th appears inside a half-bar, beam at beat level instead of half-bar
        j = i + 1
        while j < n_tok and _is_beamable(tokens[j]) and _beam_group_index(tokens[j][1], divisions, beats_num, beat_type) == grp:
            j += 1
        run_has_sub16 = any(tokens[k][3] in ("16th", "32nd", "64th") for k in range(i, j))
        if run_has_sub16 and beats_num == 4 and beat_type == 4:
            # Narrow run to current single beat
            beat_grp = tokens[i][1] // divisions
            j = i + 1
            while j < n_tok and _is_beamable(tokens[j]) and (tokens[j][1] // divisions) == beat_grp:
                j += 1

        if j - i >= 2:
            beam1[i] = "begin"
            for k in range(i + 1, j - 1):
                beam1[k] = "continue"
            beam1[j - 1] = "end"

            # Secondary beam (number="2") for consecutive 16th / 32nd / 64th notes
            k = i
            while k < j:
                if tokens[k][3] not in ("16th", "32nd", "64th"):
                    k += 1
                    continue
                k2 = k + 1
                while k2 < j and tokens[k2][3] in ("16th", "32nd", "64th"):
                    k2 += 1
                if k2 - k >= 2:
                    beam2[k] = "begin"
                    for m in range(k + 1, k2 - 1):
                        beam2[m] = "continue"
                    beam2[k2 - 1] = "end"
                elif k > i:
                    beam2[k] = "backward hook"
                else:
                    beam2[k] = "forward hook"
                k = k2

            # Tertiary beam (number="3") for consecutive 32nd / 64th notes
            k = i
            while k < j:
                if tokens[k][3] not in ("32nd", "64th"):
                    k += 1
                    continue
                k2 = k + 1
                while k2 < j and tokens[k2][3] in ("32nd", "64th"):
                    k2 += 1
                if k2 - k >= 2:
                    beam3[k] = "begin"
                    for m in range(k + 1, k2 - 1):
                        beam3[m] = "continue"
                    beam3[k2 - 1] = "end"
                elif k > i:
                    beam3[k] = "backward hook"
                else:
                    beam3[k] = "forward hook"
                k = k2

            # Quaternary beam (number="4") for consecutive 64th notes
            k = i
            while k < j:
                if tokens[k][3] != "64th":
                    k += 1
                    continue
                k2 = k + 1
                while k2 < j and tokens[k2][3] == "64th":
                    k2 += 1
                if k2 - k >= 2:
                    beam4[k] = "begin"
                    for m in range(k + 1, k2 - 1):
                        beam4[m] = "continue"
                    beam4[k2 - 1] = "end"
                elif k > i:
                    beam4[k] = "backward hook"
                else:
                    beam4[k] = "forward hook"
                k = k2
        i = j

    inline_ott = (
        _compute_inline_ottava_for_tokens(tokens, staff_clef, inline_blocked_ticks)
        if allow_inline_ottava
        else [0] * len(tokens)
    )

    # Emit XML elements
    for idx, tok in enumerate(tokens):
        kind, s, e, ntype, dotted, pf_list, tie_start, tie_stop = tok
        ticks = e - s
        cur_ott = inline_ott[idx]
        prev_ott = inline_ott[idx - 1] if idx > 0 else 0
        next_ott = inline_ott[idx + 1] if idx + 1 < len(tokens) else 0
        if cur_ott != 0 and cur_ott != prev_ott:
            _emit_inline_octave_shift(measure_el, staff=staff, state=cur_ott, is_stop=False)
        if kind == "rest":
            n_el = ET.SubElement(measure_el, "note")
            ET.SubElement(n_el, "rest")
            ET.SubElement(n_el, "duration").text = str(ticks)
            ET.SubElement(n_el, "voice").text = voice
            ET.SubElement(n_el, "type").text = ntype
            if dotted:
                ET.SubElement(n_el, "dot")
            ET.SubElement(n_el, "staff").text = str(staff)
            if ticks >= 2 * divisions:
                f_state["after_rest"] = True
            if cur_ott != 0 and cur_ott != next_ott:
                _emit_inline_octave_shift(measure_el, staff=staff, state=cur_ott, is_stop=True)
            continue

        # Deduplicate pitches while keeping first finger assignment, and fix duplicate chord fingers
        dedup: Dict[int, Tuple[Optional[int], bool]] = {}
        ids_by_pitch: Dict[int, List[str]] = {}
        for p, f, fl, nid in pf_list:
            if p not in dedup:
                dedup[p] = (f, fl)
            if nid:
                ids_by_pitch.setdefault(p, []).append(nid)
        ordered_pf = _sanitize_chord_fingerings(sorted(dedup.items(), key=lambda x: x[0]), staff=staff)
        pitches_tuple = tuple(p for p, _ in ordered_pf)

        # Sparse, editorial fingering display: prevents digit collisions (e.g. `32`) on rapid
        # 16th/32nd runs and suppresses spam on repeated octave ostinatos (`5 1 5 1...`) & arpeggios.
        show_here = False
        if show_fingerings and not tie_stop:
            global_tick = bar_start_tick + s
            any_locked = any(fl for _, (_, fl) in ordered_pf)
            prev_pitches = f_state.get("prev_pitches")
            prev_prev_p = f_state.get("prev_prev_p")
            prev_finger = f_state.get("prev_finger")
            after_rest = bool(f_state.get("after_rest", True))
            since_last = int(f_state.get("since_last", 99))
            last_printed_tick = int(f_state.get("last_printed_tick", -9999))
            ticks_since_print = global_tick - last_printed_tick

            if any_locked:
                show_here = True
            elif ticks_since_print < divisions:
                # Never stack two printed fingerings within 1 quarter beat on rapid runs
                show_here = False
            elif after_rest:
                show_here = True
            elif len(ordered_pf) > 1:
                # Only show chord fingerings on new chord shapes after cooldown (prevents visual clutter)
                show_here = (pitches_tuple != prev_pitches) and (since_last >= 5) and (ticks_since_print >= 2 * divisions)
            else:
                cur_p, (cur_f, _) = ordered_pf[0]
                prev_p = prev_pitches[0] if isinstance(prev_pitches, tuple) and len(prev_pitches) == 1 else None
                is_oscillation = (prev_prev_p is not None) and (cur_p == prev_prev_p) and (prev_p is not None) and (cur_p != prev_p)
                if prev_p is None:
                    show_here = True
                elif not is_oscillation and abs(cur_p - prev_p) >= 7 and ticks_since_print >= 2 * divisions:
                    # Leap of a fifth or larger after >= 2 beats cooldown (stops octave/arpeggio spam)
                    show_here = True
                elif since_last >= 3 and ticks_since_print >= 2 * divisions and cur_f == 1 and isinstance(prev_finger, int) and prev_finger in (3, 4) and cur_p != prev_p:
                    # Thumb-under crossing
                    show_here = True
                elif since_last >= 3 and ticks_since_print >= 2 * divisions and isinstance(prev_finger, int) and prev_finger == 1 and cur_f in (3, 4) and cur_p != prev_p:
                    # Finger-over crossing
                    show_here = True

            if isinstance(prev_pitches, tuple) and len(prev_pitches) == 1:
                f_state["prev_prev_p"] = prev_pitches[0]
            else:
                f_state["prev_prev_p"] = None
            f_state["prev_pitches"] = pitches_tuple
            f_state["prev_finger"] = ordered_pf[0][1][0] if len(ordered_pf) == 1 else None
            f_state["after_rest"] = False
            f_state["since_last"] = 0 if show_here else (since_last + 1)
            if show_here:
                f_state["last_printed_tick"] = global_tick

        for p_idx, (midi_p, (finger, finger_locked)) in enumerate(ordered_pf):
            n_el = ET.SubElement(measure_el, "note")
            if ids_by_pitch.get(midi_p):
                n_el.set("id", score_note_xml_id(ids_by_pitch[midi_p], s if tie_stop else None))
            if p_idx > 0:
                ET.SubElement(n_el, "chord")
            pitch_el = ET.SubElement(n_el, "pitch")
            step, alter, octave = midi_to_step_alter_octave(midi_p, eff_spelling)
            ET.SubElement(pitch_el, "step").text = step
            if alter != 0:
                ET.SubElement(pitch_el, "alter").text = str(alter)
            ET.SubElement(pitch_el, "octave").text = str(octave)
            ET.SubElement(n_el, "duration").text = str(ticks)
            if tie_stop:
                ET.SubElement(n_el, "tie", {"type": "stop"})
            if tie_start:
                ET.SubElement(n_el, "tie", {"type": "start"})
            ET.SubElement(n_el, "voice").text = voice
            ET.SubElement(n_el, "type").text = ntype
            if dotted:
                ET.SubElement(n_el, "dot")
            acc_text = eff_acc_map.get((voice_slot, idx, midi_p))
            if acc_text:
                ET.SubElement(n_el, "accidental").text = acc_text
            if stem_dir and p_idx == 0:
                ET.SubElement(n_el, "stem").text = stem_dir
            ET.SubElement(n_el, "staff").text = str(staff)
            if p_idx == 0:
                if idx in beam1:
                    b1 = ET.SubElement(n_el, "beam", {"number": "1"})
                    b1.text = beam1[idx]
                if idx in beam2:
                    b2 = ET.SubElement(n_el, "beam", {"number": "2"})
                    b2.text = beam2[idx]
                if idx in beam3:
                    b3 = ET.SubElement(n_el, "beam", {"number": "3"})
                    b3.text = beam3[idx]
                if idx in beam4:
                    b4 = ET.SubElement(n_el, "beam", {"number": "4"})
                    b4.text = beam4[idx]

            # For chords, show outer fingers (thumb + top/bottom) unless manually locked
            is_outer = (p_idx == 0) or (p_idx == len(ordered_pf) - 1)
            emit_finger = (
                (show_here and (len(ordered_pf) <= 2 or is_outer or finger_locked))
                or (show_fingerings and finger_locked and not tie_stop)
            ) and (finger in (1, 2, 3, 4, 5))

            if tie_start or tie_stop or emit_finger:
                notations = ET.SubElement(n_el, "notations")
                if tie_stop:
                    ET.SubElement(notations, "tied", {"type": "stop"})
                if tie_start:
                    ET.SubElement(notations, "tied", {"type": "start"})
                if emit_finger:
                    tech = ET.SubElement(notations, "technical")
                    ET.SubElement(tech, "fingering").text = str(finger)
        if cur_ott != 0 and cur_ott != next_ott:
            _emit_inline_octave_shift(measure_el, staff=staff, state=cur_ott, is_stop=True)


def emit_staff_measure_voices(
    measure_el: ET.Element,
    v1_events: List[Tuple[int, int, List[Tuple[int, Optional[int], bool, Optional[str]]]]],
    v2_events: List[Tuple[int, int, List[Tuple[int, Optional[int], bool, Optional[str]]]]],
    measure_ticks: int,
    divisions: int,
    beats_num: int,
    beat_type: int,
    staff: int,
    v1_name: str,
    v2_name: str,
    prefer_flats: bool,
    key_fifths: int = 0,
    is_minor: bool = False,
    show_fingerings: bool = True,
    fingering_state: Optional[Dict[str, object]] = None,
    bar_start_tick: int = 0,
    staff_clef: str = "G",
    allow_inline_ottava: bool = False,
) -> None:
    """Emit 1 or 2 voices for one staff with shared chronological accidental resolution."""
    spelling = build_key_spelling(key_fifths, is_minor=is_minor)
    if not v2_events:
        emit_voice_measure(
            measure_el,
            v1_events,
            measure_ticks,
            divisions,
            beats_num,
            beat_type,
            staff=staff,
            voice=v1_name,
            prefer_flats=prefer_flats,
            show_fingerings=show_fingerings,
            stem_dir=None,
            fingering_state=fingering_state,
            key_fifths=key_fifths,
            is_minor=is_minor,
            spelling=spelling,
            bar_start_tick=bar_start_tick,
            staff_clef=staff_clef,
            allow_inline_ottava=allow_inline_ottava,
        )
        return

    toks_v1 = _tokenize_voice_events(v1_events, measure_ticks, divisions, beats_num, beat_type)
    toks_v2 = _tokenize_voice_events(v2_events, measure_ticks, divisions, beats_num, beat_type)
    acc_map = _resolve_staff_accidentals([toks_v1, toks_v2], spelling, key_fifths)
    v2_attack_ticks = {tok[1] for tok in toks_v2 if tok[0] == "note"}

    emit_voice_measure(
        measure_el,
        v1_events,
        measure_ticks,
        divisions,
        beats_num,
        beat_type,
        staff=staff,
        voice=v1_name,
        prefer_flats=prefer_flats,
        show_fingerings=show_fingerings,
        stem_dir="up",
        fingering_state=fingering_state,
        key_fifths=key_fifths,
        is_minor=is_minor,
        spelling=spelling,
        tokens_override=toks_v1,
        accidental_map=acc_map,
        voice_slot=0,
        bar_start_tick=bar_start_tick,
        staff_clef=staff_clef,
        allow_inline_ottava=allow_inline_ottava,
        inline_blocked_ticks=v2_attack_ticks,
    )
    backup_el = ET.SubElement(measure_el, "backup")
    ET.SubElement(backup_el, "duration").text = str(measure_ticks)
    emit_voice_measure(
        measure_el,
        v2_events,
        measure_ticks,
        divisions,
        beats_num,
        beat_type,
        staff=staff,
        voice=v2_name,
        prefer_flats=prefer_flats,
        show_fingerings=False,
        stem_dir="down",
        key_fifths=key_fifths,
        is_minor=is_minor,
        spelling=spelling,
        tokens_override=toks_v2,
        accidental_map=acc_map,
        voice_slot=1,
        bar_start_tick=bar_start_tick,
    )
