import os
from typing import TypedDict
from dotenv import load_dotenv
from pydantic import BaseModel, Field
from langgraph.graph import StateGraph, START, END
from langgraph.checkpoint.sqlite import SqliteSaver
import sqlite3
from langchain_google_genai import ChatGoogleGenerativeAI

load_dotenv()
llm = ChatGoogleGenerativeAI(
    model=os.getenv("GEMINI_MODEL", "gemini-2.5-flash"),
)


class State(TypedDict, total=False):
    prompt: str
    content_type: str
    plan: str
    draft: str
    review_feedback: str
    approved: bool
    revisions: int
    human_feedback: str
    scores: dict


class Review(BaseModel):
    approved: bool
    relevance: int = Field(ge=1, le=5, description="How well it answers the request, 1 to 5")
    grammar: int = Field(ge=1, le=5, description="Correctness of grammar and spelling, 1 to 5")
    readability: int = Field(ge=1, le=5, description="How easy it is to read, 1 to 5")
    quality: int = Field(ge=1, le=5, description="Overall quality of structure and insight, 1 to 5")
    feedback: str = Field(description="Specific, actionable suggestions for improvement")


def planner(state: State):
    msg = (
        f"You are a content strategist. Create a concise outline for a {state['content_type']}.\n"
        f"Request: {state['prompt']}\n"
        "Include audience, hook, key sections, and a call to action."
    )
    return {"plan": llm.invoke(msg).text}


def writer(state: State):
    feedback = state.get("human_feedback") or state.get("review_feedback") or ""
    revision_note = f"\nRevise the previous draft using this feedback:\n{feedback}\n" if feedback else ""
    msg = (
        f"Write a {state['content_type']} for this request: {state['prompt']}\n"
        f"Follow this plan:\n{state.get('plan', '')}\n"
        f"{revision_note}"
        "Output only the final content, with no commentary."
    )
    return {
        "draft": llm.invoke(msg).text,
        "review_feedback": "",
        "human_feedback": "",
    }


def reviewer(state: State):
    result = llm.with_structured_output(Review).invoke(
        f"Review this {state['content_type']} against the original request.\n"
        f"Request: {state['prompt']}\n\nContent:\n{state['draft']}\n\n"
        "Score relevance, grammar, readability and quality from 1 to 5 (5 is best). "
        "Approve only if it is accurate, on-brief, clearly structured, and free of filler. "
        "Otherwise give specific, actionable feedback."
    )
    return {
        "approved": result.approved,
        "review_feedback": result.feedback,
        "scores": {
            "relevance": result.relevance,
            "grammar": result.grammar,
            "readability": result.readability,
            "quality": result.quality,
        },
        "revisions": state.get("revisions", 0) + 1,
    }


def human_gate(state: State):
    # Pause point. The graph is interrupted before this node runs.
    return {}


def after_review(state: State):
    if state["approved"] or state["revisions"] >= 2:
        return "human_review"
    return "writer"


def after_human(state: State):
    return "writer" if state.get("human_feedback") else END


builder = StateGraph(State)
builder.add_node("planner", planner)
builder.add_node("writer", writer)
builder.add_node("reviewer", reviewer)
builder.add_node("human_review", human_gate)

builder.add_edge(START, "planner")
builder.add_edge("planner", "writer")
builder.add_edge("writer", "reviewer")
builder.add_conditional_edges("reviewer", after_review,
                              {"writer": "writer", "human_review": "human_review"})
builder.add_conditional_edges("human_review", after_human,
                              {"writer": "writer", END: END})

graph = builder.compile(
    checkpointer=SqliteSaver(sqlite3.connect("app.db", check_same_thread=False)),
    interrupt_before=["human_review"],
)
