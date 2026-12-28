import sqlite3
from datetime import datetime
from typing import List, Dict, Optional
from config import NOTES_DB_PATH


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(NOTES_DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with _connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                content TEXT NOT NULL,
                completed INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.commit()


def list_notes() -> List[Dict]:
    init_db()
    with _connect() as conn:
        rows = conn.execute(
            "SELECT id, content, completed, created_at FROM notes ORDER BY id DESC"
        ).fetchall()
    return [
        {
            "id": row["id"],
            "content": row["content"],
            "completed": bool(row["completed"]),
            "created_at": row["created_at"],
        }
        for row in rows
    ]


def add_note(content: str) -> Dict:
    init_db()
    clean = content.strip()
    now = datetime.now().isoformat(timespec="seconds")
    with _connect() as conn:
        cur = conn.execute(
            "INSERT INTO notes (content, completed, created_at) VALUES (?, 0, ?)",
            (clean, now),
        )
        conn.commit()
        note_id = cur.lastrowid
    return {"id": note_id, "content": clean, "completed": False, "created_at": now}


def toggle_note(note_id: int, completed: Optional[bool] = None) -> Optional[Dict]:
    init_db()
    with _connect() as conn:
        row = conn.execute(
            "SELECT id, content, completed, created_at FROM notes WHERE id = ?",
            (note_id,),
        ).fetchone()
        if not row:
            return None
        new_val = (0 if row["completed"] else 1) if completed is None else (1 if completed else 0)
        conn.execute("UPDATE notes SET completed = ? WHERE id = ?", (new_val, note_id))
        conn.commit()
        return {
            "id": row["id"],
            "content": row["content"],
            "completed": bool(new_val),
            "created_at": row["created_at"],
        }


def delete_note(note_id: int) -> bool:
    init_db()
    with _connect() as conn:
        cur = conn.execute("DELETE FROM notes WHERE id = ?", (note_id,))
        conn.commit()
        return cur.rowcount > 0


def clear_notes() -> int:
    init_db()
    with _connect() as conn:
        cur = conn.execute("DELETE FROM notes")
        conn.commit()
        return cur.rowcount
