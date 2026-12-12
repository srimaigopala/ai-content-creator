import json
import uuid
from typing import Literal

from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from auth import init_auth_tables, create_user, authenticate, create_token, user_for_token
from graph import graph
from db import init_db, save_session, approve_session, list_drafts, delete_draft, session_owner
from rag import (init_brand_tables, add_document, list_documents, delete_document,
                 retrieve, get_document_text)

init_db()
init_brand_tables()
init_auth_tables()

app = FastAPI(title="AI Content Creator")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class GenerateRequest(BaseModel):
    prompt: str
    content_type: Literal["blog", "linkedin", "marketing"] = "blog"
    tone: Literal["Professional", "Conversational", "Persuasive", "Technical"] = "Professional"
    audience: str = ""
    use_brand: bool = True


class ReviewRequest(BaseModel):
    action: Literal["approve", "revise"]
    feedback: str = ""
    draft: str = ""


class AuthRequest(BaseModel):
    email: str
    password: str


def current_user(authorization: str | None = Header(default=None)) -> dict:
    user = user_for_token((authorization or "").removeprefix("Bearer ").strip())
    if user is None:
        raise HTTPException(401, "Please sign in.")
    return user


def owned_session(thread_id: str, user: dict) -> None:
    # Hides other users' sessions by answering "not found".
    if session_owner(thread_id) != user["id"]:
        raise HTTPException(404, "Session not found.")


def brand_sources(req: GenerateRequest, user_id: int) -> list:
    if not req.use_brand:
        return []
    return retrieve(req.prompt, user_id, k=4)


def build_brief(req: GenerateRequest, sources: list) -> str:
    brief = f"{req.prompt.strip()}\n\nTone: {req.tone}."
    if req.audience.strip():
        brief += f" Audience: {req.audience.strip()}."
    if sources:
        rules = "\n".join(f"- {s['text']}" for s in sources)
        brief += f"\n\nBrand guidelines to follow strictly:\n{rules}"
    return brief


def new_session(req: GenerateRequest, user_id: int) -> str:
    thread_id = str(uuid.uuid4())
    save_session(thread_id, user_id, req.prompt.strip(), req.content_type,
                 req.tone, req.audience.strip())
    return thread_id


def config_for(thread_id: str) -> dict:
    return {"configurable": {"thread_id": thread_id}}


def snapshot(thread_id: str) -> dict:
    state = graph.get_state(config_for(thread_id))
    return {
        "thread_id": thread_id,
        "draft": state.values.get("draft", ""),
        "approved": state.values.get("approved", False),
        "done": not state.next,
        "scores": state.values.get("scores", {}),
    }


def event_line(payload: dict) -> str:
    return json.dumps(payload, default=str) + "\n"


def stream_events(run_input, thread_id: str, sources=None):
    """Run the graph and yield one JSON line per agent step."""
    yield event_line({"type": "started", "thread_id": thread_id})
    if sources:
        yield event_line({"type": "sources", "chunks": sources})
    try:
        for update in graph.stream(run_input, config_for(thread_id), stream_mode="updates"):
            for node, values in update.items():
                if node.startswith("__"):
                    continue
                event = {"type": "stage", "node": node}
                if node == "reviewer":
                    event["approved"] = values.get("approved", False)
                    event["feedback"] = values.get("review_feedback", "")
                yield event_line(event)
        yield event_line({"type": "done", **snapshot(thread_id)})
    except Exception as exc:
        yield event_line({"type": "error", "message": str(exc)})


@app.post("/auth/signup")
def signup(req: AuthRequest):
    email = req.email.strip().lower()
    if "@" not in email or len(req.password) < 8:
        raise HTTPException(400, "Enter a valid email and a password of at least 8 characters.")
    try:
        user = create_user(email, req.password)
    except ValueError:
        raise HTTPException(409, "An account with this email already exists.")
    return {"token": create_token(user["id"]), "email": user["email"]}


@app.post("/auth/login")
def login(req: AuthRequest):
    user = authenticate(req.email.strip().lower(), req.password)
    if user is None:
        raise HTTPException(401, "Wrong email or password.")
    return {"token": create_token(user["id"]), "email": user["email"]}


@app.get("/auth/me")
def me(user: dict = Depends(current_user)):
    return {"email": user["email"]}


@app.post("/generate")
def generate(req: GenerateRequest, user: dict = Depends(current_user)):
    sources = brand_sources(req, user["id"])
    thread_id = new_session(req, user["id"])
    graph.invoke(
        {"prompt": build_brief(req, sources), "content_type": req.content_type, "revisions": 0},
        config_for(thread_id),
    )
    result = snapshot(thread_id)
    result["sources"] = sources
    return result


@app.post("/generate/stream")
def generate_stream(req: GenerateRequest, user: dict = Depends(current_user)):
    sources = brand_sources(req, user["id"])
    thread_id = new_session(req, user["id"])
    run_input = {
        "prompt": build_brief(req, sources),
        "content_type": req.content_type,
        "revisions": 0,
    }
    return StreamingResponse(
        stream_events(run_input, thread_id, sources),
        media_type="application/x-ndjson",
    )


@app.get("/session/{thread_id}")
def get_session(thread_id: str, user: dict = Depends(current_user)):
    owned_session(thread_id, user)
    return snapshot(thread_id)


@app.post("/session/{thread_id}/review")
def review(thread_id: str, req: ReviewRequest, user: dict = Depends(current_user)):
    owned_session(thread_id, user)
    state = graph.get_state(config_for(thread_id))
    if not state.next:
        raise HTTPException(400, "This session is already finished.")

    if req.action == "approve":
        values = {"human_feedback": ""}
        if req.draft.strip():
            values["draft"] = req.draft
        graph.update_state(config_for(thread_id), values, as_node="human_review")
    else:
        if not req.feedback.strip():
            raise HTTPException(400, "Feedback is required for a revision.")
        graph.update_state(
            config_for(thread_id),
            {"human_feedback": req.feedback, "revisions": 0},
            as_node="human_review",
        )

    graph.invoke(None, config_for(thread_id))
    result = snapshot(thread_id)
    if req.action == "approve" and result["done"]:
        approve_session(thread_id, result["draft"])
    return result


@app.post("/session/{thread_id}/review/stream")
def review_stream(thread_id: str, req: ReviewRequest, user: dict = Depends(current_user)):
    owned_session(thread_id, user)
    state = graph.get_state(config_for(thread_id))
    if not state.next:
        raise HTTPException(400, "This session is already finished.")
    if req.action != "revise":
        raise HTTPException(400, "Streaming is only used for revisions. Approve with /review.")
    if not req.feedback.strip():
        raise HTTPException(400, "Feedback is required for a revision.")

    graph.update_state(
        config_for(thread_id),
        {"human_feedback": req.feedback, "revisions": 0},
        as_node="human_review",
    )
    return StreamingResponse(
        stream_events(None, thread_id),
        media_type="application/x-ndjson",
    )


@app.get("/history")
def history(user: dict = Depends(current_user)):
    return list_drafts(user["id"])


@app.delete("/history/{thread_id}")
def remove_history(thread_id: str, user: dict = Depends(current_user)):
    delete_draft(thread_id, user["id"])
    return {"ok": True}


@app.post("/brand/documents")
async def upload_brand_document(file: UploadFile = File(...),
                                user: dict = Depends(current_user)):
    if not file.filename.lower().endswith((".txt", ".md")):
        raise HTTPException(400, "Only .txt and .md files are supported.")
    text = (await file.read()).decode("utf-8", errors="ignore")
    try:
        return add_document(user["id"], file.filename, text)
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@app.get("/brand/documents")
def brand_documents(user: dict = Depends(current_user)):
    return list_documents(user["id"])


@app.delete("/brand/documents/{doc_id}")
def remove_brand_document(doc_id: str, user: dict = Depends(current_user)):
    delete_document(doc_id, user["id"])
    return {"ok": True}


@app.get("/brand/documents/{doc_id}/text")
def brand_document_text(doc_id: str, user: dict = Depends(current_user)):
    doc = get_document_text(doc_id, user["id"])
    if doc is None:
        raise HTTPException(404, "Document not found.")
    return doc
