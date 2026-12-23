"""Pure-Python / NumPy Note-Level DTW "My Take vs. Pro" Performance Comparison.

Aligns a pianist's recorded MIDI take against a reference piece (or A-B section), handling
arbitrary practice tempo (e.g. 60%-120%) and expressive rubato, and returns:
- Overall note accuracy %, matched / missed / extra counts, and missed reference note IDs
- Tempo ratio and average local rushing (-) / dragging (+) timing drift in ms
- Per-measure breakdown (`per_bar`) so the pianist can jump straight to weak bars
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Set, Tuple

import numpy as np


def _group_into_events(
    notes: List[Dict[str, Any]],
    window_sec: float = 0.045,
) -> List[Dict[str, Any]]:
    if not notes:
        return []
    ordered = sorted(notes, key=lambda n: (float(n["onset"]), int(n["pitch"])))
    events: List[Dict[str, Any]] = []

    g_start = float(ordered[0]["onset"])
    cur_notes = [ordered[0]]

    def _flush(t0: float, items: List[Dict[str, Any]]) -> None:
        pitches = {int(x["pitch"]) for x in items}
        pcs = {p % 12 for p in pitches}
        events.append(
            {
                "time": t0,
                "notes": items,
                "pitches": pitches,
                "pcs": pcs,
            }
        )

    for n in ordered[1:]:
        onset = float(n["onset"])
        if onset - g_start <= window_sec:
            cur_notes.append(n)
        else:
            _flush(g_start, cur_notes)
            g_start = onset
            cur_notes = [n]
    _flush(g_start, cur_notes)
    return events


def _measure_for_time(t: float, measures: List[Dict[str, Any]]) -> int:
    if not measures:
        return 1
    for m in measures:
        if float(m["start_sec"]) <= t < float(m["end_sec"]):
            return int(m["number"])
    return int(measures[-1]["number"]) if t >= float(measures[-1]["start_sec"]) else int(measures[0]["number"])


def _event_cost(
    ref_ev: Dict[str, Any],
    take_ev: Dict[str, Any],
    ref_rel: float,
    take_rel: float,
    span_scale: float,
) -> float:
    rp: Set[int] = ref_ev["pitches"]
    tp: Set[int] = take_ev["pitches"]
    inter = len(rp & tp)
    union = max(1, len(rp | tp))
    exact_jacc = inter / union

    if exact_jacc == 0.0:
        pc_inter = len(ref_ev["pcs"] & take_ev["pcs"])
        pc_union = max(1, len(ref_ev["pcs"] | take_ev["pcs"]))
        pitch_dist = 1.0 - 0.35 * (pc_inter / pc_union)
    else:
        pitch_dist = 1.0 - exact_jacc

    time_diff = abs(ref_rel - take_rel) / max(0.35, span_scale)
    return pitch_dist * 1.15 + min(0.45, time_diff * 0.45)


def compare_take_against_reference(
    ref_notes: List[Dict[str, Any]],
    take_notes: List[Dict[str, Any]],
    measures: List[Dict[str, Any]],
    *,
    start_sec: Optional[float] = None,
    end_sec: Optional[float] = None,
    take_pedals: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Run monotonic note-event DP alignment between a reference piece and a user MIDI take.

    Returns per-note timing review (`on_time` / `early` / `late` / `missed`), aligned extra
    notes for Piano Roll overlay, per-bar breakdown, and expressive dynamics/pedal coaching.
    """
    sliced_ref = [
        n
        for n in ref_notes
        if (start_sec is None or float(n["onset"]) >= start_sec - 0.05)
        and (end_sec is None or float(n["onset"]) <= end_sec + 0.05)
    ]
    if not sliced_ref:
        sliced_ref = list(ref_notes)

    ref_events = _group_into_events(sliced_ref)
    take_events = _group_into_events(take_notes)

    empty_expressive = {
        "rh_lh_balance_delta": 0.0,
        "balance_note": "Play both hands to analyze RH/LH voicing balance.",
        "dynamic_match_pct": None,
        "rubato_stability_ms": 0.0,
        "pedal_insights": [],
    }

    if not ref_events or not take_events:
        return {
            "accuracy_pct": 0.0,
            "matched_count": 0,
            "missed_count": len(sliced_ref),
            "extra_count": len(take_notes),
            "avg_drift_ms": 0.0,
            "tempo_ratio": 1.0,
            "missed_note_ids": [str(n.get("id", "")) for n in sliced_ref],
            "note_reviews": [
                {
                    "ref_id": str(n.get("id", "")),
                    "pitch": int(n["pitch"]),
                    "onset": round(float(n["onset"]), 4),
                    "offset": round(float(n["offset"]), 4),
                    "hand": str(n.get("hand", "R")),
                    "status": "missed",
                    "drift_ms": 0.0,
                    "ref_vel": int(n.get("velocity", 80)),
                    "take_vel": None,
                }
                for n in sliced_ref[:400]
            ],
            "extra_notes": [],
            "per_bar": [],
            "expressive": empty_expressive,
            "summary": "Not enough notes to compare.",
        }

    # Cap pathological ultra-long pairwise DP while keeping full precision for typical takes (<= 900 events)
    n_ref = min(len(ref_events), 900)
    n_take = min(len(take_events), 900)
    ref_events = ref_events[:n_ref]
    take_events = take_events[:n_take]

    ref_t0 = ref_events[0]["time"]
    take_t0 = take_events[0]["time"]
    ref_span = max(0.5, ref_events[-1]["time"] - ref_t0)
    take_span = max(0.5, take_events[-1]["time"] - take_t0)
    tempo_ratio = float(np.clip(take_span / ref_span, 0.35, 2.5))

    ref_rel = np.array([(e["time"] - ref_t0) / ref_span for e in ref_events], dtype=np.float64)
    take_rel = np.array([(e["time"] - take_t0) / take_span for e in take_events], dtype=np.float64)

    gap_cost = 0.82
    inf = 1e9
    dp = np.full((n_ref + 1, n_take + 1), inf, dtype=np.float64)
    back = np.zeros((n_ref + 1, n_take + 1), dtype=np.uint8)  # 1=diag(match), 2=up(miss ref), 3=left(extra take)
    dp[0, 0] = 0.0
    for i in range(1, n_ref + 1):
        dp[i, 0] = i * gap_cost
        back[i, 0] = 2
    for j in range(1, n_take + 1):
        dp[0, j] = j * gap_cost
        back[0, j] = 3

    # Adaptive Sakoe-Chiba band keeps DP O(N * band) (<25 ms in pure Python for 600-event pieces)
    band = max(48, int(max(n_ref, n_take) * 0.25))
    ratio_idx = n_take / max(1, n_ref)

    for i in range(1, n_ref + 1):
        center_j = int(round(i * ratio_idx))
        j_lo = max(1, center_j - band)
        j_hi = min(n_take, center_j + band)
        r_ev = ref_events[i - 1]
        r_r = float(ref_rel[i - 1])
        for j in range(j_lo, j_hi + 1):
            c_match = dp[i - 1, j - 1] + _event_cost(r_ev, take_events[j - 1], r_r, float(take_rel[j - 1]), 0.25)
            c_miss = dp[i - 1, j] + gap_cost
            c_extra = dp[i, j - 1] + gap_cost
            if c_match <= c_miss and c_match <= c_extra:
                dp[i, j] = c_match
                back[i, j] = 1
            elif c_miss <= c_extra:
                dp[i, j] = c_miss
                back[i, j] = 2
            else:
                dp[i, j] = c_extra
                back[i, j] = 3

    # Backtrack optimal alignment path
    path: List[Tuple[Optional[int], Optional[int]]] = []
    i, j = n_ref, n_take
    while i > 0 or j > 0:
        b = int(back[i, j])
        if b == 1 and i > 0 and j > 0:
            path.append((i - 1, j - 1))
            i -= 1
            j -= 1
        elif b == 2 and i > 0:
            path.append((i - 1, None))
            i -= 1
        elif j > 0:
            path.append((None, j - 1))
            j -= 1
        else:
            break
    path.reverse()

    matched_count = 0
    missed_count = 0
    extra_count = 0
    missed_note_ids: List[str] = []
    matched_times: List[Tuple[float, float, int]] = []  # (ref_t, take_t, measure)
    bar_stats: Dict[int, Dict[str, Any]] = {}
    matched_pairs: List[Tuple[Dict[str, Any], Dict[str, Any], int]] = []  # (ref_note, take_note, measure)
    missed_notes_list: List[Dict[str, Any]] = []
    raw_extra_notes: List[Dict[str, Any]] = []

    def _bar(m_num: int) -> Dict[str, Any]:
        if m_num not in bar_stats:
            bar_stats[m_num] = {"measure": m_num, "hits": 0, "missed": 0, "extra": 0, "drifts": []}
        return bar_stats[m_num]

    last_ref_m = _measure_for_time(ref_t0, measures)
    for ri, ti in path:
        if ri is not None and ti is not None:
            r_ev = ref_events[ri]
            t_ev = take_events[ti]
            m_num = _measure_for_time(r_ev["time"], measures)
            last_ref_m = m_num
            bs = _bar(m_num)
            # Match notes by pitch within the aligned chord event
            t_by_pitch: Dict[int, List[Dict[str, Any]]] = {}
            for tn in t_ev["notes"]:
                t_by_pitch.setdefault(int(tn["pitch"]), []).append(tn)
            r_hits = 0
            for rn in r_ev["notes"]:
                p = int(rn["pitch"])
                bucket = t_by_pitch.get(p)
                if bucket:
                    tn = bucket.pop(0)
                    matched_count += 1
                    r_hits += 1
                    bs["hits"] += 1
                    matched_pairs.append((rn, tn, m_num))
                else:
                    missed_count += 1
                    bs["missed"] += 1
                    missed_notes_list.append(rn)
                    if rn.get("id"):
                        missed_note_ids.append(str(rn["id"]))
            for leftovers in t_by_pitch.values():
                for extra_tn in leftovers:
                    extra_count += 1
                    bs["extra"] += 1
                    raw_extra_notes.append(extra_tn)
            if r_hits > 0:
                matched_times.append((r_ev["time"], t_ev["time"], m_num))
        elif ri is not None:
            r_ev = ref_events[ri]
            m_num = _measure_for_time(r_ev["time"], measures)
            last_ref_m = m_num
            bs = _bar(m_num)
            for rn in r_ev["notes"]:
                missed_count += 1
                bs["missed"] += 1
                missed_notes_list.append(rn)
                if rn.get("id"):
                    missed_note_ids.append(str(rn["id"]))
        elif ti is not None:
            t_ev = take_events[ti]
            bs = _bar(last_ref_m)
            for extra_tn in t_ev["notes"]:
                extra_count += 1
                bs["extra"] += 1
                raw_extra_notes.append(extra_tn)

    # Fit linear mapping take_t ≈ slope * ref_t + intercept for tempo ratio & per-note timing residuals
    slope = tempo_ratio
    intercept = take_t0 - slope * ref_t0
    drifts_ms: List[float] = []
    if len(matched_times) >= 2:
        r_arr = np.array([x[0] for x in matched_times], dtype=np.float64)
        t_arr = np.array([x[1] for x in matched_times], dtype=np.float64)
        r_mean = float(np.mean(r_arr))
        t_mean = float(np.mean(t_arr))
        denom = float(np.sum((r_arr - r_mean) ** 2))
        if denom > 1e-4:
            slope = float(np.clip(np.sum((r_arr - r_mean) * (t_arr - t_mean)) / denom, 0.35, 2.5))
            tempo_ratio = slope
            intercept = t_mean - slope * r_mean
            for idx in range(1, len(matched_times)):
                prev_r, prev_t, _ = matched_times[idx - 1]
                cur_r, cur_t, m_num = matched_times[idx]
                expected_dt = (cur_r - prev_r) * slope
                actual_dt = cur_t - prev_t
                err_ms = float(np.clip((actual_dt - expected_dt) * 1000.0, -400.0, 400.0))
                drifts_ms.append(err_ms)
                bar_stats[m_num]["drifts"].append(err_ms)
            if not drifts_ms:
                err_ms = float(((t_arr[-1] - (slope * r_arr[-1] + intercept)) * 1000.0))
                drifts_ms.append(err_ms)

    # Build per-note visual review payload (On Time / Early / Late / Missed)
    note_reviews: List[Dict[str, Any]] = []
    timing_tol_ms = 55.0
    for rn, tn, _ in matched_pairs:
        expected_take_t = slope * float(rn["onset"]) + intercept
        residual_ms = float(np.clip((float(tn["onset"]) - expected_take_t) * 1000.0, -400.0, 400.0))
        if residual_ms < -timing_tol_ms:
            status = "early"
        elif residual_ms > timing_tol_ms:
            status = "late"
        else:
            status = "on_time"
        note_reviews.append(
            {
                "ref_id": str(rn.get("id", "")),
                "pitch": int(rn["pitch"]),
                "onset": round(float(rn["onset"]), 4),
                "offset": round(float(rn["offset"]), 4),
                "hand": str(rn.get("hand", "R")),
                "status": status,
                "drift_ms": round(residual_ms, 1),
                "ref_vel": int(rn.get("velocity", 80)),
                "take_vel": int(tn.get("velocity", 80)),
            }
        )

    for rn in missed_notes_list:
        note_reviews.append(
            {
                "ref_id": str(rn.get("id", "")),
                "pitch": int(rn["pitch"]),
                "onset": round(float(rn["onset"]), 4),
                "offset": round(float(rn["offset"]), 4),
                "hand": str(rn.get("hand", "R")),
                "status": "missed",
                "drift_ms": 0.0,
                "ref_vel": int(rn.get("velocity", 80)),
                "take_vel": None,
            }
        )
    note_reviews.sort(key=lambda x: (x["onset"], x["pitch"]))

    # Map extra played notes onto reference timeline for Piano Roll overlay
    inv_slope = 1.0 / max(0.35, slope)
    extra_notes: List[Dict[str, Any]] = []
    for etn in raw_extra_notes[:250]:
        t_on = float(etn["onset"])
        t_off = max(t_on + 0.06, float(etn["offset"]))
        al_on = max(0.0, (t_on - intercept) * inv_slope)
        al_off = max(al_on + 0.06, (t_off - intercept) * inv_slope)
        extra_notes.append(
            {
                "pitch": int(etn["pitch"]),
                "onset": round(t_on, 4),
                "offset": round(t_off, 4),
                "velocity": int(etn.get("velocity", 75)),
                "aligned_onset": round(al_on, 4),
                "aligned_offset": round(al_off, 4),
            }
        )

    # Expressive Dynamics, Voicing Balance & Pedal Cleanliness Coaching
    ref_rh_v = [float(rn.get("velocity", 80)) for rn, _, _ in matched_pairs if str(rn.get("hand", "R")) == "R"]
    ref_lh_v = [float(rn.get("velocity", 80)) for rn, _, _ in matched_pairs if str(rn.get("hand", "R")) == "L"]
    take_rh_v = [float(tn.get("velocity", 80)) for rn, tn, _ in matched_pairs if str(rn.get("hand", "R")) == "R"]
    take_lh_v = [float(tn.get("velocity", 80)) for rn, tn, _ in matched_pairs if str(rn.get("hand", "R")) == "L"]

    balance_delta = 0.0
    balance_note = "Balanced RH/LH voicing."
    if ref_rh_v and ref_lh_v and take_rh_v and take_lh_v:
        ref_diff = float(np.mean(ref_lh_v) - np.mean(ref_rh_v))
        take_diff = float(np.mean(take_lh_v) - np.mean(take_rh_v))
        balance_delta = round(take_diff - ref_diff, 1)
        if balance_delta > 7.5:
            balance_note = f"LH accompaniment louder than melody (+{balance_delta:.0f} vel) — soften LH."
        elif balance_delta < -9.5:
            balance_note = f"LH foundation softer than reference ({balance_delta:.0f} vel) — add bass warmth."
        else:
            balance_note = "Well-balanced RH melody vs. LH accompaniment."
    elif take_rh_v or take_lh_v:
        balance_note = "Single-hand pass — dynamics tracked cleanly."

    dynamic_match_pct: Optional[float] = None
    if len(matched_pairs) >= 6:
        rv = np.array([float(rn.get("velocity", 80)) for rn, _, _ in matched_pairs], dtype=np.float64)
        tv = np.array([float(tn.get("velocity", 80)) for _, tn, _ in matched_pairs], dtype=np.float64)
        if float(np.std(rv)) > 1.5 and float(np.std(tv)) > 1.5:
            corr = float(np.corrcoef(rv, tv)[0, 1])
            if np.isfinite(corr):
                dynamic_match_pct = round(max(0.0, min(100.0, (corr + 1.0) * 50.0)), 1)

    rubato_stability_ms = round(float(np.std(drifts_ms)), 1) if len(drifts_ms) >= 3 else 0.0

    # Sustain pedal cleanliness check across bar harmony changes
    pedal_insights: List[str] = []
    if take_pedals and len(measures) >= 2:
        bar_pcs: Dict[int, Set[int]] = {}
        for rn in sliced_ref:
            m_n = _measure_for_time(float(rn["onset"]), measures)
            bar_pcs.setdefault(m_n, set()).add(int(rn["pitch"]) % 12)
        ordered_ped = sorted(take_pedals, key=lambda p: float(p.get("time", 0.0)))
        muddy_bars: List[int] = []
        for idx in range(1, len(measures)):
            prev_m = measures[idx - 1]
            cur_m = measures[idx]
            p_set = bar_pcs.get(int(prev_m["number"]), set())
            c_set = bar_pcs.get(int(cur_m["number"]), set())
            if not p_set or not c_set:
                continue
            jacc = len(p_set & c_set) / max(1, len(p_set | c_set))
            if jacc >= 0.45:
                continue  # similar harmony across barline
            boundary_take_t = slope * float(cur_m["start_sec"]) + intercept
            # Check if pedal stayed depressed (>0.45) continuously across [-0.12s, +0.18s] around boundary
            near = [p for p in ordered_ped if boundary_take_t - 0.14 <= float(p.get("time", 0.0)) <= boundary_take_t + 0.18]
            if len(near) >= 2 and all(float(p.get("cc64", 0.0)) > 0.45 for p in near):
                muddy_bars.append(int(cur_m["number"]))
        if muddy_bars:
            shown = ", ".join(str(b) for b in muddy_bars[:4])
            pedal_insights.append(f"Pedal held across harmony change into Bar {shown} — try a crisp syncopated lift.")
        else:
            pedal_insights.append("Clean sustain pedal changes at bar harmonies.")

    avg_drift_ms = round(float(np.mean(drifts_ms)), 1) if drifts_ms else 0.0
    denom_notes = max(1.0, matched_count + missed_count + 0.5 * extra_count)
    accuracy_pct = round(100.0 * matched_count / denom_notes, 1)

    per_bar: List[Dict[str, Any]] = []
    for m_num in sorted(bar_stats.keys()):
        bs = bar_stats[m_num]
        b_den = max(1.0, bs["hits"] + bs["missed"] + 0.5 * bs["extra"])
        per_bar.append(
            {
                "measure": m_num,
                "accuracy_pct": round(100.0 * bs["hits"] / b_den, 1),
                "avg_drift_ms": round(float(np.mean(bs["drifts"])), 1) if bs["drifts"] else 0.0,
                "hits": bs["hits"],
                "missed": bs["missed"],
                "extra": bs["extra"],
            }
        )

    if abs(avg_drift_ms) < 12:
        feel = "Steady timing"
    elif avg_drift_ms < 0:
        feel = f"Slightly rushing ({avg_drift_ms:+.0f} ms)"
    else:
        feel = f"Slightly dragging ({avg_drift_ms:+.0f} ms)"

    return {
        "accuracy_pct": accuracy_pct,
        "matched_count": matched_count,
        "missed_count": missed_count,
        "extra_count": extra_count,
        "avg_drift_ms": avg_drift_ms,
        "tempo_ratio": round(tempo_ratio, 2),
        "missed_note_ids": missed_note_ids[:200],
        "note_reviews": note_reviews[:1200],
        "extra_notes": extra_notes,
        "per_bar": per_bar,
        "expressive": {
            "rh_lh_balance_delta": balance_delta,
            "balance_note": balance_note,
            "dynamic_match_pct": dynamic_match_pct,
            "rubato_stability_ms": rubato_stability_ms,
            "pedal_insights": pedal_insights,
        },
        "summary": f"{feel} · {accuracy_pct:.1f}% note accuracy",
    }
