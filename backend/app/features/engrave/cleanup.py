"""Per-measure wrong-note & same-stem ghost/bleed detection for Resona Studio.

Identifies spurious notes that share a vertical stem on the engraved staff (e.g., light
adjacent-key brushes, sympathetic harmonic bleeds, or unintended double-heads on a monophonic
run) as well as ultra-quiet ghost touches, so users can either:
  a. Deactivate them (excluded from sheet music, print PDF, playback, and exports; reversible)
  b. Permanently delete them
"""

from __future__ import annotations

import bisect
from typing import Any, Dict, List, Optional, Sequence, Tuple


def _measure_bounds_from_meta(
    measures: Sequence[Dict[str, Any]],
    notes: Sequence[Dict[str, Any]],
    bpm: float,
) -> List[Tuple[int, float, float]]:
    if measures:
        out: List[Tuple[int, float, float]] = []
        for idx, m in enumerate(measures):
            num = int(m.get("number", idx + 1))
            s = float(m.get("start_sec", 0.0))
            e = float(m.get("end_sec", s + 2.0))
            out.append((num, s, max(s + 0.05, e)))
        return out
    bar_sec = 4.0 * (60.0 / max(20.0, float(bpm or 120.0)))
    max_t = max((float(n.get("offset", 0.0)) for n in notes), default=bar_sec)
    n_bars = max(1, int(max_t // bar_sec) + 1)
    return [(i + 1, i * bar_sec, (i + 1) * bar_sec) for i in range(n_bars)]


def detect_wrong_notes_in_measures(
    notes: Sequence[Dict[str, Any]],
    measures: Sequence[Dict[str, Any]],
    *,
    start_bar: int = 1,
    end_bar: Optional[int] = None,
    staff: str = "both",  # "both" | "R" | "L"
    mode: str = "stem_ghosts",  # "stem_ghosts" | "stem_monophonic" | "quiet_notes"
    quantize_grid: int = 4,
    bpm: float = 120.0,
    time_signature: str = "4/4",
    vel_ratio: float = 0.62,
    min_vel: int = 32,
    max_blip_sec: float = 0.065,
) -> List[Dict[str, Any]]:
    """Return list of `{id, measure, hand, pitch, reason}` for flagged wrong/ghost notes.

    Only inspects currently active (non-deactivated) notes inside `[start_bar, end_bar]`.
    """
    if not notes:
        return []

    bounds = _measure_bounds_from_meta(measures, notes, bpm)
    if not bounds:
        return []

    max_bar = bounds[-1][0]
    s_bar = max(1, min(max_bar, int(start_bar)))
    e_bar = max(s_bar, min(max_bar, int(end_bar if end_bar is not None else s_bar)))

    try:
        beats_num, beat_type = [int(x) for x in str(time_signature or "4/4").split("/")]
    except Exception:
        beats_num, beat_type = 4, 4
    divs = 16 if quantize_grid >= 16 else (8 if quantize_grid >= 8 else (4 if quantize_grid >= 4 else 2))
    measure_ticks = max(2, int(round(beats_num * divs * (4.0 / beat_type))))

    bar_starts = [b[1] for b in bounds]
    bar_by_idx = {i: b for i, b in enumerate(bounds)}

    staff_norm = str(staff or "both").strip().upper()
    if staff_norm not in ("R", "L"):
        staff_norm = "BOTH"

    # Bucket active notes into (measure_num, hand) lists inside the requested bar range
    per_bar_hand: Dict[Tuple[int, str], List[Dict[str, Any]]] = {}
    for n in notes:
        if n.get("deactivated"):
            continue
        onset = float(n.get("onset", 0.0))
        idx = bisect.bisect_right(bar_starts, onset + 1e-4) - 1
        idx = max(0, min(len(bounds) - 1, idx))
        m_num, m_start, m_end = bar_by_idx[idx]
        if m_num < s_bar or m_num > e_bar:
            continue
        hand = "L" if n.get("hand") == "L" else "R"
        if staff_norm != "BOTH" and hand != staff_norm:
            continue
        per_bar_hand.setdefault((m_num, hand), []).append(
            {
                "id": str(n["id"]),
                "pitch": int(n["pitch"]),
                "onset": onset,
                "offset": float(n.get("offset", onset + 0.1)),
                "velocity": int(n.get("velocity", 80)),
                "hand": hand,
                "m_start": m_start,
                "m_end": m_end,
            }
        )

    flagged: List[Dict[str, Any]] = []
    seen_ids: set[str] = set()
    mode_norm = str(mode or "stem_ghosts").strip().lower()

    for (m_num, hand), items in sorted(per_bar_hand.items()):
        if not items:
            continue
        m_start = items[0]["m_start"]
        m_end = items[0]["m_end"]
        tick_sec = max(0.012, (m_end - m_start) / float(measure_ticks))

        if mode_norm == "quiet_notes":
            for it in items:
                dur = max(0.0, it["offset"] - it["onset"])
                if it["velocity"] <= min_vel or dur <= 0.045:
                    reason = "quiet_ghost" if it["velocity"] <= min_vel else "short_blip"
                    if it["id"] not in seen_ids:
                        seen_ids.add(it["id"])
                        flagged.append(
                            {
                                "id": it["id"],
                                "measure": m_num,
                                "hand": hand,
                                "pitch": it["pitch"],
                                "reason": reason,
                            }
                        )
            continue

        # Group notes that share the same engraved vertical stem:
        # Step 1: snap to quantized tick bucket; Step 2: merge notes within min(35ms, 0.45 * tick_sec)
        # so rapid 32nd/64th runs on distinct ticks are never merged into the same vertical stem.
        cluster_tol = min(0.035, tick_sec * 0.45)
        items.sort(key=lambda x: (x["onset"], x["pitch"]))
        stem_clusters: List[List[Dict[str, Any]]] = []
        cluster_ticks: List[int] = []
        for it in items:
            q_tick = int(round((it["onset"] - m_start) / tick_sec))
            if stem_clusters and (
                q_tick == cluster_ticks[-1] or (it["onset"] - stem_clusters[-1][0]["onset"]) <= cluster_tol
            ):
                stem_clusters[-1].append(it)
            else:
                stem_clusters.append([it])
                cluster_ticks.append(q_tick)

        for cl in stem_clusters:
            if len(cl) < 2:
                continue

            # Rank notes on this vertical stem: strongest velocity -> longest hold -> outer melody pitch
            ranked = sorted(
                cl,
                key=lambda x: (
                    -x["velocity"],
                    -(x["offset"] - x["onset"]),
                    -x["pitch"] if hand == "R" else x["pitch"],
                ),
            )
            primary = ranked[0]
            peak_vel = max(1, primary["velocity"])
            peak_dur = max(0.01, primary["offset"] - primary["onset"])

            if mode_norm == "stem_monophonic":
                for sec in ranked[1:]:
                    if sec["id"] not in seen_ids:
                        seen_ids.add(sec["id"])
                        flagged.append(
                            {
                                "id": sec["id"],
                                "measure": m_num,
                                "hand": hand,
                                "pitch": sec["pitch"],
                                "reason": "same_stem_extra",
                            }
                        )
                continue

            # Default `stem_ghosts` mode: safe for real chords, catches accidental brushes / bleeds
            for sec in ranked[1:]:
                sec_dur = max(0.0, sec["offset"] - sec["onset"])
                sec_vel = sec["velocity"]
                sec_p = sec["pitch"]

                reason: Optional[str] = None
                # 1. Duplicate unison pitch on same stem
                if any(o["id"] != sec["id"] and o["pitch"] == sec_p for o in cl):
                    reason = "duplicate_unison"
                # 2. Adjacent-key chromatic brush (1-2 semitones from a meaningfully stronger/longer note on same stem)
                elif any(
                    o["id"] != sec["id"]
                    and 1 <= abs(o["pitch"] - sec_p) <= 2
                    and (
                        o["velocity"] >= sec_vel + 4
                        or (abs(o["velocity"] - sec_vel) < 4 and (o["offset"] - o["onset"]) > sec_dur + 0.015)
                    )
                    for o in cl
                ):
                    reason = "adjacent_key_brush"
                # 3. Quiet ghost/overtone bleed relative to stem peak
                elif sec_vel <= min_vel or sec_vel <= int(round(peak_vel * vel_ratio)):
                    reason = "stem_ghost_velocity"
                # 4. Ultra-short blip attached to a held note
                elif sec_dur <= max_blip_sec and peak_dur >= max(0.11, sec_dur * 2.0):
                    reason = "stem_ghost_blip"

                if reason and sec["id"] not in seen_ids:
                    seen_ids.add(sec["id"])
                    flagged.append(
                        {
                            "id": sec["id"],
                            "measure": m_num,
                            "hand": hand,
                            "pitch": sec_p,
                            "reason": reason,
                        }
                    )

    return flagged
