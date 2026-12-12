import sqlite3
from contextlib import closing
from datetime import datetime, timezone

DB_PATH = "app.db"


def connect():
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def now():
    return datetime.now(timezone.utc).isoformat()


def add_column_if_missing(conn, table, column, definition):
    # Adds a column to an existing table, so old databases keep working.
    columns = [row["name"] for row in conn.execute(f"PRAGMA table_info({table})")]
    if column not in columns:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def init_db():
    with closing(connect()) as conn, conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS sessions (
                thread_id TEXT PRIMARY KEY,
                topic TEXT NOT NULL,
                content_type TEXT NOT NULL,
                tone TEXT NOT NULL,
                audience TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS drafts (
                thread_id TEXT PRIMARY KEY,
                topic TEXT NOT NULL,
                content_type TEXT NOT NULL,
                tone TEXT NOT NULL,
                audience TEXT NOT NULL DEFAULT '',
                draft TEXT NOT NULL,
                approved_at TEXT NOT NULL
            );
        """)
        add_column_if_missing(conn, "sessions", "user_id", "INTEGER NOT NULL DEFAULT 0")
        add_column_if_missing(conn, "drafts", "user_id", "INTEGER NOT NULL DEFAULT 0")


def save_session(thread_id, user_id, topic, content_type, tone, audience):
    with closing(connect()) as conn, conn:
        conn.execute(
            "INSERT INTO sessions (thread_id, user_id, topic, content_type, tone, audience, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (thread_id, user_id, topic, content_type, tone, audience, now()),
        )


def session_owner(thread_id):
    with closing(connect()) as conn:
        row = conn.execute(
            "SELECT user_id FROM sessions WHERE thread_id = ?", (thread_id,)
        ).fetchone()
    return row["user_id"] if row else None


def approve_session(thread_id, draft):
    with closing(connect()) as conn, conn:
        row = conn.execute(
            "SELECT * FROM sessions WHERE thread_id = ?", (thread_id,)
        ).fetchone()
        if row is None:
            return
        conn.execute(
            "INSERT OR REPLACE INTO drafts "
            "(thread_id, user_id, topic, content_type, tone, audience, draft, approved_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (row["thread_id"], row["user_id"], row["topic"], row["content_type"],
             row["tone"], row["audience"], draft, now()),
        )


def list_drafts(user_id):
    with closing(connect()) as conn:
        rows = conn.execute(
            "SELECT * FROM drafts WHERE user_id = ? ORDER BY approved_at DESC LIMIT 50",
            (user_id,),
        ).fetchall()
    return [dict(r) for r in rows]


def delete_draft(thread_id, user_id):
    with closing(connect()) as conn, conn:
        conn.execute(
            "DELETE FROM drafts WHERE thread_id = ? AND user_id = ?", (thread_id, user_id)
        )
