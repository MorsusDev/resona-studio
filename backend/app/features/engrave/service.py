"""Smart MIDI -> Grand-Staff MusicXML 3.1 Engraving Pipeline.

Features:
- Krumhansl-Schmuckler 24-key detection (Major & Minor) + exact MusicXML fifths & enharmonic spelling
- Tempo (BPM) estimation from inter-onset intervals (with user override)
- Dynamic-Programming Left/Right Hand Separation (penalizes hand crossings, >10th stretches, & jumps)
- Fast (<40 ms) pure-Python MusicXML 3.1 Grand-Staff generator with exact measure-to-time map
- Beat-level chord symbol analysis (<harmony> tags)
"""

from __future__ import annotations

import bisect
import math
import re
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple
import xml.etree.ElementTree as ET

from app.features.engrave.hand_model import predict_left_hand_probs
from app.features.engrave.notation import (
    build_key_spelling,
    clean_hand_events,
    detect_meter_and_downbeat,
    detect_meter_and_tempo,
    detect_weighted_chord_label,
    emit_staff_measure_voices,
    emit_voice_measure,
    key_signature_alters,
    midi_to_step_alter_octave,
    split_polyphonic_voices,
    track_midi_beats_dp,
)

# Bumped whenever MusicXML engraving output improves (triggers auto-upgrade of cached scores)
ENGRAVER_VERSION = 7

# Song note ids that can be written as MusicXML `id` attributes (`.` is reserved, see `score_note_xml_id`)
_XML_SAFE_ID = re.compile(r"[A-Za-z_][A-Za-z0-9_-]*")


# Krumhansl-Schmuckler tonal hierarchy profiles
_MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
_MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

_MAJOR_KEYS = [
    ("C Major", 0, False),
    ("Db Major", -5, True),
    ("D Major", 2, False),
    ("Eb Major", -3, True),
    ("E Major", 4, False),
    ("F Major", -1, True),
    ("F# Major", 6, False),
    ("G Major", 1, False),
    ("Ab Major", -4, True),
    ("A Major", 3, False),
    ("Bb Major", -2, True),
    ("B Major", 5, False),
]

_MINOR_KEYS = [
    ("C Minor", -3, True),
    ("C# Minor", 4, False),
    ("D Minor", -1, True),
    ("Eb Minor", -6, True),
    ("E Minor", 1, False),
    ("F Minor", -4, True),
    ("F# Minor", 3, False),
    ("G Minor", -2, True),
    ("G# Minor", 5, False),
    ("A Minor", 0, False),
    ("Bb Minor", -5, True),
    ("B Minor", 2, False),
]

_SHARP_SPELLING = [
    ("C", 0), ("C", 1), ("D", 0), ("D", 1), ("E", 0), ("F", 0),
    ("F", 1), ("G", 0), ("G", 1), ("A", 0), ("A", 1), ("B", 0),
]
_FLAT_SPELLING = [
    ("C", 0), ("D", -1), ("D", 0), ("E", -1), ("E", 0), ("F", 0),
    ("G", -1), ("G", 0), ("A", -1), ("A", 0), ("B", -1), ("B", 0),
]

_CHORD_TEMPLATES = [
    ("major", {0, 4, 7}, ""),
    ("minor", {0, 3, 7}, "m"),
    ("dominant", {0, 4, 7, 10}, "7"),
    ("major-seventh", {0, 4, 7, 11}, "maj7"),
    ("minor-seventh", {0, 3, 7, 10}, "m7"),
    ("diminished", {0, 3, 6}, "dim"),
    ("augmented", {0, 4, 8}, "aug"),
    ("suspended-fourth", {0, 5, 7}, "sus4"),
]

_PC_NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
_PC_NAMES_FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]


def _corr(a: Sequence[float], b: Sequence[float]) -> float:
    ma = sum(a) / len(a)
    mb = sum(b) / len(b)
    num = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    da = math.sqrt(sum((x - ma) ** 2 for x in a) + 1e-12)
    db = math.sqrt(sum((y - mb) ** 2 for y in b) + 1e-12)
    return num / (da * db)


def is_minor_key_name(key_name: str) -> bool:
    """Return True when `key_name` represents a minor key (e.g. 'A Minor')."""
    return "minor" in key_name.strip().lower()


def _key_scores_for_notes(subset: Sequence[Dict]) -> Tuple[List[float], List[float]]:
    """Compute `(major_scores[12], minor_scores[12])` via Krumhansl-Schmuckler + gentle bass/opening tonic cue."""
    hist = [0.0] * 12
    bass_hist = [0.0] * 12
    open_hist = [0.0] * 12
    t0 = min(float(n["onset"]) for n in subset)
    t_end = max(float(n["offset"]) for n in subset)
    open_cut = t0 + min(4.0, max(1.5, 0.12 * (t_end - t0)))

    for n in subset:
        p = int(n["pitch"])
        pc = p % 12
        dur = max(0.05, float(n["offset"]) - float(n["onset"]))
        vel_w = 0.5 + 0.5 * (float(n.get("velocity", 80)) / 127.0)
        w = dur * vel_w
        hist[pc] += w
        if p < 55:
            bass_hist[pc] += w
        if float(n["onset"]) <= open_cut:
            open_hist[pc] += w

    bass_tot = sum(bass_hist)
    open_tot = sum(open_hist)

    maj_scores: List[float] = []
    min_scores: List[float] = []
    for tonic in range(12):
        rot = hist[tonic:] + hist[:tonic]
        sc_maj = _corr(rot, _MAJOR_PROFILE)
        sc_min = _corr(rot, _MINOR_PROFILE)
        # Gentle bass-root & opening-triad reinforcement (resolves close relative/dominant ambiguities)
        if bass_tot > 1e-6:
            b_ratio = bass_hist[tonic] / bass_tot
            sc_maj += 0.08 * b_ratio
            sc_min += 0.08 * b_ratio
        if open_tot > 1e-6:
            maj_triad_open = (open_hist[tonic] + open_hist[(tonic + 4) % 12] + open_hist[(tonic + 7) % 12]) / open_tot
            min_triad_open = (open_hist[tonic] + open_hist[(tonic + 3) % 12] + open_hist[(tonic + 7) % 12]) / open_tot
            sc_maj += 0.05 * maj_triad_open
            sc_min += 0.05 * min_triad_open
        maj_scores.append(sc_maj)
        min_scores.append(sc_min)
    return maj_scores, min_scores


def detect_key_signature(notes: Sequence[Dict]) -> Tuple[str, int, bool]:
    """Return `(key_name, fifths, prefer_flats)` via opening-aware Krumhansl-Schmuckler.

    On multi-minute pieces that modulate to a contrasting Trio/coda (such as Rachmaninoff's
    *Liebesleid*, which opens in A Minor and ends in A Major), weights the opening section
    strongly so Measure 1 always receives the piece's true opening key signature.
    """
    if not notes:
        return "C Major", 0, False

    full_maj, full_min = _key_scores_for_notes(notes)
    t0 = min(float(n["onset"]) for n in notes)
    t_end = max(float(n["offset"]) for n in notes)
    dur_total = t_end - t0

    if dur_total > 45.0 and len(notes) > 180:
        win_sec = min(60.0, max(25.0, 0.30 * dur_total))
        opening_notes = [n for n in notes if float(n["onset"]) <= t0 + win_sec]
        if len(opening_notes) >= 80:
            open_maj, open_min = _key_scores_for_notes(opening_notes)
            best_open = max(max(open_maj), max(open_min))
            # If the opening has a clear tonal center, anchor Measure 1's key signature to it;
            # fall back toward the full piece if the intro is highly chromatic/atonal.
            w_open = 0.72 if best_open >= 0.62 else 0.35
            w_full = 1.0 - w_open
            maj_scores = [w_open * o + w_full * f for o, f in zip(open_maj, full_maj)]
            min_scores = [w_open * o + w_full * f for o, f in zip(open_min, full_min)]
        else:
            maj_scores, min_scores = full_maj, full_min
    else:
        maj_scores, min_scores = full_maj, full_min

    best_score = -1e9
    best_key = ("C Major", 0, False)
    for tonic in range(12):
        if maj_scores[tonic] > best_score:
            best_score = maj_scores[tonic]
            best_key = _MAJOR_KEYS[tonic]
        if min_scores[tonic] > best_score:
            best_score = min_scores[tonic]
            best_key = _MINOR_KEYS[tonic]
    return best_key


def parse_key_name(key_name: str) -> Tuple[str, int, bool]:
    """Lookup user-overridden key signature string."""
    norm = key_name.strip().lower()
    for name, fifths, flats in _MAJOR_KEYS + _MINOR_KEYS:
        if name.lower() == norm:
            return name, fifths, flats
    return "C Major", 0, False


def transpose_key_name(key_name: str, semitones: int) -> str:
    """Shift a key signature name (e.g. `'C Major'` + 2 -> `'D Major'`, `'A Minor'` + 2 -> `'B Minor'`)."""
    st = int(semitones or 0) % 12
    if st == 0:
        return key_name
    norm = key_name.strip().lower()
    for table in (_MAJOR_KEYS, _MINOR_KEYS):
        for idx, (name, _fifths, _flats) in enumerate(table):
            if name.lower() == norm:
                return table[(idx + st) % 12][0]
    return key_name


def estimate_bpm(notes: Sequence[Dict]) -> float:
    """Estimate musical BPM in `[60, 168]` from onset IOI clusters."""
    if len(notes) < 8:
        return 110.0
    onsets = sorted(float(n["onset"]) for n in notes)
    # Collapse chords (notes within 35ms) into unique rhythmic attack times
    attacks: List[float] = [onsets[0]]
    for t in onsets[1:]:
        if t - attacks[-1] > 0.035:
            attacks.append(t)
    if len(attacks) < 6:
        return 110.0

    # Vote across BPM candidates 60..168 using IOIs of 1..4 neighbor hops
    scores = [0.0] * 109  # index i -> bpm = 60 + i
    n_att = min(len(attacks), 600)
    for i in range(n_att):
        t0 = attacks[i]
        for j in range(i + 1, min(n_att, i + 5)):
            dt = attacks[j] - t0
            if dt < 0.12 or dt > 2.2:
                continue
            for mult in (1.0, 2.0, 0.5, 4.0):
                cand_bpm = 60.0 / (dt * mult)
                if 60.0 <= cand_bpm <= 168.0:
                    idx = int(round(cand_bpm)) - 60
                    # Slight Gaussian smoothing & preference for natural 76..136 range
                    prior = 1.15 if 76 <= (60 + idx) <= 136 else 1.0
                    w = (1.0 if mult in (1.0, 2.0) else 0.55) * prior
                    for d_i in (-1, 0, 1):
                        k = idx + d_i
                        if 0 <= k < len(scores):
                            scores[k] += w * (1.0 if d_i == 0 else 0.4)

    best_idx = max(range(len(scores)), key=lambda k: scores[k])
    return float(60 + best_idx)


def _normalize_measure_split_points(
    measure_split_points: Optional[Sequence[Dict[str, Any]]],
) -> List[Tuple[int, int, int]]:
    out: List[Tuple[int, int, int]] = []
    if not measure_split_points:
        return out
    for item in measure_split_points:
        try:
            sb = max(1, int(item.get("start_bar", 1)))
            eb = max(sb, int(item.get("end_bar", sb)))
            sp_val = max(21, min(108, int(item.get("split_point", 60))))
            out.append((sb, eb, sp_val))
        except Exception:
            continue
    return out


def _compute_staff_ottava(
    ranges: Sequence[Optional[Tuple[int, int]]],
    clefs: Sequence[str],
) -> List[int]:
    """Compute per-measure octave-shift state per staff (`+2`=15ma, `+1`=8va, `0`=loco, `-1`=8vb, `-2`=15mb).

    Uses Gould-aligned ledger-line thresholds with 1-bar hysteresis so isolated borderline bars
    never flicker, while extreme passages (>=3 ledger lines) shift cleanly onto the staff.
    """
    n = len(ranges)
    out = [0] * n
    cur = 0

    for i in range(n):
        rng = ranges[i]
        if rng is None:
            cur = 0
            out[i] = 0
            continue
        lo, hi = rng
        clef = clefs[i] if i < len(clefs) else "G"

        # Peek at next non-empty bar with the same clef for anti-flicker confirmation
        nxt_rng: Optional[Tuple[int, int]] = None
        for j in range(i + 1, min(n, i + 3)):
            if ranges[j] is not None:
                if (clefs[j] if j < len(clefs) else "G") == clef:
                    nxt_rng = ranges[j]
                break

        if clef == "G":
            if hi >= 96 and lo >= 79:
                cur = 2
            elif cur == 2 and hi >= 93 and lo >= 76:
                cur = 2
            elif lo >= 67 and (
                hi >= 88
                or (hi >= 84 and (cur >= 1 or (nxt_rng is not None and nxt_rng[1] >= 84 and nxt_rng[0] >= 67)))
            ):
                cur = 1
            elif cur == 1 and hi >= 82 and lo >= 64:
                cur = 1
            elif lo <= 43 and hi <= 60:
                cur = -2
            elif cur == -2 and lo <= 46 and hi <= 62:
                cur = -2
            elif hi <= 69 and (
                lo <= 53
                or (lo <= 56 and (cur <= -1 or (nxt_rng is not None and nxt_rng[0] <= 56 and nxt_rng[1] <= 69)))
            ):
                cur = -1
            elif cur == -1 and lo <= 56 and hi <= 71:
                cur = -1
            else:
                cur = 0
        else:
            if hi >= 76 and lo >= 60:
                cur = 2
            elif cur == 2 and hi >= 73 and lo >= 57:
                cur = 2
            elif lo >= 50 and (
                hi >= 67
                or (hi >= 64 and (cur >= 1 or (nxt_rng is not None and nxt_rng[1] >= 64 and nxt_rng[0] >= 50)))
            ):
                cur = 1
            elif cur == 1 and hi >= 62 and lo >= 48:
                cur = 1
            elif lo <= 28 and hi <= 48:
                cur = -2
            elif cur == -2 and lo <= 31 and hi <= 50:
                cur = -2
            elif hi <= 55 and (
                lo <= 35
                or (lo <= 38 and (cur <= -1 or (nxt_rng is not None and nxt_rng[0] <= 38 and nxt_rng[1] <= 55)))
            ):
                cur = -1
            elif cur == -1 and lo <= 40 and hi <= 57:
                cur = -1
            else:
                cur = 0

        out[i] = cur
    return out


def _emit_octave_shift(
    measure_el: ET.Element,
    *,
    staff: int,
    state: int,
    is_stop: bool,
) -> None:
    """Emit a MusicXML 3.1 `<octave-shift>` start or stop direction for `staff`."""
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


def split_hands_dp(
    notes: List[Dict],
    split_point: int = 60,
    preserve_manual: bool = True,
    use_neural: bool = True,
    measure_split_points: Optional[Sequence[Dict[str, Any]]] = None,
    downbeats: Optional[Sequence[float]] = None,
) -> List[Dict]:
    """Assign ergonomic `'L'` / `'R'` hands using PM2S Neural Hand Model + Global Viterbi DP.

    Combines learned musical intuition from `pm2s-hand.onnx` (`P(Left Hand | note)` on raw
    unquantized performance MIDI) with hard physical pianist constraints (<= 5 fingers per hand,
    playable hand spans, sustained bass overlap, trill continuity, user `hand_locked` pins,
    and optional per-measure manual `measure_split_points` overrides).
    Falls back seamlessly to pure Viterbi DP if the ONNX model is unavailable.
    """
    if not notes:
        return []

    p_left_list = predict_left_hand_probs(notes) if use_neural else None
    has_neural = p_left_list is not None and len(p_left_list) == len(notes)

    # If user shifts the Hand Split Anchor slider away from C4 (60), apply a smooth logit bias
    anchor_logit_shift = (float(split_point) - 60.0) * 0.25

    norm_bar_splits = _normalize_measure_split_points(measure_split_points)
    bar_starts = list(downbeats[:-1]) if (downbeats and len(downbeats) >= 2) else []

    def _override_split_for_time(t_sec: float) -> Optional[int]:
        if not norm_bar_splits or not bar_starts:
            return None
        m_num = max(1, min(len(bar_starts), bisect.bisect_right(bar_starts, t_sec + 1e-4)))
        chosen: Optional[int] = None
        for sb, eb, sp_val in norm_bar_splits:
            if sb <= m_num <= eb:
                chosen = sp_val
        return chosen

    indexed = sorted(enumerate(notes), key=lambda x: (float(x[1]["onset"]), int(x[1]["pitch"])))

    # Group notes starting within 35ms into simultaneous slices and ALWAYS sort each slice by pitch ascending
    slices: List[List[Tuple[int, Dict]]] = []
    for item in indexed:
        if not slices or (float(item[1]["onset"]) - float(slices[-1][0][1]["onset"])) > 0.035:
            slices.append([item])
        else:
            slices[-1].append(item)
    for sl in slices:
        sl.sort(key=lambda x: int(x[1]["pitch"]))

    n_slices = len(slices)
    sp = float(split_point)

    # Precompute candidate states per slice: cut k in [0..m] means sl[:k] -> LH, sl[k:] -> RH
    states_per_slice: List[List[Tuple[int, List[int], List[int], float]]] = []
    slice_times: List[float] = []
    slice_override_splits: List[Optional[int]] = []

    for sl in slices:
        t_sl = float(sl[0][1]["onset"])
        slice_times.append(t_sl)
        ov_sp = _override_split_for_time(t_sl)
        slice_override_splits.append(ov_sp)
        pitches = [int(n["pitch"]) for _, n in sl]
        m = len(sl)

        # Neural per-note left-hand probabilities for this slice
        sl_p_left: List[float] = []
        if has_neural and p_left_list is not None:
            for orig_idx, _ in sl:
                p_raw = p_left_list[orig_idx]
                if abs(anchor_logit_shift) > 1e-3:
                    logit = math.log(p_raw / (1.0 - p_raw)) + anchor_logit_shift
                    p_adj = 1.0 / (1.0 + math.exp(-max(-12.0, min(12.0, logit))))
                else:
                    p_adj = p_raw
                sl_p_left.append(max(1e-4, min(1.0 - 1e-4, p_adj)))

        cands: List[Tuple[int, List[int], List[int], float]] = []

        for k in range(m + 1):
            lh_p = pitches[:k]
            rh_p = pitches[k:]
            cost = 0.0

            # Respect user-locked hands strictly
            if preserve_manual:
                for pos, (_, nd) in enumerate(sl):
                    if nd.get("hand_locked") and nd.get("hand") in ("L", "R"):
                        assigned = "L" if pos < k else "R"
                        if assigned != nd["hand"]:
                            cost += 1e6

            # When a user explicitly sets a per-measure split point, enforce it deterministically
            # (still honoring individually `hand_locked` notes above)
            if ov_sp is not None:
                for pos, (_, nd) in enumerate(sl):
                    if preserve_manual and nd.get("hand_locked") and nd.get("hand") in ("L", "R"):
                        continue
                    want = "L" if pitches[pos] < ov_sp else "R"
                    assigned = "L" if pos < k else "R"
                    if assigned != want:
                        cost += 1e5
                cands.append((k, lh_p, rh_p, cost))
                continue

            # Neural musical prior: -log P(assigned hand | performance context)
            if has_neural:
                for pos in range(m):
                    pl = sl_p_left[pos]
                    if pos < k:
                        cost += -math.log(pl) * 5.2
                    else:
                        cost += -math.log(1.0 - pl) * 5.2

            # Physical finger count limit (5 fingers per hand)
            if len(lh_p) > 5:
                cost += (len(lh_p) - 5) * 400.0
            if len(rh_p) > 5:
                cost += (len(rh_p) - 5) * 400.0

            # Dial down heuristic pitch-cutoff penalties when neural model provides musical context
            pitch_prior_scale = 0.22 if has_neural else 1.0

            if lh_p:
                span_l = lh_p[-1] - lh_p[0]
                if span_l > 12:
                    cost += (span_l - 12) * 5.0
                if span_l > 14:
                    cost += (span_l - 14) * 28.0
                if span_l > 16:
                    cost += (span_l - 16) * 80.0
                for p in lh_p:
                    if p > sp + 2:
                        cost += (p - (sp + 2)) * 2.6 * pitch_prior_scale
                    if p > sp + 9:
                        cost += (p - (sp + 9)) * 10.0 * pitch_prior_scale
                    if p > sp + 15:
                        cost += (p - (sp + 15)) * 25.0 * pitch_prior_scale
                cost += abs((sum(lh_p) / len(lh_p)) - (sp - 11.0)) * 0.18 * pitch_prior_scale

            if rh_p:
                span_r = rh_p[-1] - rh_p[0]
                if span_r > 12:
                    cost += (span_r - 12) * 5.0
                if span_r > 14:
                    cost += (span_r - 14) * 28.0
                if span_r > 16:
                    cost += (span_r - 16) * 80.0
                for p in rh_p:
                    if p < sp - 3:
                        cost += ((sp - 3) - p) * 2.8 * pitch_prior_scale
                    if p < sp - 10:
                        cost += ((sp - 10) - p) * 12.0 * pitch_prior_scale
                    if p < sp - 15:
                        cost += ((sp - 15) - p) * 30.0 * pitch_prior_scale
                cost += abs((sum(rh_p) / len(rh_p)) - (sp + 10.0)) * 0.18 * pitch_prior_scale

            # Natural two-hand split reward when simultaneous chord spans > octave
            if lh_p and rh_p and (pitches[-1] - pitches[0]) >= 12:
                cost -= 2.5 if has_neural else 3.5

            cands.append((k, lh_p, rh_p, cost))
        states_per_slice.append(cands)

    # Viterbi forward pass tracking last known (lh_anchor, rh_anchor) per best path into each state
    # dp_cost[i][s] = min cumulative cost ending in state s at slice i
    dp_cost: List[List[float]] = []
    dp_back: List[List[int]] = []
    dp_anchors: List[List[Tuple[float, float, float, float]]] = []  # (lh_c, rh_c, lh_end_t, rh_end_t)

    init_costs: List[float] = []
    init_anchors: List[Tuple[float, float, float, float]] = []
    for k, lh_p, rh_p, u_cost in states_per_slice[0]:
        init_costs.append(u_cost)
        lh_c = (sum(lh_p) / len(lh_p)) if lh_p else (sp - 12.0)
        rh_c = (sum(rh_p) / len(rh_p)) if rh_p else (sp + 9.0)
        lh_end = max((float(slices[0][p_i][1]["offset"]) for p_i in range(k)), default=-1.0)
        rh_end = max((float(slices[0][p_i][1]["offset"]) for p_i in range(k, len(slices[0]))), default=-1.0)
        init_anchors.append((lh_c, rh_c, lh_end, rh_end))

    dp_cost.append(init_costs)
    dp_back.append([-1] * len(init_costs))
    dp_anchors.append(init_anchors)

    for i in range(1, n_slices):
        dt = max(0.04, slice_times[i] - slice_times[i - 1])
        # Fast passages (trills/scales, dt < 0.25s) strongly reward staying in the same hand position
        speed_w = min(2.4, 0.45 / max(0.12, dt))
        prev_cands = states_per_slice[i - 1]
        prev_costs = dp_cost[i - 1]
        prev_anc = dp_anchors[i - 1]

        cur_costs: List[float] = []
        cur_back: List[int] = []
        cur_anc: List[Tuple[float, float, float, float]] = []

        for k, lh_p, rh_p, u_cost in states_per_slice[i]:
            best_total = 1e18
            best_prev = 0
            best_a = (sp - 12.0, sp + 9.0, -1.0, -1.0)

            cur_lh_mean = (sum(lh_p) / len(lh_p)) if lh_p else None
            cur_rh_mean = (sum(rh_p) / len(rh_p)) if rh_p else None
            cur_lh_end = max((float(slices[i][p_i][1]["offset"]) for p_i in range(k)), default=-1.0)
            cur_rh_end = max((float(slices[i][p_i][1]["offset"]) for p_i in range(k, len(slices[i]))), default=-1.0)

            for ps, (_, prev_lh, prev_rh, _) in enumerate(prev_cands):
                p_lh_c, p_rh_c, p_lh_end, p_rh_end = prev_anc[ps]
                trans = 0.0

                if cur_lh_mean is not None:
                    jump_l = abs(cur_lh_mean - p_lh_c)
                    trans += jump_l * 0.42 * speed_w
                    # If LH is still holding a note from previous slice, penalize impossible stretch
                    if prev_lh and p_lh_end > slice_times[i] + 0.03:
                        held_span = max(lh_p[-1], prev_lh[-1]) - min(lh_p[0], prev_lh[0])
                        if held_span > 14:
                            trans += (held_span - 14) * 12.0
                    # Penalize LH suddenly crossing above recent RH in fast passages
                    if dt < 0.35 and lh_p[-1] > p_rh_c + 2:
                        trans += (lh_p[-1] - (p_rh_c + 2)) * 1.8

                if cur_rh_mean is not None:
                    jump_r = abs(cur_rh_mean - p_rh_c)
                    trans += jump_r * 0.42 * speed_w
                    if prev_rh and p_rh_end > slice_times[i] + 0.03:
                        held_span = max(rh_p[-1], prev_rh[-1]) - min(rh_p[0], prev_rh[0])
                        if held_span > 14:
                            trans += (held_span - 14) * 12.0
                    if dt < 0.35 and rh_p[0] < p_lh_c - 2:
                        trans += ((p_lh_c - 2) - rh_p[0]) * 1.8

                # Continuity bonus for fast single-note trills/melodies staying in the same hand
                if dt < 0.22 and len(slices[i]) == 1 and len(slices[i - 1]) == 1:
                    if (lh_p and prev_lh and abs(lh_p[0] - prev_lh[0]) <= 4) or (
                        rh_p and prev_rh and abs(rh_p[0] - prev_rh[0]) <= 4
                    ):
                        trans -= 2.2

                tot = prev_costs[ps] + trans + u_cost
                if tot < best_total:
                    best_total = tot
                    best_prev = ps
                    # Update smoothed hand anchors along winning transition
                    decay = min(0.85, dt * 0.35)
                    new_lh_c = (
                        (0.45 * p_lh_c + 0.55 * cur_lh_mean)
                        if cur_lh_mean is not None
                        else (p_lh_c * (1.0 - decay) + (sp - 12.0) * decay)
                    )
                    new_rh_c = (
                        (0.45 * p_rh_c + 0.55 * cur_rh_mean)
                        if cur_rh_mean is not None
                        else (p_rh_c * (1.0 - decay) + (sp + 9.0) * decay)
                    )
                    best_a = (
                        max(24.0, min(sp + 6.0, new_lh_c)),
                        max(sp - 6.0, min(98.0, new_rh_c)),
                        max(cur_lh_end, p_lh_end if cur_lh_mean is None else cur_lh_end),
                        max(cur_rh_end, p_rh_end if cur_rh_mean is None else cur_rh_end),
                    )

            cur_costs.append(best_total)
            cur_back.append(best_prev)
            cur_anc.append(best_a)

        dp_cost.append(cur_costs)
        dp_back.append(cur_back)
        dp_anchors.append(cur_anc)

    # Backtrack optimal hand assignment sequence
    chosen_states = [0] * n_slices
    last_costs = dp_cost[-1]
    chosen_states[-1] = min(range(len(last_costs)), key=lambda s: last_costs[s])
    for i in range(n_slices - 1, 0, -1):
        chosen_states[i - 1] = dp_back[i][chosen_states[i]]

    out = [dict(n) for n in notes]
    for i, sl in enumerate(slices):
        chosen_s = chosen_states[i]
        best_k = states_per_slice[i][chosen_s][0]
        # Compute runner-up margin at this slice for DP confidence when neural probs aren't present
        slice_costs = dp_cost[i]
        best_c = slice_costs[chosen_s]
        second_c = min((c for idx_s, c in enumerate(slice_costs) if idx_s != chosen_s), default=best_c + 12.0)
        dp_margin = max(0.0, second_c - best_c)
        dp_conf = min(0.99, max(0.50, 0.50 + 0.49 * (1.0 - math.exp(-dp_margin / 6.0))))

        for pos, (orig_idx, n_dict) in enumerate(sl):
            if preserve_manual and n_dict.get("hand_locked") and n_dict.get("hand") in ("L", "R"):
                out[orig_idx]["hand"] = n_dict["hand"]
                out[orig_idx]["hand_confidence"] = 1.0
            elif slice_override_splits[i] is not None:
                assigned = "L" if int(n_dict["pitch"]) < int(slice_override_splits[i]) else "R"
                out[orig_idx]["hand"] = assigned
                out[orig_idx]["hand_confidence"] = 1.0
            else:
                assigned = "L" if pos < best_k else "R"
                out[orig_idx]["hand"] = assigned
                if has_neural and p_left_list is not None:
                    p_left = float(p_left_list[orig_idx])
                    p_assigned = p_left if assigned == "L" else (1.0 - p_left)
                    # Blend neural assignment probability with DP margin so genuine ambiguities surface cleanly
                    conf = round(max(0.05, min(0.99, p_assigned * 0.78 + dp_conf * 0.22)), 3)
                else:
                    # Pure DP fallback: combine pitch distance from split point with Viterbi state margin
                    dist_sp = abs(int(n_dict["pitch"]) - split_point)
                    dist_conf = min(0.98, 0.52 + 0.04 * dist_sp)
                    conf = round(max(0.50, min(0.99, 0.55 * dp_conf + 0.45 * dist_conf)), 3)
                out[orig_idx]["hand_confidence"] = conf

    return out


def _detect_chord_label(pitches: Sequence[int], prefer_flats: bool) -> Optional[Tuple[str, str, str]]:
    """Return `(root_step, root_alter_str, musicxml_kind)` if >=3 pitch classes form a clear chord."""
    pcs = sorted(set(p % 12 for p in pitches))
    if len(pcs) < 3:
        return None
    pc_set = set(pcs)
    best: Optional[Tuple[int, int, str]] = None  # (score, root, kind)
    for root in pcs:
        rel = {(p - root) % 12 for p in pc_set}
        for kind, tmpl, _ in _CHORD_TEMPLATES:
            if tmpl.issubset(rel):
                # Prefer exact or tight matches
                extra = len(rel - tmpl)
                score = len(tmpl) * 10 - extra * 3
                if best is None or score > best[0]:
                    best = (score, root, kind)
    if best is None:
        return None
    _, root_pc, kind = best
    spelling = _FLAT_SPELLING if prefer_flats else _SHARP_SPELLING
    step, alter = spelling[root_pc]
    return step, str(alter), kind


def _duration_to_type_and_dots(dur_ticks: int, divisions: int) -> List[Tuple[int, str, bool]]:
    """Decompose an integer tick duration into clean standard MusicXML note/rest values."""
    # Supported values from whole note down to 16th note (with dotted variants)
    table = [
        (divisions * 4, "whole", False),
        (divisions * 3, "half", True),
        (divisions * 2, "half", False),
        (int(divisions * 1.5), "quarter", True),
        (divisions, "quarter", False),
        (int(divisions * 0.75), "eighth", True),
        (divisions // 2, "eighth", False),
        (divisions // 4, "16th", False),
    ]
    # Filter zero entries if divisions < 4
    table = [(t, nm, dot) for t, nm, dot in table if t > 0]
    parts: List[Tuple[int, str, bool]] = []
    rem = max(1, int(dur_ticks))
    for ticks, nm, dot in table:
        while rem >= ticks:
            parts.append((ticks, nm, dot))
            rem -= ticks
    if rem > 0:
        parts.append((rem, "16th", False))
    return parts


def _add_rests(measure_el: ET.Element, dur_ticks: int, divisions: int, staff: int, voice: str) -> None:
    if dur_ticks <= 0:
        return
    for ticks, ntype, dotted in _duration_to_type_and_dots(dur_ticks, divisions):
        n_el = ET.SubElement(measure_el, "note")
        ET.SubElement(n_el, "rest")
        ET.SubElement(n_el, "duration").text = str(ticks)
        ET.SubElement(n_el, "voice").text = voice
        ET.SubElement(n_el, "type").text = ntype
        if dotted:
            ET.SubElement(n_el, "dot")
        ET.SubElement(n_el, "staff").text = str(staff)


_BLACK_PCS = {1, 3, 6, 8, 10}


def assign_piano_fingerings_dp(
    notes: List[Dict],
    hand_size: str = "M",
    preserve_manual: bool = True,
) -> List[Dict]:
    """Assign ergonomic piano fingerings (1=thumb .. 5=pinky) per hand via Viterbi DP.

    Models comfortable finger spans scaled by hand size (S / M / L), black-key thumb penalties,
    and smooth scale/arpeggio transitions while respecting manually pinned `finger_locked`.
    """
    if not notes:
        return notes

    scale = {"S": 0.86, "M": 1.0, "L": 1.15}.get(hand_size.upper(), 1.0)
    # Ideal semitone intervals between ordered fingers (f1 < f2) for RH ascending / LH descending
    # Index (f1, f2): (min_comfort, ideal, max_comfort)
    span_table: Dict[Tuple[int, int], Tuple[float, float, float]] = {
        (1, 2): (1.0, 2.0 * scale, 5.0 * scale),
        (1, 3): (2.0, 4.0 * scale, 7.0 * scale),
        (1, 4): (3.0, 5.5 * scale, 9.0 * scale),
        (1, 5): (4.0, 7.5 * scale, 12.0 * scale),
        (2, 3): (1.0, 2.0 * scale, 4.0 * scale),
        (2, 4): (2.0, 3.5 * scale, 6.0 * scale),
        (2, 5): (3.0, 5.5 * scale, 9.0 * scale),
        (3, 4): (1.0, 1.8 * scale, 3.5 * scale),
        (3, 5): (2.0, 3.5 * scale, 6.5 * scale),
        (4, 5): (1.0, 1.8 * scale, 3.5 * scale),
    }

    def _step_cost(p1: int, f1: int, p2: int, f2: int, hand: str) -> float:
        # Signed distance in anatomical finger-order direction (RH: higher pitch = higher finger; LH: lower pitch = higher finger)
        dp = (p2 - p1) if hand == "R" else (p1 - p2)
        cost = 0.0
        if p2 % 12 in _BLACK_PCS and f2 == 1:
            cost += 2.2
        if p2 % 12 in _BLACK_PCS and f2 == 5:
            cost += 0.6
        if f1 == f2:
            return cost + (0.15 if dp == 0 else min(12.0, 2.5 + abs(dp) * 0.7))
        if f1 < f2:
            lo, ideal, hi = span_table[(f1, f2)]
            if dp < 0:
                # Crossing over (e.g., 3 over 1)
                if f1 == 1 and f2 in (2, 3, 4) and -4 <= dp <= -1:
                    cost += 1.4 + abs(dp + 2) * 0.35
                else:
                    cost += 7.5 + abs(dp) * 1.2
            elif dp < lo:
                cost += (lo - dp) * 1.8
            elif dp > hi:
                cost += (dp - hi) * 2.4
            else:
                cost += abs(dp - ideal) * 0.35
        else:
            lo, ideal, hi = span_table[(f2, f1)]
            # Moving toward thumb (dp should be negative)
            rev = -dp
            if rev < 0:
                # Thumb passing under (f2 == 1)
                if f2 == 1 and f1 in (2, 3, 4) and 1 <= dp <= 4:
                    cost += 1.3 + abs(dp - 2) * 0.35
                else:
                    cost += 7.5 + abs(dp) * 1.2
            elif rev < lo:
                cost += (lo - rev) * 1.8
            elif rev > hi:
                cost += (rev - hi) * 2.4
            else:
                cost += abs(rev - ideal) * 0.35
        return cost

    out = [dict(n) for n in notes]
    for hand in ("R", "L"):
        idxs = [i for i, n in enumerate(out) if (n.get("hand") or "R") == hand]
        idxs.sort(key=lambda i: (float(out[i]["onset"]), int(out[i]["pitch"])))
        if not idxs:
            continue

        # Group simultaneous chord notes within 35ms
        slices: List[List[int]] = []
        for idx in idxs:
            if not slices or (float(out[idx]["onset"]) - float(out[slices[-1][0]]["onset"])) > 0.035:
                slices.append([idx])
            else:
                slices[-1].append(idx)

        # Assign chords deterministically by anatomical order and anchor melody/single notes with Viterbi,
        # carrying chord context across single notes so waltz bass anchors get pinky (5) instead of 3.
        prev_pitch: Optional[int] = None
        prev_dp = [0.0] * 5  # finger 1..5
        backptr: List[List[int]] = []
        single_chain: List[int] = []
        prev_chord_ctx: Optional[Tuple[int, int, float]] = None  # (min_p, max_p, onset)

        def _flush_chain() -> None:
            nonlocal single_chain, backptr, prev_dp, prev_pitch
            if not single_chain:
                return
            best_f = min(range(5), key=lambda f: prev_dp[f])
            chosen = [0] * len(single_chain)
            chosen[-1] = best_f + 1
            for t in range(len(single_chain) - 1, 0, -1):
                best_f = backptr[t][best_f]
                chosen[t - 1] = best_f + 1
            for note_idx, f_val in zip(single_chain, chosen):
                if not (preserve_manual and out[note_idx].get("finger_locked") and out[note_idx].get("finger")):
                    out[note_idx]["finger"] = f_val
            single_chain = []
            backptr = []
            prev_dp = [0.0] * 5
            prev_pitch = None

        n_sl = len(slices)
        for sl_idx, sl in enumerate(slices):
            if len(sl) == 1:
                idx = sl[0]
                p = int(out[idx]["pitch"])
                t_on = float(out[idx]["onset"])
                locked = out[idx].get("finger") if (preserve_manual and out[idx].get("finger_locked")) else None
                if not single_chain:
                    # Look at adjacent chord context (before & after) to pick natural anatomical starting finger
                    pref_finger: Optional[int] = None
                    next_ctx: Optional[Tuple[int, int, float]] = None
                    if sl_idx + 1 < n_sl:
                        nxt = slices[sl_idx + 1]
                        nxt_t = float(out[nxt[0]]["onset"])
                        if nxt_t - t_on <= 1.8:
                            nxt_ps = [int(out[i]["pitch"]) for i in nxt]
                            next_ctx = (min(nxt_ps), max(nxt_ps), nxt_t)

                    if hand == "L":
                        # Low bass anchor jumping below chord/next note -> pinky (5); high above -> thumb (1)
                        below_next = next_ctx is not None and (next_ctx[0] - p) >= 4
                        below_prev = prev_chord_ctx is not None and (t_on - prev_chord_ctx[2] <= 1.8) and (prev_chord_ctx[0] - p) >= 4
                        above_next = next_ctx is not None and (p - next_ctx[1]) >= 4
                        if below_next or below_prev or p < 50:
                            pref_finger = 5
                        elif above_next:
                            pref_finger = 1
                    else:
                        # RH single note leaping above chord -> pinky (5); below chord -> thumb (1)
                        above_next = next_ctx is not None and (p - next_ctx[1]) >= 4
                        above_prev = prev_chord_ctx is not None and (t_on - prev_chord_ctx[2] <= 1.8) and (p - prev_chord_ctx[1]) >= 4
                        below_next = next_ctx is not None and (next_ctx[0] - p) >= 4
                        if above_next or above_prev:
                            pref_finger = 4 if (p % 12 in _BLACK_PCS) else 5
                        elif below_next:
                            pref_finger = 2 if (p % 12 in _BLACK_PCS) else 1

                    cur = [0.0] * 5
                    for f in range(5):
                        fnum = f + 1
                        if locked and locked != fnum:
                            cur[f] = 1e6
                        else:
                            blk_pen = 2.0 if (p % 12 in _BLACK_PCS and fnum == 1) else 0.0
                            if pref_finger is not None:
                                cur[f] = blk_pen + abs(fnum - pref_finger) * 0.45
                            elif prev_chord_ctx is not None and (t_on - prev_chord_ctx[2] <= 1.5):
                                # Transition smoothly from the previous chord's nearest outer finger
                                anchor_p = prev_chord_ctx[1] if hand == "R" else prev_chord_ctx[0]
                                anchor_f = 5
                                cur[f] = min(
                                    _step_cost(anchor_p, anchor_f, p, fnum, hand),
                                    _step_cost(prev_chord_ctx[0] if hand == "R" else prev_chord_ctx[1], 1, p, fnum, hand),
                                )
                            else:
                                cur[f] = blk_pen + abs(fnum - (5 if (hand == "L" and p < 54) else 3)) * 0.15
                    prev_dp = cur
                    backptr = [[0] * 5]
                else:
                    assert prev_pitch is not None
                    cur = [1e18] * 5
                    bp = [0] * 5
                    for f2 in range(5):
                        f2num = f2 + 1
                        if locked and locked != f2num:
                            cur[f2] = 1e6
                            continue
                        for f1 in range(5):
                            cand = prev_dp[f1] + _step_cost(prev_pitch, f1 + 1, p, f2num, hand)
                            if cand < cur[f2]:
                                cur[f2] = cand
                                bp[f2] = f1
                    prev_dp = cur
                    backptr.append(bp)
                single_chain.append(idx)
                prev_pitch = p
            else:
                _flush_chain()
                # Order chord low->high (RH) or high->low (LH) and spread across fingers 1..5
                ordered = sorted(sl, key=lambda i: int(out[i]["pitch"]), reverse=(hand == "L"))
                k = len(ordered)
                presets = {
                    2: [1, 5] if abs(int(out[ordered[-1]]["pitch"]) - int(out[ordered[0]]["pitch"])) >= 6 else [1, 3],
                    3: [1, 3, 5],
                    4: [1, 2, 4, 5],
                }
                fingers = presets.get(k, [min(5, 1 + round(4 * j / max(1, k - 1))) for j in range(k)])
                for note_idx, f_val in zip(ordered, fingers):
                    if not (preserve_manual and out[note_idx].get("finger_locked") and out[note_idx].get("finger")):
                        out[note_idx]["finger"] = int(f_val)
                ch_ps = [int(out[i]["pitch"]) for i in ordered]
                prev_chord_ctx = (min(ch_ps), max(ch_ps), float(out[ordered[0]]["onset"]))
        _flush_chain()

    return out


def _align_cluster_onsets_for_quantization(
    notes: Sequence[Dict],
    downbeats: Sequence[float],
    cluster_window_sec: float = 0.028,
    barline_snap_sec: float = 0.026,
    *,
    is_human_timing: bool = False,
    sec_per_tick: float = 0.125,
) -> List[float]:
    """Return per-note aligned onset times for MusicXML tick bucketing without mutating playback notes.

    1. Collapses simultaneous chord strikes (within `cluster_window_sec`) to their median onset so
       human micro-asynchrony never rips a single chord across two beats or across a barline.
    2. On human performances (`is_human_timing=True`), also unifies rolled chords and expressive
       LH/RH hand stagger whose pitches are distinct and harmonically overlapping within a short
       roll window (strictly excluding melodic runs & repeated notes).
    3. Snaps an early downbeat anticipation cleanly onto beat 1 of that bar instead of chopping it
       into an orphan 16th note at the tail of the previous measure.
    """
    n = len(notes)
    if n == 0:
        return []
    order = sorted(range(n), key=lambda i: (float(notes[i]["onset"]), int(notes[i]["pitch"])))
    aligned = [float(x["onset"]) for x in notes]

    clusters: List[List[int]] = [[order[0]]]
    for idx in order[1:]:
        if float(notes[idx]["onset"]) - float(notes[clusters[-1][0]]["onset"]) <= cluster_window_sec:
            clusters[-1].append(idx)
        else:
            clusters.append([idx])

    # On human rubato recordings, merge rolled chords / slight LH-RH expressive stagger when notes
    # are distinct pitches ringing together harmonically (never merges scales, trills, or repeated notes)
    if is_human_timing and len(clusters) >= 2:
        max_step = min(0.056, 0.56 * sec_per_tick)
        max_span = min(0.105, 0.95 * sec_per_tick)
        merged: List[List[int]] = [clusters[0]]
        for nxt in clusters[1:]:
            prev = merged[-1]
            prev_first = min(float(notes[i]["onset"]) for i in prev)
            prev_last = max(float(notes[i]["onset"]) for i in prev)
            nxt_first = min(float(notes[i]["onset"]) for i in nxt)
            nxt_last = max(float(notes[i]["onset"]) for i in nxt)
            gap = nxt_first - prev_last
            span = nxt_last - prev_first
            if gap <= max_step and span <= max_span:
                p_prev = {int(notes[i]["pitch"]) for i in prev}
                p_nxt = {int(notes[i]["pitch"]) for i in nxt}
                if p_prev.isdisjoint(p_nxt):
                    # Require genuine harmonic overlap (prev still ringing when nxt strikes)
                    prev_max_end = max(float(notes[i]["offset"]) for i in prev)
                    prev_med_end = sorted(float(notes[i]["offset"]) for i in prev)[len(prev) // 2]
                    hands_prev = {notes[i].get("hand") for i in prev}
                    hands_nxt = {notes[i].get("hand") for i in nxt}
                    cross_hand = hands_prev.isdisjoint(hands_nxt)
                    same_hand_roll = (
                        not cross_hand
                        and (len(p_prev) + len(p_nxt) <= 5)
                        and prev_med_end >= nxt_first + 0.045
                    )
                    if (cross_hand and prev_max_end >= nxt_first + 0.025) or same_hand_roll:
                        prev.extend(nxt)
                        continue
            merged.append(nxt)
        clusters = merged

    eff_bar_snap = max(barline_snap_sec, min(0.055, 0.55 * sec_per_tick)) if is_human_timing else barline_snap_sec

    for cl in clusters:
        onsets = sorted(float(notes[i]["onset"]) for i in cl)
        # Anchor rolled chords slightly toward their initiating bass/beat strike (lower-median)
        rep_t = onsets[len(onsets) // 3] if (is_human_timing and len(onsets) >= 3) else onsets[len(onsets) // 2]
        offsets = sorted(float(notes[i]["offset"]) for i in cl)
        rep_end = offsets[min(len(offsets) - 1, int(len(offsets) * 0.75))]

        if downbeats:
            pos = bisect.bisect_left(downbeats, rep_t)
            if pos < len(downbeats):
                next_db = float(downbeats[pos])
                if 0.0 < (next_db - rep_t) <= eff_bar_snap and (rep_end - next_db) >= 0.07:
                    rep_t = next_db

        for i in cl:
            aligned[i] = rep_t
    return aligned


def _add_chord_group(
    measure_el: ET.Element,
    pitches_and_fingers: List[Tuple[int, Optional[int]]],
    dur_ticks: int,
    divisions: int,
    staff: int,
    voice: str,
    prefer_flats: bool,
    show_fingerings: bool = True,
    key_fifths: int = 0,
    is_minor: bool = False,
    acc_state: Optional[Dict[Tuple[str, int], int]] = None,
) -> None:
    spelling = build_key_spelling(key_fifths, is_minor=is_minor) if (key_fifths != 0 or is_minor or not prefer_flats) else _FLAT_SPELLING
    key_alters = key_signature_alters(key_fifths)
    state = acc_state if acc_state is not None else {}
    alt_names = {-2: "flat-flat", -1: "flat", 0: "natural", 1: "sharp", 2: "double-sharp"}
    parts = _duration_to_type_and_dots(dur_ticks, divisions)
    # Deduplicate pitches while keeping first finger assignment
    dedup: Dict[int, Optional[int]] = {}
    for p, f in pitches_and_fingers:
        if p not in dedup:
            dedup[p] = f
    ordered_pf = sorted(dedup.items(), key=lambda x: x[0])
    for part_idx, (ticks, ntype, dotted) in enumerate(parts):
        tie_start = part_idx < len(parts) - 1
        tie_stop = part_idx > 0
        for p_idx, (midi_p, finger) in enumerate(ordered_pf):
            n_el = ET.SubElement(measure_el, "note")
            if p_idx > 0:
                ET.SubElement(n_el, "chord")
            pitch_el = ET.SubElement(n_el, "pitch")
            step, alter, octave = midi_to_step_alter_octave(midi_p, spelling)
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
            if not tie_stop:
                expected = state.get((step, octave), key_alters[step])
                if alter != expected:
                    acc_name = alt_names.get(alter)
                    if acc_name:
                        ET.SubElement(n_el, "accidental").text = acc_name
                    state[(step, octave)] = alter
            ET.SubElement(n_el, "staff").text = str(staff)
            emit_finger = show_fingerings and part_idx == 0 and finger in (1, 2, 3, 4, 5)
            if tie_start or tie_stop or emit_finger:
                notations = ET.SubElement(n_el, "notations")
                if tie_stop:
                    ET.SubElement(notations, "tied", {"type": "stop"})
                if tie_start:
                    ET.SubElement(notations, "tied", {"type": "start"})
                if emit_finger:
                    tech = ET.SubElement(notations, "technical")
                    ET.SubElement(tech, "fingering").text = str(finger)


def _emit_staff_measure(
    measure_el: ET.Element,
    events: List[Tuple[int, int, List[Tuple[int, Optional[int]]]]],
    measure_ticks: int,
    divisions: int,
    staff: int,
    voice: str,
    prefer_flats: bool,
    show_fingerings: bool = True,
) -> None:
    """Emit non-overlapping chord/rest sequence filling exactly `measure_ticks`."""
    cursor = 0
    for start_t, end_t, pf_list in sorted(events, key=lambda x: x[0]):
        s = max(cursor, min(start_t, measure_ticks - 1))
        if s > cursor:
            _add_rests(measure_el, s - cursor, divisions, staff, voice)
            cursor = s
        e = max(cursor + 1, min(end_t, measure_ticks))
        if e <= cursor:
            continue
        _add_chord_group(measure_el, pf_list, e - cursor, divisions, staff, voice, prefer_flats, show_fingerings)
        cursor = e
        if cursor >= measure_ticks:
            break
    if cursor < measure_ticks:
        _add_rests(measure_el, measure_ticks - cursor, divisions, staff, voice)


@dataclass
class EngravedScore:
    musicxml: str
    bpm: float
    key_signature: str
    time_signature: str
    measures: List[Dict[str, float]]
    notes: List[Dict]
    beat_grid: Optional[Dict[str, Any]] = None


def _time_to_global_tick_rubato(t_sec: float, beat_times: Sequence[float], ticks_per_beat: float) -> float:
    """Piecewise-linear warp from wall-clock seconds into continuous MusicXML ticks."""
    if t_sec <= beat_times[0]:
        return 0.0
    if t_sec >= beat_times[-1]:
        return (len(beat_times) - 1) * ticks_per_beat
    idx = bisect.bisect_right(beat_times, t_sec) - 1
    idx = max(0, min(len(beat_times) - 2, idx))
    t0 = beat_times[idx]
    t1 = beat_times[idx + 1]
    frac = (t_sec - t0) / max(1e-4, t1 - t0)
    return (idx + max(0.0, min(1.0, frac))) * ticks_per_beat


def _velocity_to_dynamic(avg_vel: float) -> str:
    if avg_vel < 36:
        return "pp"
    if avg_vel < 54:
        return "p"
    if avg_vel < 70:
        return "mp"
    if avg_vel < 86:
        return "mf"
    if avg_vel < 104:
        return "f"
    return "ff"


def _double_rubato_beat_grid(
    beat_grid: Dict[str, Any],
    beats_num: int,
    beat_type: int,
) -> Dict[str, Any]:
    """Subdivide a half-time rubato beat grid cleanly to double-time (each old bar -> 2 bars)."""
    old_beats = [float(x) for x in beat_grid["beats"]]
    bar_beats = max(1, int(beat_grid.get("bar_beats") or beats_num))
    quarters_per_bar = beats_num * (4.0 / beat_type)

    new_beats: List[float] = []
    for i in range(len(old_beats) - 1):
        b0, b1 = old_beats[i], old_beats[i + 1]
        new_beats.append(round(b0, 4))
        new_beats.append(round(0.5 * (b0 + b1), 4))
    new_beats.append(round(old_beats[-1], 4))

    n_new_measures = (len(new_beats) - 1) // bar_beats
    new_beats = new_beats[: n_new_measures * bar_beats + 1]
    new_measures: List[Dict[str, Any]] = []
    bpms: List[float] = []
    for m_i in range(n_new_measures):
        m_start = new_beats[m_i * bar_beats]
        m_end = new_beats[(m_i + 1) * bar_beats]
        m_dur = max(0.25, m_end - m_start)
        m_bpm = max(30.0, min(240.0, (quarters_per_bar * 60.0) / m_dur))
        bpms.append(m_bpm)
        new_measures.append(
            {
                "number": m_i + 1,
                "start_sec": round(m_start, 4),
                "end_sec": round(m_end, 4),
                "bpm": round(m_bpm, 2),
            }
        )

    med_bpm = round(sorted(bpms)[len(bpms) // 2], 1) if bpms else round(float(beat_grid.get("median_bpm", 120.0)) * 2.0, 1)
    out = dict(beat_grid)
    out["beats"] = new_beats
    out["measures"] = new_measures
    out["downbeats"] = [round(m["start_sec"], 4) for m in new_measures] + [round(new_measures[-1]["end_sec"], 4)]
    out["median_bpm"] = med_bpm
    return out


def engrave_piano_score(
    notes: List[Dict],
    title: str = "Untitled Piece",
    bpm: Optional[float] = None,
    key_signature: Optional[str] = None,
    time_signature: str = "4/4",
    quantize_grid: int = 4,  # 2=8th, 4=16th, 8=32nd, 16=64th
    split_point: int = 60,
    show_chords: bool = True,
    show_fingerings: bool = True,
    show_dynamics: bool = True,
    hand_size: str = "M",
    pedals: Optional[Sequence[Dict]] = None,
    preserve_manual_hands: bool = True,
    beat_grid: Optional[Dict[str, Any]] = None,
    skip_hand_split: bool = False,
    min_measures: int = 1,
    transpose: int = 0,
    auto_ottava: bool = True,
    staff1_clef: str = "G",
    staff2_clef: str = "auto",
    measure_clefs: Optional[Sequence[Dict[str, Any]]] = None,
    measure_split_points: Optional[Sequence[Dict[str, Any]]] = None,
) -> EngravedScore:
    """Convert raw piano note list into clean Grand-Staff MusicXML 3.1 + measure timing map.

    When `beat_grid` is supplied (from `CPJKU/beat_this` or `PM2S Beat ONNX`), note onsets and
    offsets are warped into continuous rubato beat space and each measure emits an exact
    `<sound tempo="..."/>` so barlines and playback sync stay locked to human rubato phrasing.
    """
    eff_transpose = max(-12, min(12, int(transpose or 0)))

    # Keep deactivated notes safely preserved in returned metadata while excluding them from
    # score engraving, key/chord analysis, clef/ottava ranges, and MusicXML output.
    full_notes: List[Dict] = [dict(n) for n in notes]
    active_orig_indices: List[int] = [i for i, n in enumerate(full_notes) if not n.get("deactivated")]
    active_notes: List[Dict] = []
    for i in active_orig_indices:
        nd = dict(full_notes[i])
        if eff_transpose != 0:
            nd["pitch"] = max(21, min(108, int(nd["pitch"]) + eff_transpose))
        active_notes.append(nd)

    use_rubato = bool(
        beat_grid
        and isinstance(beat_grid.get("beats"), list)
        and len(beat_grid["beats"]) >= 4
        and isinstance(beat_grid.get("measures"), list)
        and len(beat_grid["measures"]) >= 1
    )

    bpm_locked = bool(bpm and bpm > 20)
    if use_rubato and beat_grid is not None:
        eff_bpm = float(bpm) if bpm_locked else float(beat_grid.get("median_bpm") or estimate_bpm(active_notes))
        eff_ts = str(beat_grid.get("time_signature") or time_signature or "4/4")
        first_downbeat_sec = 0.0
    else:
        raw_bpm = float(bpm) if bpm_locked else estimate_bpm(active_notes)
        eff_ts, det_num, det_den, first_downbeat_sec, eff_bpm = detect_meter_and_tempo(
            active_notes, raw_bpm, requested_time_sig=time_signature, bpm_locked=bpm_locked
        )
        # Automatically track human rubato barlines via fast pure-NumPy DP when no external beat_grid
        # was supplied (skips quantized/synthetic MIDI automatically to keep exact constant grids).
        if not bpm_locked and len(active_notes) >= 24:
            auto_grid = track_midi_beats_dp(active_notes, eff_bpm, det_num, det_den, only_if_rubato=True)
            if auto_grid is not None and auto_grid.get("measures"):
                beat_grid = auto_grid
                use_rubato = True
                eff_bpm = float(auto_grid.get("median_bpm") or eff_bpm)
                eff_ts = str(auto_grid.get("time_signature") or eff_ts)
                first_downbeat_sec = 0.0

    if key_signature and key_signature.lower() != "auto":
        key_name, fifths, prefer_flats = parse_key_name(key_signature)
    else:
        key_name, fifths, prefer_flats = detect_key_signature(active_notes)
    is_minor = is_minor_key_name(key_name)

    try:
        beats_num, beat_type = [int(x) for x in eff_ts.split("/")]
    except Exception:
        beats_num, beat_type = 4, 4

    # Collect unique rhythmic attack timestamps for half-time & 32nd-note detection
    att_times: List[float] = []
    for n in sorted(active_notes, key=lambda x: float(x["onset"])):
        t_on = float(n["onset"])
        if not att_times or t_on - att_times[-1] > 0.035:
            att_times.append(t_on)

    # Half-time doubling guard: when an unlocked tempo <= 96 BPM has >= 48% of consecutive
    # attacks strictly faster than 0.72 of a 16th note (e.g. Unravel @ 69->138 BPM or Moonlight
    # 3rd @ 85->170 BPM), double the tempo cleanly so 16th notes stay 16ths instead of collapsing
    # into 2-note dyads or 32nd-note tie soup. True slow pieces (River Flows in You, Bach, Chopin)
    # have <15% sub-16th attacks and remain untouched.
    if not bpm_locked and eff_bpm <= 96.0 and len(att_times) >= 25:
        s16_cur = (60.0 / eff_bpm) / 4.0
        iois_ht = [
            att_times[i] - att_times[i - 1]
            for i in range(1, len(att_times))
            if 0.04 <= (att_times[i] - att_times[i - 1]) <= 1.5
        ]
        if len(iois_ht) >= 24:
            sub16_frac = sum(1 for dt in iois_ht if dt < 0.72 * s16_cur) / float(len(iois_ht))
            if sub16_frac >= 0.48:
                eff_bpm = round(min(200.0, eff_bpm * 2.0), 1)
                if use_rubato and beat_grid is not None:
                    beat_grid = _double_rubato_beat_grid(beat_grid, beats_num, beat_type)
                    eff_bpm = float(beat_grid.get("median_bpm") or eff_bpm)

    sec_per_quarter = 60.0 / eff_bpm

    # Auto-upgrade to 32nd-note grid (divisions=8) when slow tempo (<= 78 BPM) contains
    # rapid ornament/arpeggio runs (< 0.34 quarter) that would collapse on a 16th grid
    rapid_32nd_count = 0
    if len(att_times) >= 6:
        rapid_thresh = min(0.165, 0.34 * sec_per_quarter)
        rapid_32nd_count = sum(
            1 for i in range(1, len(att_times)) if (att_times[i] - att_times[i - 1]) < rapid_thresh
        )

    if quantize_grid >= 16:
        divisions = 16  # 64th notes per quarter
    elif quantize_grid >= 8 or (quantize_grid >= 4 and eff_bpm <= 78.0 and rapid_32nd_count >= 6):
        divisions = 8  # 32nd notes per quarter
    elif quantize_grid >= 4:
        divisions = 4  # 16th notes per quarter
    else:
        divisions = 2  # 8th notes per quarter

    measure_ticks = int(round(beats_num * divisions * (4.0 / beat_type)))
    quarters_per_bar = measure_ticks / float(divisions)
    sec_per_tick = sec_per_quarter / float(divisions)
    measure_dur_sec = measure_ticks * sec_per_tick

    # Detect human expressive timing vs strictly quantized digital MIDI so rubato cleanup never
    # alters exact quantized scores (Bach, Joplin, DAW exports, starter repertoire).
    is_human_timing = use_rubato
    if not is_human_timing and len(att_times) >= 8:
        sub_step = sec_per_quarter / 4.0
        t_ref = att_times[0]
        resids = sorted(
            min((t - t_ref) % sub_step, sub_step - ((t - t_ref) % sub_step))
            for t in att_times[:200]
        )
        if resids and resids[len(resids) // 2] >= 0.015:
            is_human_timing = True

    max_end = max((float(n["offset"]) for n in active_notes), default=4.0)
    first_note_onset = min((float(n["onset"]) for n in active_notes), default=0.0) if active_notes else 0.0

    # Pickup / lead-in alignment when constant-tempo audio starts with silence or anacrusis
    pickup_ticks = 0
    pickup_sec = 0.0
    if not use_rubato and first_downbeat_sec > 0.16 and len(active_notes) >= 8:
        pickup_quarters = max(1, min(int(round(quarters_per_bar)), int(round(first_downbeat_sec / sec_per_quarter))))
        pickup_ticks = pickup_quarters * divisions
        pickup_sec = first_downbeat_sec

    if use_rubato and beat_grid is not None:
        bg_beats = [float(x) for x in beat_grid["beats"]]
        bg_measures = [dict(m) for m in beat_grid["measures"]]
        bar_beats = max(1, int(beat_grid.get("bar_beats") or beats_num))
        # Trim pure dead-air leading silent measure(s) when no notes exist before their end_sec
        if active_notes and len(bg_measures) >= 2:
            trimmed = 0
            while (
                len(bg_measures) > 1
                and float(bg_measures[0]["end_sec"]) <= first_note_onset + 0.04
                and len(bg_beats) > bar_beats + 1
            ):
                bg_measures.pop(0)
                bg_beats = bg_beats[bar_beats:]
                trimmed += 1
            if trimmed > 0:
                for new_i, bm in enumerate(bg_measures):
                    bm["number"] = new_i + 1
                beat_grid = dict(beat_grid)
                beat_grid["beats"] = bg_beats
                beat_grid["measures"] = bg_measures
                beat_grid["downbeats"] = [round(float(m["start_sec"]), 4) for m in bg_measures] + [
                    round(float(bg_measures[-1]["end_sec"]), 4)
                ]
        ticks_per_beat = measure_ticks / float(bar_beats)
        n_measures = len(bg_measures)
        downbeats = [float(m["start_sec"]) for m in bg_measures] + [float(bg_measures[-1]["end_sec"])]
        measure_tick_lengths = [measure_ticks] * n_measures
    elif pickup_ticks > 0:
        bg_beats = []
        bg_measures = []
        ticks_per_beat = float(divisions)
        rem_sec = max(measure_dur_sec, max_end - pickup_sec)
        n_full = max(max(1, int(min_measures) - 1), int(math.ceil(rem_sec / measure_dur_sec)))
        n_measures = 1 + n_full
        downbeats = [0.0] + [pickup_sec + i * measure_dur_sec for i in range(n_full + 1)]
        measure_tick_lengths = [pickup_ticks] + [measure_ticks] * n_full
    else:
        bg_beats = []
        bg_measures = []
        ticks_per_beat = float(divisions)
        n_measures = max(max(1, int(min_measures)), int(math.ceil(max_end / measure_dur_sec)))
        downbeats = [i * measure_dur_sec for i in range(n_measures + 1)]
        measure_tick_lengths = [measure_ticks] * n_measures

    # Hand splitting (runs after barlines are finalized so per-measure split overrides match bars 1:1)
    has_bar_splits = bool(_normalize_measure_split_points(measure_split_points))
    if skip_hand_split and not has_bar_splits and active_notes and all(n.get("hand") in ("L", "R") for n in active_notes):
        assigned_notes = [dict(n) for n in active_notes]
    else:
        assigned_notes = split_hands_dp(
            active_notes,
            split_point=split_point,
            preserve_manual=preserve_manual_hands,
            measure_split_points=measure_split_points,
            downbeats=downbeats,
        )
    assigned_notes = assign_piano_fingerings_dp(assigned_notes, hand_size=hand_size, preserve_manual=preserve_manual_hands)

    # Bucket quantized notes into per-measure, per-hand attack maps (tracking fractional ticks for clean rubato snap)
    buckets: List[Dict[str, Dict[int, List[Tuple[int, int, Optional[int], bool, Optional[str]]]]]] = [
        {"R": {}, "L": {}} for _ in range(n_measures)
    ]
    frac_sums: List[Dict[str, Dict[int, List[float]]]] = [
        {"R": {}, "L": {}} for _ in range(n_measures)
    ]
    measure_note_dicts: List[List[Dict]] = [[] for _ in range(n_measures)]
    measure_vels: List[List[float]] = [[] for _ in range(n_measures)]

    # Align simultaneous chord strikes, rolled chords (human only), & early barline anticipations
    # (never alters actual playback onset/offset timestamps in `assigned_notes`)
    quant_onsets = _align_cluster_onsets_for_quantization(
        assigned_notes,
        downbeats,
        is_human_timing=is_human_timing,
        sec_per_tick=sec_per_tick,
    )

    seen_note_ids: set[str] = set()
    for note_idx, n in enumerate(assigned_notes):
        hand = "L" if n.get("hand") == "L" else "R"
        onset_s = quant_onsets[note_idx]
        offset_s = max(onset_s + 0.03, float(n["offset"]))
        if use_rubato:
            s_tick_f = _time_to_global_tick_rubato(onset_s, bg_beats, ticks_per_beat)
            e_tick_f = _time_to_global_tick_rubato(offset_s, bg_beats, ticks_per_beat)
            s_tick_global = max(0, int(round(s_tick_f)))
            dur_ticks = max(1, int(round(e_tick_f - s_tick_f)))
            m_idx = s_tick_global // measure_ticks
            local_s = s_tick_global % measure_ticks
            local_s_f = s_tick_f - (m_idx * measure_ticks)
        elif pickup_ticks > 0:
            if onset_s < pickup_sec - (0.35 * sec_per_tick):
                m_idx = 0
                p_tick_sec = pickup_sec / float(pickup_ticks)
                local_s_f = onset_s / max(1e-4, p_tick_sec)
                local_s = max(0, min(pickup_ticks - 1, int(round(local_s_f))))
                dur_ticks = max(1, int(round((offset_s - onset_s) / max(1e-4, p_tick_sec))))
            else:
                rel_on = max(0.0, onset_s - pickup_sec)
                s_tick_f = rel_on / sec_per_tick
                s_tick_rel = max(0, int(round(s_tick_f)))
                dur_ticks = max(1, int(round((offset_s - onset_s) / sec_per_tick)))
                m_idx = 1 + (s_tick_rel // measure_ticks)
                local_s = s_tick_rel % measure_ticks
                local_s_f = s_tick_f - ((m_idx - 1) * measure_ticks)
        else:
            s_tick_f = onset_s / sec_per_tick
            s_tick_global = max(0, int(round(s_tick_f)))
            dur_ticks = max(1, int(round((offset_s - onset_s) / sec_per_tick)))
            m_idx = s_tick_global // measure_ticks
            local_s = s_tick_global % measure_ticks
            local_s_f = s_tick_f - (m_idx * measure_ticks)

        if m_idx >= n_measures:
            continue
        cur_m_ticks = measure_tick_lengths[m_idx]
        local_dur = min(dur_ticks, cur_m_ticks - local_s)
        finger = int(n["finger"]) if n.get("finger") in (1, 2, 3, 4, 5) else None
        finger_locked = bool(n.get("finger_locked"))
        note_id = str(n.get("id") or "")
        if note_id in seen_note_ids or not _XML_SAFE_ID.fullmatch(note_id):
            note_id = ""
        seen_note_ids.add(note_id)
        buckets[m_idx][hand].setdefault(local_s, []).append(
            (int(n["pitch"]), local_dur, finger, finger_locked, note_id or None)
        )
        frac_sums[m_idx][hand].setdefault(local_s, []).append(local_s_f)
        measure_note_dicts[m_idx].append(n)
        measure_vels[m_idx].append(float(n.get("velocity", 80)))

    # Summarize per-measure sustain pedal (CC64) state + re-pedal dips for clean Ped. / * engraving,
    # plus `measure_pedal_touched` (any pedal depression >= 0.50 during the bar) so 2-voice splitting
    # never leaks on bars where the pedal lifted mid-bar.
    measure_pedal_active: List[bool] = [False] * n_measures
    measure_pedal_touched: List[bool] = [False] * n_measures
    measure_pedal_rechange: List[bool] = [False] * n_measures
    if pedals:
        ped_sums = [0.0] * n_measures
        ped_mins = [1.0] * n_measures
        ped_maxs = [0.0] * n_measures
        ped_cnts = [0] * n_measures
        for ps in pedals:
            t_p = float(ps.get("time", 0.0))
            if use_rubato or pickup_ticks > 0:
                m_i = bisect.bisect_right(downbeats, t_p) - 1
            else:
                m_i = int(t_p // measure_dur_sec)
            if 0 <= m_i < n_measures:
                val = float(ps.get("cc64", 0.0))
                ped_sums[m_i] += val
                if val < ped_mins[m_i]:
                    ped_mins[m_i] = val
                if val > ped_maxs[m_i]:
                    ped_maxs[m_i] = val
                ped_cnts[m_i] += 1
        for m_i in range(n_measures):
            if ped_cnts[m_i] > 0:
                if ped_maxs[m_i] >= 0.50:
                    measure_pedal_touched[m_i] = True
                if show_dynamics and (ped_sums[m_i] / ped_cnts[m_i]) >= 0.45:
                    measure_pedal_active[m_i] = True
                    if ped_mins[m_i] < 0.25:
                        measure_pedal_rechange[m_i] = True

    # Precompute Staff 1 (RH) and Staff 2 (LH) clefs: permanent default + automatic Staff 2
    # hysteresis (when `staff2_clef == "auto"`) + user per-measure temporary clef overrides.
    s1_default = "F" if str(staff1_clef or "G").strip().upper() == "F" else "G"
    s2_mode = str(staff2_clef or "auto").strip().lower()
    rh_clefs: List[str] = [s1_default] * n_measures

    rh_ranges: List[Optional[Tuple[int, int]]] = []
    lh_ranges: List[Optional[Tuple[int, int]]] = []
    for m_i in range(n_measures):
        rh_ps = [p for items in buckets[m_i]["R"].values() for p, *_ in items]
        lh_ps = [p for items in buckets[m_i]["L"].values() for p, *_ in items]
        rh_ranges.append((min(rh_ps), max(rh_ps)) if rh_ps else None)
        lh_ranges.append((min(lh_ps), max(lh_ps)) if lh_ps else None)

    if s2_mode in ("f", "g"):
        lh_clefs: List[str] = ["G" if s2_mode == "g" else "F"] * n_measures
    else:
        lh_clefs = ["F"] * n_measures
        cur_lh_clef = "F"
        for m_i in range(n_measures):
            rng = lh_ranges[m_i]
            if rng is not None:
                lo_p, hi_p = rng
                if cur_lh_clef == "F":
                    wants_treble = (lo_p >= 60 and hi_p >= 71) or lo_p >= 67
                    if wants_treble:
                        extreme_high = hi_p >= 72
                        next_stays_high = False
                        for nxt_i in range(m_i + 1, min(n_measures, m_i + 3)):
                            nr = lh_ranges[nxt_i]
                            if nr is not None:
                                next_stays_high = nr[0] >= 57
                                break
                        if extreme_high or next_stays_high:
                            cur_lh_clef = "G"
                elif cur_lh_clef == "G" and lo_p < 55:
                    cur_lh_clef = "F"
            lh_clefs[m_i] = cur_lh_clef

    # Overlay user temporary per-measure clef changes (reverts cleanly to permanent clef afterward)
    if measure_clefs:
        for mc in measure_clefs:
            try:
                sb = max(1, int(mc.get("start_bar", 1)))
                eb = min(n_measures, max(sb, int(mc.get("end_bar", sb))))
                st_num = 1 if int(mc.get("staff", 2)) == 1 else 2
                c_sign = "G" if str(mc.get("clef", "G")).strip().upper() == "G" else "F"
                target_arr = rh_clefs if st_num == 1 else lh_clefs
                for m_i in range(sb - 1, eb):
                    target_arr[m_i] = c_sign
            except Exception:
                continue

    # Automatic 8va / 8vb / 15ma / 15mb octave shifts for extreme registers (aware of effective clefs)
    rh_ottava = _compute_staff_ottava(rh_ranges, rh_clefs) if auto_ottava else [0] * n_measures
    lh_ottava = _compute_staff_ottava(lh_ranges, lh_clefs) if auto_ottava else [0] * n_measures

    # Build clean MusicXML 3.1 Document
    root = ET.Element("score-partwise", {"version": "3.1"})
    work = ET.SubElement(root, "work")
    ET.SubElement(work, "work-title").text = title
    ident = ET.SubElement(root, "identification")
    enc = ET.SubElement(ident, "encoding")
    ET.SubElement(enc, "software").text = "Resona Studio"

    part_list = ET.SubElement(root, "part-list")
    sp = ET.SubElement(part_list, "score-part", {"id": "P1"})
    ET.SubElement(sp, "part-name").text = "Piano"

    part = ET.SubElement(root, "part", {"id": "P1"})
    measures_meta: List[Dict[str, float]] = []
    last_dyn: Optional[str] = None
    last_chord_key: Optional[Tuple[str, str, str]] = None
    pedal_down = False
    rh_finger_state: Dict[str, Any] = {"after_rest": True}
    lh_finger_state: Dict[str, Any] = {"after_rest": True}
    cum_tick = 0

    for m_idx in range(n_measures):
        m_num = m_idx + 1
        cur_m_ticks = measure_tick_lengths[m_idx]
        bar_start_tick = cum_tick
        cum_tick += cur_m_ticks
        m_attrs: Dict[str, str] = {"number": str(m_num)}
        if pickup_ticks > 0 and m_idx == 0 and pickup_ticks < measure_ticks:
            m_attrs["implicit"] = "yes"
        m_el = ET.SubElement(part, "measure", m_attrs)

        if use_rubato:
            m_start = float(bg_measures[m_idx]["start_sec"])
            m_end = float(bg_measures[m_idx]["end_sec"])
            m_dur = max(0.25, m_end - m_start)
            m_bpm = round((quarters_per_bar * 60.0) / m_dur, 3)
        elif pickup_ticks > 0:
            m_start = float(downbeats[m_idx])
            m_end = float(downbeats[m_idx + 1])
            m_dur = max(0.15, m_end - m_start)
            cur_quarters = cur_m_ticks / float(divisions)
            m_bpm = round((cur_quarters * 60.0) / m_dur, 3) if m_idx == 0 else round(eff_bpm, 2)
        else:
            m_start = m_idx * measure_dur_sec
            m_end = (m_idx + 1) * measure_dur_sec
            m_bpm = round(eff_bpm, 2)

        measures_meta.append(
            {
                "number": m_num,
                "start_sec": round(m_start, 4),
                "end_sec": round(m_end, 4),
                "bpm": round(m_bpm, 2),
            }
        )

        if m_idx == 0:
            attrs = ET.SubElement(m_el, "attributes")
            ET.SubElement(attrs, "divisions").text = str(divisions)
            key_el = ET.SubElement(attrs, "key")
            ET.SubElement(key_el, "fifths").text = str(fifths)
            time_el = ET.SubElement(attrs, "time")
            ET.SubElement(time_el, "beats").text = str(beats_num)
            ET.SubElement(time_el, "beat-type").text = str(beat_type)
            ET.SubElement(attrs, "staves").text = "2"

            clef1 = ET.SubElement(attrs, "clef", {"number": "1"})
            ET.SubElement(clef1, "sign").text = rh_clefs[0]
            ET.SubElement(clef1, "line").text = "2" if rh_clefs[0] == "G" else "4"

            clef2 = ET.SubElement(attrs, "clef", {"number": "2"})
            ET.SubElement(clef2, "sign").text = lh_clefs[0]
            ET.SubElement(clef2, "line").text = "2" if lh_clefs[0] == "G" else "4"

            direction = ET.SubElement(m_el, "direction", {"placement": "above"})
            dtype = ET.SubElement(direction, "direction-type")
            metro = ET.SubElement(dtype, "metronome")
            ET.SubElement(metro, "beat-unit").text = "quarter"
            ET.SubElement(metro, "per-minute").text = str(int(round(eff_bpm)))
            ET.SubElement(direction, "sound", {"tempo": str(m_bpm)})
        else:
            if use_rubato or (pickup_ticks > 0 and m_idx == 1):
                # Exact per-measure tempo sync so Verovio's timemap tracks rubato / pickup alignment
                ET.SubElement(m_el, "sound", {"tempo": str(m_bpm)})
            rh_changed = rh_clefs[m_idx] != rh_clefs[m_idx - 1]
            lh_changed = lh_clefs[m_idx] != lh_clefs[m_idx - 1]
            if rh_changed or lh_changed:
                clef_attrs = ET.SubElement(m_el, "attributes")
                if rh_changed:
                    clef1 = ET.SubElement(clef_attrs, "clef", {"number": "1"})
                    ET.SubElement(clef1, "sign").text = rh_clefs[m_idx]
                    ET.SubElement(clef1, "line").text = "2" if rh_clefs[m_idx] == "G" else "4"
                if lh_changed:
                    clef2 = ET.SubElement(clef_attrs, "clef", {"number": "2"})
                    ET.SubElement(clef2, "sign").text = lh_clefs[m_idx]
                    ET.SubElement(clef2, "line").text = "2" if lh_clefs[m_idx] == "G" else "4"

        if show_chords and measure_note_dicts[m_idx]:
            chord = detect_weighted_chord_label(
                measure_note_dicts[m_idx], prefer_flats, key_fifths=fifths, is_minor=is_minor
            )
            if chord is not None and chord != last_chord_key:
                c_step, c_alter, c_kind = chord
                harm = ET.SubElement(m_el, "harmony")
                r_el = ET.SubElement(harm, "root")
                ET.SubElement(r_el, "root-step").text = c_step
                if c_alter != "0":
                    ET.SubElement(r_el, "root-alter").text = c_alter
                ET.SubElement(harm, "kind").text = c_kind
                last_chord_key = chord
        elif not measure_note_dicts[m_idx]:
            last_chord_key = None

        if show_dynamics and measure_vels[m_idx]:
            avg_v = sum(measure_vels[m_idx]) / len(measure_vels[m_idx])
            dyn = _velocity_to_dynamic(avg_v)
            if last_dyn is None or (dyn != last_dyn and (m_idx % 2 == 0)):
                dyn_dir = ET.SubElement(m_el, "direction", {"placement": "below"})
                dyn_dt = ET.SubElement(dyn_dir, "direction-type")
                dyn_el = ET.SubElement(dyn_dt, "dynamics")
                ET.SubElement(dyn_el, dyn)
                ET.SubElement(dyn_dir, "staff").text = "1"
                last_dyn = dyn

        # Per-measure fractional tick averages for exact rubato odd-grid cleanup
        rh_fracs = {st: sum(vs) / len(vs) for st, vs in frac_sums[m_idx]["R"].items()}
        lh_fracs = {st: sum(vs) / len(vs) for st, vs in frac_sums[m_idx]["L"].items()}
        bar_pedal_lh = measure_pedal_touched[m_idx]
        bar_pedal_rh = measure_pedal_touched[m_idx] or is_human_timing

        # Per-bar lyrical coarse-grid smoothing ONLY on human bars when user didn't explicitly request 1/32 or 1/64
        bar_prefer_even = False
        if is_human_timing and quantize_grid < 8 and divisions in (4, 8) and measure_note_dicts[m_idx]:
            bar_spq = 60.0 / max(20.0, float(m_bpm))
            has_real_fine = False
            for h_key in ("R", "L"):
                h_st = sorted(buckets[m_idx][h_key].keys())
                if any((h_st[k] - h_st[k - 1]) == 1 for k in range(1, len(h_st))):
                    has_real_fine = True
                    break
            if not has_real_fine:
                bar_atts: List[float] = []
                min_gap = 0.045 if divisions == 4 else 0.032
                for bn in sorted(measure_note_dicts[m_idx], key=lambda x: float(x["onset"])):
                    bt = float(bn["onset"])
                    if not bar_atts or bt - bar_atts[-1] > min_gap:
                        bar_atts.append(bt)
                fine_thresh = (0.35 if divisions == 4 else 0.19) * bar_spq
                has_fast_in_bar = any(
                    (bar_atts[k] - bar_atts[k - 1]) < fine_thresh for k in range(1, len(bar_atts))
                )
                bar_prefer_even = not has_fast_in_bar

        # Staff 1 (Treble / Right Hand) with conditional 2-voice polyphony, beams, ottava & accidentals
        rh_ott_cur = rh_ottava[m_idx]
        rh_ott_prev = rh_ottava[m_idx - 1] if m_idx > 0 else 0
        rh_ott_next = rh_ottava[m_idx + 1] if m_idx + 1 < n_measures else 0
        if rh_ott_cur != 0 and rh_ott_cur != rh_ott_prev:
            _emit_octave_shift(m_el, staff=1, state=rh_ott_cur, is_stop=False)

        rh_clean = clean_hand_events(
            buckets[m_idx]["R"],
            cur_m_ticks,
            divisions,
            prefer_eighth_grid=bar_prefer_even,
            is_human_timing=is_human_timing and quantize_grid < 16,
            frac_ticks=rh_fracs,
        )
        rh_v1, rh_v2 = split_polyphonic_voices(
            rh_clean, cur_m_ticks, divisions, pedal_active=bar_pedal_rh, staff=1
        )
        emit_staff_measure_voices(
            m_el,
            rh_v1,
            rh_v2,
            cur_m_ticks,
            divisions,
            beats_num,
            beat_type,
            staff=1,
            v1_name="1",
            v2_name="2",
            prefer_flats=prefer_flats,
            key_fifths=fifths,
            is_minor=is_minor,
            show_fingerings=show_fingerings,
            fingering_state=rh_finger_state,
            bar_start_tick=bar_start_tick,
            staff_clef=rh_clefs[m_idx],
            allow_inline_ottava=bool(auto_ottava and rh_ott_cur == 0),
        )
        if rh_ott_cur != 0 and rh_ott_cur != rh_ott_next:
            _emit_octave_shift(m_el, staff=1, state=rh_ott_cur, is_stop=True)

        # Backup full measure before emitting Staff 2 (Bass / Left Hand)
        backup = ET.SubElement(m_el, "backup")
        ET.SubElement(backup, "duration").text = str(cur_m_ticks)

        if show_dynamics:
            want_ped = measure_pedal_active[m_idx]
            if want_ped and not pedal_down:
                p_dir = ET.SubElement(m_el, "direction", {"placement": "below"})
                p_dt = ET.SubElement(p_dir, "direction-type")
                ET.SubElement(p_dt, "pedal", {"type": "start", "line": "yes", "sign": "no"})
                ET.SubElement(p_dir, "staff").text = "2"
                pedal_down = True
            elif want_ped and pedal_down and measure_pedal_rechange[m_idx]:
                p_dir = ET.SubElement(m_el, "direction", {"placement": "below"})
                p_dt = ET.SubElement(p_dir, "direction-type")
                ET.SubElement(p_dt, "pedal", {"type": "change", "line": "yes", "sign": "no"})
                ET.SubElement(p_dir, "staff").text = "2"
            elif not want_ped and pedal_down:
                p_dir = ET.SubElement(m_el, "direction", {"placement": "below"})
                p_dt = ET.SubElement(p_dir, "direction-type")
                ET.SubElement(p_dt, "pedal", {"type": "stop", "line": "yes", "sign": "no"})
                ET.SubElement(p_dir, "staff").text = "2"
                pedal_down = False

        lh_ott_cur = lh_ottava[m_idx]
        lh_ott_prev = lh_ottava[m_idx - 1] if m_idx > 0 else 0
        lh_ott_next = lh_ottava[m_idx + 1] if m_idx + 1 < n_measures else 0
        if lh_ott_cur != 0 and lh_ott_cur != lh_ott_prev:
            _emit_octave_shift(m_el, staff=2, state=lh_ott_cur, is_stop=False)

        lh_clean = clean_hand_events(
            buckets[m_idx]["L"],
            cur_m_ticks,
            divisions,
            prefer_eighth_grid=bar_prefer_even,
            is_human_timing=is_human_timing and quantize_grid < 16,
            frac_ticks=lh_fracs,
        )
        lh_v1, lh_v2 = split_polyphonic_voices(
            lh_clean, cur_m_ticks, divisions, pedal_active=bar_pedal_lh, staff=2
        )
        emit_staff_measure_voices(
            m_el,
            lh_v1,
            lh_v2,
            cur_m_ticks,
            divisions,
            beats_num,
            beat_type,
            staff=2,
            v1_name="5",
            v2_name="6",
            prefer_flats=prefer_flats,
            key_fifths=fifths,
            is_minor=is_minor,
            show_fingerings=show_fingerings,
            fingering_state=lh_finger_state,
            bar_start_tick=bar_start_tick,
            staff_clef=lh_clefs[m_idx],
            allow_inline_ottava=bool(auto_ottava and lh_ott_cur == 0),
        )
        if lh_ott_cur != 0 and lh_ott_cur != lh_ott_next:
            _emit_octave_shift(m_el, staff=2, state=lh_ott_cur, is_stop=True)

    # Restore original concert pitches onto full_notes (preserving hand/finger updates & deactivated notes)
    for active_pos, orig_idx in enumerate(active_orig_indices):
        upd = assigned_notes[active_pos]
        full_notes[orig_idx]["hand"] = upd.get("hand", full_notes[orig_idx].get("hand", "R"))
        if "hand_confidence" in upd:
            full_notes[orig_idx]["hand_confidence"] = upd["hand_confidence"]
        if "finger" in upd:
            full_notes[orig_idx]["finger"] = upd["finger"]

    xml_str = '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode")
    return EngravedScore(
        musicxml=xml_str,
        bpm=round(eff_bpm, 1),
        key_signature=key_name,
        time_signature=f"{beats_num}/{beat_type}",
        measures=measures_meta,
        notes=full_notes,
        beat_grid=beat_grid if use_rubato else None,
    )
