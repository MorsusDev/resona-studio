"""SQLite local song library for Resona Studio."""

from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from app.core.config import DB_PATH, ensure_data_dirs


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA cache_size=-32000")
    return conn


def init_db() -> None:
    ensure_data_dirs()
    with _connect() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS songs (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_at REAL NOT NULL,
                duration_sec REAL NOT NULL,
                bpm REAL NOT NULL,
                key_signature TEXT NOT NULL,
                time_signature TEXT NOT NULL,
                note_count INTEGER NOT NULL,
                has_audio INTEGER NOT NULL DEFAULT 0,
                audio_path TEXT,
                favorite INTEGER NOT NULL DEFAULT 0,
                settings_json TEXT NOT NULL,
                notes_json TEXT NOT NULL,
                pedals_json TEXT NOT NULL,
                measures_json TEXT NOT NULL,
                waveform_json TEXT NOT NULL,
                musicxml_path TEXT NOT NULL,
                bookmarks_json TEXT NOT NULL DEFAULT '[]',
                mastery_json TEXT NOT NULL DEFAULT '{}',
                beat_grid_json TEXT NOT NULL DEFAULT '{}',
                piano_stem_path TEXT,
                annotations_json TEXT NOT NULL DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'learning',
                tags_json TEXT NOT NULL DEFAULT '[]'
            )
            """
        )
        # Safe additive schema migration for existing SQLite databases
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(songs)").fetchall()}
        if "bookmarks_json" not in cols:
            conn.execute("ALTER TABLE songs ADD COLUMN bookmarks_json TEXT NOT NULL DEFAULT '[]'")
        if "mastery_json" not in cols:
            conn.execute("ALTER TABLE songs ADD COLUMN mastery_json TEXT NOT NULL DEFAULT '{}'")
        if "beat_grid_json" not in cols:
            conn.execute("ALTER TABLE songs ADD COLUMN beat_grid_json TEXT NOT NULL DEFAULT '{}'")
        if "piano_stem_path" not in cols:
            conn.execute("ALTER TABLE songs ADD COLUMN piano_stem_path TEXT")
        if "annotations_json" not in cols:
            conn.execute("ALTER TABLE songs ADD COLUMN annotations_json TEXT NOT NULL DEFAULT '[]'")
        if "status" not in cols:
            conn.execute("ALTER TABLE songs ADD COLUMN status TEXT NOT NULL DEFAULT 'learning'")
        if "tags_json" not in cols:
            conn.execute("ALTER TABLE songs ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS practice_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                song_id TEXT NOT NULL,
                song_title TEXT NOT NULL,
                created_at REAL NOT NULL,
                duration_sec REAL NOT NULL,
                speed_pct INTEGER NOT NULL DEFAULT 100,
                accuracy_pct REAL,
                notes_hit INTEGER NOT NULL DEFAULT 0,
                notes_total INTEGER NOT NULL DEFAULT 0
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS fsrs_cards (
                id TEXT PRIMARY KEY,
                song_id TEXT NOT NULL,
                song_title TEXT NOT NULL,
                section_id TEXT NOT NULL DEFAULT '',
                section_label TEXT NOT NULL DEFAULT 'Full Piece',
                start_sec REAL,
                end_sec REAL,
                stability REAL NOT NULL DEFAULT 0.5,
                difficulty REAL NOT NULL DEFAULT 5.0,
                reps INTEGER NOT NULL DEFAULT 0,
                lapses INTEGER NOT NULL DEFAULT 0,
                state TEXT NOT NULL DEFAULT 'new',
                last_review_at REAL NOT NULL DEFAULT 0,
                due_at REAL NOT NULL DEFAULT 0
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS sight_reading_scores (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at REAL NOT NULL,
                score INTEGER NOT NULL,
                max_tier INTEGER NOT NULL DEFAULT 1,
                excerpts_passed INTEGER NOT NULL DEFAULT 0,
                avg_accuracy_pct REAL NOT NULL DEFAULT 0
            )
            """
        )
        conn.commit()


def save_song(song: Dict[str, Any]) -> None:
    with _connect() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO songs (
                id, title, created_at, duration_sec, bpm, key_signature,
                time_signature, note_count, has_audio, audio_path, favorite,
                settings_json, notes_json, pedals_json, measures_json,
                waveform_json, musicxml_path, bookmarks_json, mastery_json,
                beat_grid_json, piano_stem_path, annotations_json, status, tags_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                song["id"],
                song["title"],
                float(song.get("created_at", time.time())),
                float(song["duration_sec"]),
                float(song["bpm"]),
                song["key_signature"],
                song["time_signature"],
                int(song["note_count"]),
                int(bool(song.get("has_audio", False))),
                song.get("audio_path"),
                int(bool(song.get("favorite", False))),
                json.dumps(song.get("settings", {})),
                json.dumps(song["notes"]),
                json.dumps(song.get("pedals", [])),
                json.dumps(song.get("measures", [])),
                json.dumps(song.get("waveform", [])),
                str(song["musicxml_path"]),
                json.dumps(song.get("bookmarks", [])),
                json.dumps(song.get("mastery", {})),
                json.dumps(song.get("beat_grid") or {}),
                song.get("piano_stem_path"),
                json.dumps(song.get("annotations", [])),
                str(song.get("status") or "learning"),
                json.dumps(song.get("tags", [])),
            ),
        )
        conn.commit()


def list_songs() -> List[Dict[str, Any]]:
    with _connect() as conn:
        rows = conn.execute(
            """
            SELECT id, title, created_at, duration_sec, bpm, key_signature,
                   time_signature, note_count, has_audio, favorite,
                   piano_stem_path, status, tags_json
            FROM songs
            ORDER BY favorite DESC, created_at DESC
            """
        ).fetchall()
    return [
        {
            "id": r["id"],
            "title": r["title"],
            "created_at": r["created_at"],
            "duration_sec": r["duration_sec"],
            "bpm": r["bpm"],
            "key_signature": r["key_signature"],
            "time_signature": r["time_signature"],
            "note_count": r["note_count"],
            "has_audio": bool(r["has_audio"]),
            "has_piano_stem": bool(r["piano_stem_path"]),
            "favorite": bool(r["favorite"]),
            "status": r["status"] or "learning",
            "tags": json.loads(r["tags_json"]) if r["tags_json"] else [],
        }
        for r in rows
    ]


def get_song(song_id: str) -> Optional[Dict[str, Any]]:
    with _connect() as conn:
        r = conn.execute("SELECT * FROM songs WHERE id = ?", (song_id,)).fetchone()
    if r is None:
        return None
    xml_path = Path(r["musicxml_path"])
    musicxml = xml_path.read_text(encoding="utf-8") if xml_path.exists() else ""
    keys = set(r.keys())
    raw_bg = json.loads(r["beat_grid_json"]) if ("beat_grid_json" in keys and r["beat_grid_json"]) else {}
    piano_stem_path = r["piano_stem_path"] if "piano_stem_path" in keys else None
    return {
        "id": r["id"],
        "title": r["title"],
        "created_at": r["created_at"],
        "duration_sec": r["duration_sec"],
        "bpm": r["bpm"],
        "key_signature": r["key_signature"],
        "time_signature": r["time_signature"],
        "note_count": r["note_count"],
        "has_audio": bool(r["has_audio"]),
        "has_piano_stem": bool(piano_stem_path),
        "audio_path": r["audio_path"],
        "piano_stem_path": piano_stem_path,
        "favorite": bool(r["favorite"]),
        "status": (r["status"] if "status" in keys and r["status"] else "learning"),
        "tags": json.loads(r["tags_json"]) if ("tags_json" in keys and r["tags_json"]) else [],
        "settings": json.loads(r["settings_json"]),
        "notes": json.loads(r["notes_json"]),
        "pedals": json.loads(r["pedals_json"]),
        "measures": json.loads(r["measures_json"]),
        "waveform": json.loads(r["waveform_json"]),
        "bookmarks": json.loads(r["bookmarks_json"]) if "bookmarks_json" in keys else [],
        "mastery": json.loads(r["mastery_json"]) if "mastery_json" in keys else {},
        "beat_grid": raw_bg if raw_bg else None,
        "annotations": json.loads(r["annotations_json"]) if ("annotations_json" in keys and r["annotations_json"]) else [],
        "musicxml": musicxml,
        "musicxml_path": r["musicxml_path"],
    }


def update_bookmarks(song_id: str, bookmarks: List[Dict[str, Any]]) -> bool:
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE songs SET bookmarks_json = ? WHERE id = ?",
            (json.dumps(bookmarks), song_id),
        )
        conn.commit()
        return cur.rowcount > 0


def update_mastery(song_id: str, mastery: Dict[str, float]) -> bool:
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE songs SET mastery_json = ? WHERE id = ?",
            (json.dumps(mastery), song_id),
        )
        conn.commit()
        return cur.rowcount > 0


def update_annotations(song_id: str, annotations: List[Dict[str, Any]]) -> bool:
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE songs SET annotations_json = ? WHERE id = ?",
            (json.dumps(annotations), song_id),
        )
        conn.commit()
        return cur.rowcount > 0


def update_song_meta(
    song_id: str,
    *,
    status: Optional[str] = None,
    tags: Optional[List[str]] = None,
) -> Optional[Dict[str, Any]]:
    with _connect() as conn:
        row = conn.execute("SELECT status, tags_json FROM songs WHERE id = ?", (song_id,)).fetchone()
        if row is None:
            return None
        next_status = status if status is not None else (row["status"] or "learning")
        next_tags = tags if tags is not None else json.loads(row["tags_json"] or "[]")
        conn.execute(
            "UPDATE songs SET status = ?, tags_json = ? WHERE id = ?",
            (next_status, json.dumps(next_tags), song_id),
        )
        conn.commit()
        return {"id": song_id, "status": next_status, "tags": next_tags}


def toggle_favorite(song_id: str) -> Optional[bool]:
    with _connect() as conn:
        r = conn.execute("SELECT favorite FROM songs WHERE id = ?", (song_id,)).fetchone()
        if r is None:
            return None
        new_val = 0 if r["favorite"] else 1
        conn.execute("UPDATE songs SET favorite = ? WHERE id = ?", (new_val, song_id))
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS practice_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                song_id TEXT NOT NULL,
                song_title TEXT NOT NULL,
                created_at REAL NOT NULL,
                duration_sec REAL NOT NULL,
                speed_pct INTEGER NOT NULL DEFAULT 100,
                accuracy_pct REAL,
                notes_hit INTEGER NOT NULL DEFAULT 0,
                notes_total INTEGER NOT NULL DEFAULT 0
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS fsrs_cards (
                id TEXT PRIMARY KEY,
                song_id TEXT NOT NULL,
                song_title TEXT NOT NULL,
                section_id TEXT NOT NULL DEFAULT '',
                section_label TEXT NOT NULL DEFAULT 'Full Piece',
                start_sec REAL,
                end_sec REAL,
                stability REAL NOT NULL DEFAULT 0.5,
                difficulty REAL NOT NULL DEFAULT 5.0,
                reps INTEGER NOT NULL DEFAULT 0,
                lapses INTEGER NOT NULL DEFAULT 0,
                state TEXT NOT NULL DEFAULT 'new',
                last_review_at REAL NOT NULL DEFAULT 0,
                due_at REAL NOT NULL DEFAULT 0
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS sight_reading_scores (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at REAL NOT NULL,
                score INTEGER NOT NULL,
                max_tier INTEGER NOT NULL DEFAULT 1,
                excerpts_passed INTEGER NOT NULL DEFAULT 0,
                avg_accuracy_pct REAL NOT NULL DEFAULT 0
            )
            """
        )
        conn.commit()
        return bool(new_val)


def delete_song(song_id: str) -> bool:
    song = get_song(song_id)
    if song is None:
        return False
    with _connect() as conn:
        conn.execute("DELETE FROM songs WHERE id = ?", (song_id,))
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS practice_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                song_id TEXT NOT NULL,
                song_title TEXT NOT NULL,
                created_at REAL NOT NULL,
                duration_sec REAL NOT NULL,
                speed_pct INTEGER NOT NULL DEFAULT 100,
                accuracy_pct REAL,
                notes_hit INTEGER NOT NULL DEFAULT 0,
                notes_total INTEGER NOT NULL DEFAULT 0
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS fsrs_cards (
                id TEXT PRIMARY KEY,
                song_id TEXT NOT NULL,
                song_title TEXT NOT NULL,
                section_id TEXT NOT NULL DEFAULT '',
                section_label TEXT NOT NULL DEFAULT 'Full Piece',
                start_sec REAL,
                end_sec REAL,
                stability REAL NOT NULL DEFAULT 0.5,
                difficulty REAL NOT NULL DEFAULT 5.0,
                reps INTEGER NOT NULL DEFAULT 0,
                lapses INTEGER NOT NULL DEFAULT 0,
                state TEXT NOT NULL DEFAULT 'new',
                last_review_at REAL NOT NULL DEFAULT 0,
                due_at REAL NOT NULL DEFAULT 0
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS sight_reading_scores (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at REAL NOT NULL,
                score INTEGER NOT NULL,
                max_tier INTEGER NOT NULL DEFAULT 1,
                excerpts_passed INTEGER NOT NULL DEFAULT 0,
                avg_accuracy_pct REAL NOT NULL DEFAULT 0
            )
            """
        )
        conn.commit()
    for p_str in (song.get("audio_path"), song.get("piano_stem_path"), song.get("musicxml_path")):
        if p_str:
            Path(p_str).unlink(missing_ok=True)
    return True


def log_practice_session(
    song_id: str,
    song_title: str,
    duration_sec: float,
    speed_pct: int = 100,
    accuracy_pct: Optional[float] = None,
    notes_hit: int = 0,
    notes_total: int = 0,
) -> Dict[str, Any]:
    now = time.time()
    with _connect() as conn:
        cur = conn.execute(
            """
            INSERT INTO practice_sessions (
                song_id, song_title, created_at, duration_sec, speed_pct,
                accuracy_pct, notes_hit, notes_total
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (song_id, song_title, now, float(duration_sec), int(speed_pct), accuracy_pct, int(notes_hit), int(notes_total)),
        )
        conn.commit()
        return {"id": cur.lastrowid, "created_at": now}


def get_practice_stats() -> Dict[str, Any]:
    with _connect() as conn:
        rows = conn.execute(
            """
            SELECT id, song_id, song_title, created_at, duration_sec, speed_pct,
                   accuracy_pct, notes_hit, notes_total
            FROM practice_sessions
            ORDER BY created_at DESC
            LIMIT 40
            """
        ).fetchall()
        totals = conn.execute(
            """
            SELECT COALESCE(SUM(duration_sec), 0) AS total_sec,
                   COUNT(*) AS session_count,
                   MAX(accuracy_pct) AS best_accuracy
            FROM practice_sessions
            """
        ).fetchone()

    # Compute consecutive-day practice streak from distinct local dates
    days = sorted({time.strftime("%Y-%m-%d", time.localtime(r["created_at"])) for r in rows}, reverse=True)
    streak = 0
    if days:
        today_ts = time.time()
        for offset in range(len(days) + 1):
            d_str = time.strftime("%Y-%m-%d", time.localtime(today_ts - offset * 86400))
            if d_str in days:
                streak += 1
            elif offset == 0:
                continue  # Allow streak to still count if practiced yesterday
            else:
                break

    return {
        "total_minutes": round(float(totals["total_sec"]) / 60.0, 1),
        "session_count": int(totals["session_count"]),
        "best_accuracy": round(float(totals["best_accuracy"]), 1) if totals["best_accuracy"] is not None else None,
        "streak_days": streak,
        "recent": [dict(r) for r in rows[:15]],
    }


def get_fsrs_card(card_id: str) -> Optional[Dict[str, Any]]:
    with _connect() as conn:
        row = conn.execute("SELECT * FROM fsrs_cards WHERE id = ?", (card_id,)).fetchone()
    return dict(row) if row is not None else None


def list_fsrs_cards() -> List[Dict[str, Any]]:
    with _connect() as conn:
        rows = conn.execute(
            """
            SELECT * FROM fsrs_cards
            ORDER BY due_at ASC
            """
        ).fetchall()
    return [dict(r) for r in rows]


def upsert_fsrs_card(card: Dict[str, Any]) -> Dict[str, Any]:
    with _connect() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO fsrs_cards (
                id, song_id, song_title, section_id, section_label,
                start_sec, end_sec, stability, difficulty, reps,
                lapses, state, last_review_at, due_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                card["id"],
                card["song_id"],
                card["song_title"],
                card.get("section_id", ""),
                card.get("section_label", "Full Piece"),
                card.get("start_sec"),
                card.get("end_sec"),
                float(card["stability"]),
                float(card["difficulty"]),
                int(card["reps"]),
                int(card["lapses"]),
                str(card["state"]),
                float(card["last_review_at"]),
                float(card["due_at"]),
            ),
        )
        conn.commit()
    return card


def delete_fsrs_card(card_id: str) -> bool:
    with _connect() as conn:
        cur = conn.execute("DELETE FROM fsrs_cards WHERE id = ?", (card_id,))
        conn.commit()
        return cur.rowcount > 0


def log_sight_reading_score(
    score: int,
    max_tier: int,
    excerpts_passed: int,
    avg_accuracy_pct: float,
) -> Dict[str, Any]:
    now = time.time()
    with _connect() as conn:
        cur = conn.execute(
            """
            INSERT INTO sight_reading_scores (
                created_at, score, max_tier, excerpts_passed, avg_accuracy_pct
            ) VALUES (?, ?, ?, ?, ?)
            """,
            (now, int(score), int(max_tier), int(excerpts_passed), float(avg_accuracy_pct)),
        )
        conn.commit()
        return {
            "id": cur.lastrowid,
            "created_at": now,
            "score": int(score),
            "max_tier": int(max_tier),
            "excerpts_passed": int(excerpts_passed),
            "avg_accuracy_pct": round(float(avg_accuracy_pct), 1),
        }


def get_sight_reading_history(limit: int = 30) -> Dict[str, Any]:
    with _connect() as conn:
        rows = conn.execute(
            """
            SELECT id, created_at, score, max_tier, excerpts_passed, avg_accuracy_pct
            FROM sight_reading_scores
            ORDER BY created_at DESC
            LIMIT ?
            """,
            (int(limit),),
        ).fetchall()
    items = [dict(r) for r in reversed(rows)]
    best = max((int(x["score"]) for x in items), default=None)
    latest = int(items[-1]["score"]) if items else None
    return {
        "best_score": best,
        "latest_score": latest,
        "attempt_count": len(items),
        "history": items,
    }
