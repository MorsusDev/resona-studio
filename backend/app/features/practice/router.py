"""Practice Journal, FSRS Scheduler, Sight-Reading Benchmark, and Real-Time Acoustic Score Follower."""

from __future__ import annotations

import json
from typing import Any, Dict, Optional

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

from app.core import db
from app.features.practice.follower import AcousticScoreFollower
from app.features.practice.fsrs import build_interleaved_plan, enrich_card_status, schedule_fsrs_review

router = APIRouter(prefix="/api/practice", tags=["practice"])
ws_router = APIRouter(tags=["follow"])


class PracticeLogRequest(BaseModel):
    song_id: str
    song_title: str
    duration_sec: float
    speed_pct: int = 100
    accuracy_pct: Optional[float] = None
    notes_hit: int = 0
    notes_total: int = 0


class FsrsReviewRequest(BaseModel):
    song_id: str
    song_title: Optional[str] = None
    section_id: str = ""
    section_label: str = "Full Piece"
    rating: int  # 1=Again, 2=Hard, 3=Good, 4=Easy
    start_sec: Optional[float] = None
    end_sec: Optional[float] = None


class SightReadingScoreRequest(BaseModel):
    score: int
    max_tier: int = 1
    excerpts_passed: int = 0
    avg_accuracy_pct: float = 0.0


@router.get("/stats")
def get_stats() -> Dict[str, Any]:
    return db.get_practice_stats()


@router.post("/sessions")
def record_session(payload: PracticeLogRequest) -> Dict[str, Any]:
    return db.log_practice_session(
        song_id=payload.song_id,
        song_title=payload.song_title,
        duration_sec=payload.duration_sec,
        speed_pct=payload.speed_pct,
        accuracy_pct=payload.accuracy_pct,
        notes_hit=payload.notes_hit,
        notes_total=payload.notes_total,
    )


@router.get("/fsrs/queue")
def get_fsrs_queue() -> Dict[str, Any]:
    raw_cards = db.list_fsrs_cards()
    enriched = [enrich_card_status(c) for c in raw_cards]
    enriched.sort(key=lambda c: (not c["is_due"], c["due_at"]))
    songs = db.list_songs()
    plan = build_interleaved_plan(enriched, songs, total_minutes=20)
    return {
        "due_count": sum(1 for c in enriched if c["is_due"]),
        "cards": enriched,
        "interleaved_plan": plan,
    }


@router.post("/fsrs/review")
def submit_fsrs_review(payload: FsrsReviewRequest) -> Dict[str, Any]:
    song = db.get_song(payload.song_id)
    title = payload.song_title or (song["title"] if song else "Untitled Piece")
    sec_id = (payload.section_id or "").strip()
    card_id = f"{payload.song_id}::{sec_id}"
    existing = db.get_fsrs_card(card_id)
    next_state = schedule_fsrs_review(existing, payload.rating)
    record = {
        "id": card_id,
        "song_id": payload.song_id,
        "song_title": title,
        "section_id": sec_id,
        "section_label": (payload.section_label or "Full Piece").strip() or "Full Piece",
        "start_sec": payload.start_sec if payload.start_sec is not None else (existing.get("start_sec") if existing else None),
        "end_sec": payload.end_sec if payload.end_sec is not None else (existing.get("end_sec") if existing else None),
        **{k: v for k, v in next_state.items() if k != "interval_days"},
    }
    db.upsert_fsrs_card(record)
    return {
        **enrich_card_status(record),
        "interval_days": next_state["interval_days"],
    }


@router.delete("/fsrs/{card_id:path}")
def remove_fsrs_card(card_id: str) -> Dict[str, Any]:
    ok = db.delete_fsrs_card(card_id)
    if not ok:
        raise HTTPException(status_code=404, detail="FSRS card not found")
    return {"deleted": True, "id": card_id}


@router.get("/sight-reading")
def get_sight_reading() -> Dict[str, Any]:
    return db.get_sight_reading_history()


@router.post("/sight-reading")
def record_sight_reading(payload: SightReadingScoreRequest) -> Dict[str, Any]:
    return db.log_sight_reading_score(
        score=max(100, min(1900, payload.score)),
        max_tier=max(1, min(20, payload.max_tier)),
        excerpts_passed=max(0, payload.excerpts_passed),
        avg_accuracy_pct=max(0.0, min(100.0, payload.avg_accuracy_pct)),
    )


@ws_router.websocket("/ws/follow/{song_id}")
async def websocket_score_follower(websocket: WebSocket, song_id: str) -> None:
    """Stream live 16 kHz Int16 mono PCM from an acoustic piano mic and emit live score position."""
    await websocket.accept()
    song = db.get_song(song_id)
    if song is None or not song.get("notes"):
        await websocket.send_json({"error": "Song not found or has no notes"})
        await websocket.close(code=4404)
        return

    try:
        sr = int(websocket.query_params.get("sr", "16000"))
        transpose = int(websocket.query_params.get("transpose", "0"))
        start_sec = float(websocket.query_params.get("start", "0.0"))
        a4_hz = float(websocket.query_params.get("a4_hz", "440.0"))
    except ValueError:
        sr, transpose, start_sec, a4_hz = 16000, 0, 0.0, 440.0

    follower = AcousticScoreFollower(
        song["notes"],
        song.get("measures", []),
        float(song.get("duration_sec", 30.0)),
        sample_rate=max(8000, min(48000, sr)),
        transpose=transpose,
        start_sec=start_sec,
        a4_hz=a4_hz,
    )
    await websocket.send_json({"ready": True, **follower.current_state()})

    try:
        while True:
            msg = await websocket.receive()
            if msg.get("type") == "websocket.disconnect":
                break
            raw_bytes = msg.get("bytes")
            if raw_bytes:
                state = follower.feed_pcm_int16(raw_bytes)
                if state is not None:
                    await websocket.send_json(state)
            elif msg.get("text"):
                try:
                    data = json.loads(msg["text"])
                except json.JSONDecodeError:
                    continue
                if isinstance(data, dict) and data.get("type") == "seek":
                    state = follower.seek(float(data.get("time_sec", 0.0)))
                    await websocket.send_json(state)
    except WebSocketDisconnect:
        pass
