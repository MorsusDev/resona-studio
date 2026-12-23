"""Clean-room FSRS-4.5 Spaced Repetition Scheduler for Piano Repertoire & Sections.

Tracks memory stability (days), difficulty (1..10), reps, and lapses per piece or
bookmarked passage, computes current retrievability R(t), and generates interleaved
practice plans that mix due repertoire spots with sight-reading and technique.
"""

from __future__ import annotations

import math
import time
from typing import Any, Dict, List

# Standard FSRS-4.5 default weights (open algorithm, MIT-compatible clean-room implementation)
_W = (
    0.4072, 1.1829, 3.1262, 15.4722,  # initial stability for ratings 1..4
    7.2102, 0.5316, 1.0651, 0.0234,   # difficulty init & mean reversion
    1.616, 0.1544, 1.0824,            # recall stability growth
    1.9813, 0.0953, 0.2975, 2.2042,   # forget stability
    0.2407, 2.9466,                   # hard penalty & easy bonus
)
_DECAY = -0.5
_FACTOR = 19.0 / 81.0  # ensures R(S, S) = 0.90
_TARGET_RETENTION = 0.90


def retrievability(elapsed_days: float, stability: float) -> float:
    """Probability of clean recall after `elapsed_days` given `stability` (in days)."""
    if stability <= 0.01:
        return 0.0
    if elapsed_days <= 0.0:
        return 1.0
    return float((1.0 + _FACTOR * (elapsed_days / stability)) ** _DECAY)


def next_interval_days(stability: float, target_retention: float = _TARGET_RETENTION) -> float:
    """Compute interval (in days) where retrievability drops to `target_retention`."""
    iv = (stability / _FACTOR) * (target_retention ** (1.0 / _DECAY) - 1.0)
    return max(0.25, min(365.0, float(iv)))


def schedule_fsrs_review(
    card: Dict[str, Any] | None,
    rating: int,
    now_ts: float | None = None,
) -> Dict[str, Any]:
    """Advance an FSRS card given rating 1 (Again), 2 (Hard), 3 (Good), or 4 (Easy)."""
    now = float(now_ts if now_ts is not None else time.time())
    g = max(1, min(4, int(rating)))

    if card is None or int(card.get("reps", 0)) == 0:
        stability = _W[g - 1]
        difficulty = max(1.0, min(10.0, _W[4] - math.exp(_W[5] * (g - 1)) + 1.0))
        reps = 1
        lapses = 1 if g == 1 else 0
        state = "relearning" if g == 1 else "review"
    else:
        prev_s = max(0.1, float(card.get("stability", 1.0)))
        prev_d = max(1.0, min(10.0, float(card.get("difficulty", 5.0))))
        last_rev = float(card.get("last_review_at") or now)
        elapsed_days = max(0.0, (now - last_rev) / 86400.0)
        r = retrievability(elapsed_days, prev_s)

        # Update difficulty with mean reversion toward D0(3)
        d0_good = _W[4] - math.exp(_W[5] * 2.0) + 1.0
        next_d = prev_d - _W[6] * (g - 3)
        difficulty = max(1.0, min(10.0, _W[7] * d0_good + (1.0 - _W[7]) * next_d))

        reps = int(card.get("reps", 0)) + 1
        lapses = int(card.get("lapses", 0))

        if g == 1:
            # Lapse / forgot passage -> shrink stability
            lapses += 1
            stability = (
                _W[11]
                * (difficulty ** (-_W[12]))
                * (((prev_s + 1.0) ** _W[13]) - 1.0)
                * math.exp(_W[14] * (1.0 - r))
            )
            stability = max(0.15, min(prev_s, stability))
            state = "relearning"
        else:
            hard_pen = _W[15] if g == 2 else 1.0
            easy_bon = _W[16] if g == 4 else 1.0
            gain = (
                math.exp(_W[8])
                * (11.0 - difficulty)
                * (prev_s ** (-_W[9]))
                * (math.exp(_W[10] * (1.0 - r)) - 1.0)
                * hard_pen
                * easy_bon
            )
            stability = max(0.25, prev_s * (1.0 + gain))
            state = "review"

    interval_d = 0.08 if g == 1 else next_interval_days(stability)
    due_at = now + interval_d * 86400.0

    return {
        "stability": round(float(stability), 3),
        "difficulty": round(float(difficulty), 3),
        "reps": reps,
        "lapses": lapses,
        "state": state,
        "last_review_at": now,
        "due_at": due_at,
        "interval_days": round(float(interval_d), 2),
    }


def enrich_card_status(card: Dict[str, Any], now_ts: float | None = None) -> Dict[str, Any]:
    """Attach live retrievability % and due status to a stored FSRS card row."""
    now = float(now_ts if now_ts is not None else time.time())
    last_rev = float(card.get("last_review_at") or now)
    elapsed_days = max(0.0, (now - last_rev) / 86400.0)
    r = retrievability(elapsed_days, float(card.get("stability", 0.5)))
    due_at = float(card.get("due_at") or now)
    due_in_hours = round((due_at - now) / 3600.0, 1)
    return {
        **card,
        "retrievability_pct": round(r * 100.0, 1),
        "is_due": due_at <= now,
        "due_in_hours": due_in_hours,
    }


def build_interleaved_plan(
    cards: List[Dict[str, Any]],
    songs: List[Dict[str, Any]],
    total_minutes: int = 20,
) -> List[Dict[str, Any]]:
    """Generate a conservatory interleaved practice block (~20 min) mixing due spots,
    sight-reading, technique, and a spaced return to the hardest due passage."""
    due_sorted = sorted(cards, key=lambda c: (not c["is_due"], c["retrievability_pct"], c["due_at"]))
    top_a = due_sorted[0] if len(due_sorted) >= 1 else None
    top_b = due_sorted[1] if len(due_sorted) >= 2 else None

    if top_a is None and songs:
        s0 = songs[0]
        top_a = {
            "song_id": s0["id"],
            "song_title": s0["title"],
            "section_id": "",
            "section_label": "Opening Section",
            "start_sec": 0.0,
            "end_sec": min(20.0, float(s0.get("duration_sec", 20.0))),
        }

    plan: List[Dict[str, Any]] = []
    scale = max(0.5, total_minutes / 20.0)

    if top_a:
        plan.append(
            {
                "kind": "repertoire",
                "title": f"{top_a['song_title']} — {top_a['section_label']}",
                "subtitle": "Slow deliberate pass + backwards chaining on toughest bar",
                "minutes": max(2, round(4 * scale)),
                "song_id": top_a["song_id"],
                "start_sec": top_a.get("start_sec"),
                "end_sec": top_a.get("end_sec"),
            }
        )

    plan.append(
        {
            "kind": "sight_reading",
            "title": "Adaptive Sight-Reading Benchmark",
            "subtitle": "20s silent scan, strict tempo, never stop",
            "minutes": max(2, round(4 * scale)),
        }
    )

    if top_b:
        plan.append(
            {
                "kind": "repertoire",
                "title": f"{top_b['song_title']} — {top_b['section_label']}",
                "subtitle": "Hands-separate polish & expressive voicing",
                "minutes": max(2, round(4 * scale)),
                "song_id": top_b["song_id"],
                "start_sec": top_b.get("start_sec"),
                "end_sec": top_b.get("end_sec"),
            }
        )
    else:
        plan.append(
            {
                "kind": "technique",
                "title": "Scales & Arpeggios (Rhythmic Variation)",
                "subtitle": "2-octave scale in Long-Short & Short-Long dotted rhythm",
                "minutes": max(2, round(4 * scale)),
            }
        )

    plan.append(
        {
            "kind": "ear",
            "title": "Ear Training (Intervals & Chords)",
            "subtitle": "5–8 quick recognition prompts",
            "minutes": max(2, round(3 * scale)),
        }
    )

    if top_a:
        plan.append(
            {
                "kind": "recall",
                "title": f"Spaced Return: {top_a['song_title']} — {top_a['section_label']}",
                "subtitle": "Cold recall test after interleaving (Spotlight mode)",
                "minutes": max(2, round(5 * scale)),
                "song_id": top_a["song_id"],
                "start_sec": top_a.get("start_sec"),
                "end_sec": top_a.get("end_sec"),
            }
        )

    return plan
