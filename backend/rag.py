import json
import math
import os
import uuid
from contextlib import closing
from datetime import datetime, timezone
from dotenv import load_dotenv
from langchain_google_genai import GoogleGenerativeAIEmbeddings
from db import connect, add_column_if_missing

load_dotenv()

EMBED_MODEL = os.getenv("EMBED_MODEL", "models/gemini-embedding-001")
_embedder = None


def embedder():
    global _embedder
    if _embedder is None:
        _embedder = GoogleGenerativeAIEmbeddings(model=EMBED_MODEL)
    return _embedder


def now():
    return datetime.now(timezone.utc).isoformat()


def init_brand_tables():
    with closing(connect()) as conn, conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS brand_docs (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                created_at TEXT NOT NULL,
                user_id INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS brand_chunks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                doc_id TEXT NOT NULL,
                text TEXT NOT NULL,
                embedding TEXT NOT NULL
            );
        """)
        add_column_if_missing(conn, "brand_docs", "user_id", "INTEGER NOT NULL DEFAULT 0")


def chunk_text(text, size=700, overlap=120):
    text = text.strip()
    chunks, start = [], 0
    while start < len(text):
        end = min(start + size, len(text))
        piece = text[start:end].strip()
        if piece:
            chunks.append(piece)
        if end == len(text):
            break
        start = end - overlap
    return chunks


def add_document(user_id, name, text):
    chunks = chunk_text(text)
    if not chunks:
        raise ValueError("The file has no readable text.")
    vectors = embedder().embed_documents(chunks)
    doc_id = str(uuid.uuid4())
    with closing(connect()) as conn, conn:
        conn.execute(
            "INSERT INTO brand_docs (id, name, created_at, user_id) VALUES (?, ?, ?, ?)",
            (doc_id, name, now(), user_id),
        )
        conn.executemany(
            "INSERT INTO brand_chunks (doc_id, text, embedding) VALUES (?, ?, ?)",
            [(doc_id, c, json.dumps(v)) for c, v in zip(chunks, vectors)],
        )
    return {"id": doc_id, "name": name, "chunks": len(chunks)}


def list_documents(user_id):
    with closing(connect()) as conn:
        rows = conn.execute("""
            SELECT d.id, d.name, d.created_at, COUNT(c.id) AS chunks
            FROM brand_docs d
            LEFT JOIN brand_chunks c ON c.doc_id = d.id
            WHERE d.user_id = ?
            GROUP BY d.id
            ORDER BY d.created_at DESC
        """, (user_id,)).fetchall()
    return [dict(r) for r in rows]


def get_document_text(doc_id, user_id):
    with closing(connect()) as conn:
        doc = conn.execute(
            "SELECT name FROM brand_docs WHERE id = ? AND user_id = ?", (doc_id, user_id)
        ).fetchone()
        if doc is None:
            return None
        rows = conn.execute(
            "SELECT text FROM brand_chunks WHERE doc_id = ? ORDER BY id", (doc_id,)
        ).fetchall()
    return {"name": doc["name"], "text": "\n\n".join(r["text"] for r in rows)}


def delete_document(doc_id, user_id):
    with closing(connect()) as conn, conn:
        owned = conn.execute(
            "SELECT 1 FROM brand_docs WHERE id = ? AND user_id = ?", (doc_id, user_id)
        ).fetchone()
        if owned:
            conn.execute("DELETE FROM brand_chunks WHERE doc_id = ?", (doc_id,))
            conn.execute("DELETE FROM brand_docs WHERE id = ?", (doc_id,))


def cosine(a, b):
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def retrieve(query, user_id, k=4):
    with closing(connect()) as conn:
        rows = conn.execute("""
            SELECT c.text, c.embedding, d.name
            FROM brand_chunks c
            JOIN brand_docs d ON d.id = c.doc_id
            WHERE d.user_id = ?
        """, (user_id,)).fetchall()
    if not rows:
        return []
    query_vector = embedder().embed_query(query)
    scored = [
        (cosine(query_vector, json.loads(r["embedding"])), r["name"], r["text"])
        for r in rows
    ]
    scored.sort(key=lambda item: item[0], reverse=True)
    return [
        {"source": name, "text": text, "score": round(score, 3)}
        for score, name, text in scored[:k]
    ]
