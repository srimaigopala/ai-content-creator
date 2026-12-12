import { useEffect, useState } from "react";
import "./App.css";
import Auth from "./Auth.jsx";
import "./authFetch.js";

const API = "http://localhost:8000";

const CONTENT_TYPES = [
  { value: "blog", label: "Blog post" },
  { value: "linkedin", label: "LinkedIn post" },
  { value: "marketing", label: "Marketing copy" },
];

const TONES = ["Professional", "Conversational", "Persuasive", "Technical"];

const SUGGESTIONS = [
  "Why vector databases matter for RAG systems",
  "Five lessons from shipping an LLM feature to production",
  "How computer vision improves quality control on a factory line",
];

const STEPS = ["Plan", "Write", "Review", "Approve"];

const VIEW_TITLES = {
  create: "New draft",
  history: "History",
  brand: "Brand guidelines",
};

function labelFor(value) {
  return CONTENT_TYPES.find((t) => t.value === value)?.label ?? value;
}

function countSyllables(word) {
  const w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!w) return 0;
  const groups = w.match(/[aeiouy]+/g);
  let n = groups ? groups.length : 1;
  if (w.endsWith("e") && n > 1) n -= 1;
  return Math.max(1, n);
}

// Simple estimates computed in the browser, not by the AI.
function analyze(text) {
  const words = text.trim() ? text.trim().split(/\s+/) : [];
  const sentences = text.split(/[.!?]+/).filter((s) => s.trim().length > 0);
  const wc = words.length;
  const sc = Math.max(1, sentences.length);
  const syllables = words.reduce((n, w) => n + countSyllables(w), 0);
  const flesch = 206.835 - 1.015 * (wc / sc) - 84.6 * (syllables / Math.max(1, wc));
  return {
    words: wc,
    sentences: sentences.length,
    avgSentence: (wc / sc).toFixed(1),
    readingMinutes: Math.max(1, Math.round(wc / 200)),
    readability: Math.max(0, Math.min(100, Math.round(flesch))),
  };
}

function readabilityLabel(score) {
  if (score >= 70) return "Easy to read";
  if (score >= 50) return "Moderate";
  return "Dense";
}

function describeStage(event) {
  if (event.node === "planner") {
    return { label: "Planner", text: "Created the content outline", tone: "" };
  }
  if (event.node === "writer") {
    return { label: "Writer", text: "Drafted the content", tone: "" };
  }
  if (event.node === "reviewer") {
    return event.approved
      ? { label: "Reviewer", text: "Approved the draft", tone: "ok" }
      : { label: "Reviewer", text: `Requested changes: ${event.feedback}`, tone: "warn" };
  }
  return { label: event.node, text: "Completed", tone: "" };
}

// Reads NDJSON lines from the backend as they arrive.
async function streamRequest(url, body, onEvent) {
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Cannot reach the backend. Check that it is running on port 8000.");
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || "Request failed.");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (line.trim()) onEvent(JSON.parse(line));
    }
  }
  if (buffer.trim()) onEvent(JSON.parse(buffer));
}

function Stat({ label, value, hint }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {hint && <span className="stat-hint">{hint}</span>}
    </div>
  );
}

function Workspace({ email, onLogout }) {
  const [view, setView] = useState("create");
  const [prompt, setPrompt] = useState("");
  const [contentType, setContentType] = useState("blog");
  const [tone, setTone] = useState("Professional");
  const [audience, setAudience] = useState("");
  const [useBrand, setUseBrand] = useState(true);
  const [meta, setMeta] = useState(null);
  const [session, setSession] = useState(null);
  const [versions, setVersions] = useState([]);
  const [activeIndex, setActiveIndex] = useState(null);
  const [sources, setSources] = useState([]);
  const [feedback, setFeedback] = useState("");
  const [loading, setLoading] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [events, setEvents] = useState([]);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [saved, setSaved] = useState([]);
  const [brandDocs, setBrandDocs] = useState([]);
  const [uploadFile, setUploadFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState(null);
  const [scores, setScores] = useState(null);
  const [editing, setEditing] = useState(false);
  const [editedDraft, setEditedDraft] = useState("");

  async function loadHistory() {
    try {
      const res = await fetch(`${API}/history`);
      if (!res.ok) return;
      const rows = await res.json();
      setSaved(
        rows.map((r) => ({
          id: r.thread_id,
          topic: r.topic,
          contentType: r.content_type,
          tone: r.tone,
          draft: r.draft,
          createdAt: r.approved_at,
        }))
      );
    } catch {
      // Backend offline; keep the current list.
    }
  }

  async function loadBrand() {
    try {
      const res = await fetch(`${API}/brand/documents`);
      if (!res.ok) return;
      setBrandDocs(await res.json());
    } catch {
      // Backend offline; keep the current list.
    }
  }

  useEffect(() => {
    loadHistory();
    loadBrand();
  }, []);

  useEffect(() => {
    if (view === "history") loadHistory();
    if (view === "brand") loadBrand();
  }, [view]);

  useEffect(() => {
    if (!loading) return;
    setSeconds(0);
    const id = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [loading]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(""), 2400);
    return () => clearTimeout(id);
  }, [toast]);

  // Runs a streaming request and updates the timeline as each agent step arrives.
  async function runStream(url, body, onDone) {
    setLoading(true);
    setError("");
    setEvents([]);
    let finished = false;
    try {
      await streamRequest(url, body, (event) => {
        if (event.type === "started") {
          setSession((prev) => ({ ...(prev ?? {}), thread_id: event.thread_id, done: false }));
        } else if (event.type === "sources") {
          setSources(event.chunks);
        } else if (event.type === "stage") {
          setEvents((list) => [...list, describeStage(event)]);
        } else if (event.type === "done") {
          finished = true;
          setSession({
            thread_id: event.thread_id,
            draft: event.draft,
            approved: event.approved,
            done: event.done,
          });
          onDone(event);
        } else if (event.type === "error") {
          throw new Error(event.message);
        }
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      if (!finished) {
        // Drop a half-created session that never produced a draft.
        setSession((prev) => (prev && !prev.draft ? null : prev));
      }
    }
  }

  // Non-streaming request, used for approval (no LLM calls, so it's fast).
  async function request(url, body) {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Something went wrong. Please try again.");
      return data;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setLoading(false);
    }
  }

  async function generate() {
    const topic = prompt.trim();
    setSources([]);
    await runStream(
      `${API}/generate/stream`,
      {
        prompt: topic,
        content_type: contentType,
        tone,
        audience: audience.trim(),
        use_brand: useBrand,
      },
      (data) => {
        setMeta({ topic, contentType, tone });
        setVersions([{ draft: data.draft, note: "Initial draft" }]);
        setScores(data.scores ?? null);
        setEditing(false);
        setActiveIndex(null);
        setFeedback("");
      }
    );
  }

  async function revise() {
    const note = feedback.trim();
    await runStream(
      `${API}/session/${session.thread_id}/review/stream`,
      { action: "revise", feedback: note },
      (data) => {
        setVersions((list) => [...list, { draft: data.draft, note }]);
        setScores(data.scores ?? null);
        setEditing(false);
        setActiveIndex(null);
        setFeedback("");
      }
    );
  }

  async function approve() {
    const data = await request(`${API}/session/${session.thread_id}/review`, {
      action: "approve",
      draft: editing ? editedDraft : "",
    });
    setEditing(false);
    if (!data) return;
    setSession(data);
    setToast("Approved and saved to history");
    loadHistory();
  }

  async function removeSaved(id) {
    try {
      await fetch(`${API}/history/${id}`, { method: "DELETE" });
      setSaved((list) => list.filter((item) => item.id !== id));
    } catch {
      setError("Could not delete that draft.");
    }
  }

  async function uploadBrand() {
    if (!uploadFile) return;
    setUploading(true);
    setError("");
    try {
      const form = new FormData();
      form.append("file", uploadFile);
      const res = await fetch(`${API}/brand/documents`, { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Upload failed.");
      setUploadFile(null);
      setToast(`Indexed ${data.chunks} sections from ${data.name}`);
      loadBrand();
    } catch (err) {
      setError(err.message);
    } finally {
      setUploading(false);
    }
  }

  async function removeBrand(id) {
    try {
      await fetch(`${API}/brand/documents/${id}`, { method: "DELETE" });
      setBrandDocs((list) => list.filter((d) => d.id !== id));
      setPreview((p) => (p && p.id === id ? null : p));
    } catch {
      setError("Could not delete that guideline.");
    }
  }

  async function openPreview(d) {
    try {
      const res = await fetch(`${API}/brand/documents/${d.id}/text`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Could not load that file.");
      setPreview({ id: d.id, name: data.name, text: data.text });
    } catch (err) {
      setError(err.message);
    }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      setToast("Copied to clipboard");
    } catch {
      setError("Could not copy to the clipboard.");
    }
  }

  function startNew() {
    setView("create");
    setSession(null);
    setMeta(null);
    setVersions([]);
    setActiveIndex(null);
    setSources([]);
    setFeedback("");
    setEvents([]);
    setError("");
  }

  function openSaved(item) {
    setView("create");
    setSession({ thread_id: null, draft: item.draft, done: true });
    setMeta({ topic: item.topic, contentType: item.contentType, tone: item.tone });
    setVersions([{ draft: item.draft, note: "Saved version" }]);
    setActiveIndex(null);
    setSources([]);
    setFeedback("");
    setEvents([]);
    setError("");
  }

  const canGenerate = !loading && prompt.trim().length > 0;
  const currentStep = loading ? (events.length ? 2 : 1) : session ? (session.done ? 3 : 2) : 0;
  const latestIndex = versions.length - 1;
  const shownIndex = activeIndex ?? latestIndex;
  const shown = versions[shownIndex];
  const viewingLatest = shownIndex === latestIndex;
  const stats = shown ? analyze(shown.draft) : null;

  function handleKeyDown(e) {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canGenerate) generate();
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">✦</span>
          <span className="brand-name">Content Creator</span>
        </div>

        <nav className="nav">
          <button className={view === "create" ? "nav-item active" : "nav-item"} onClick={startNew}>
            New draft
          </button>
          <button
            className={view === "brand" ? "nav-item active" : "nav-item"}
            onClick={() => setView("brand")}
          >
            Brand guidelines
            <span className="count">{brandDocs.length}</span>
          </button>
          <button
            className={view === "history" ? "nav-item active" : "nav-item"}
            onClick={() => setView("history")}
          >
            History
            <span className="count">{saved.length}</span>
          </button>
        </nav>

        <div className="sidebar-foot">
          <span className="status-dot" /> Backend · localhost:8000
          <div className="account">
            <span>{email}</span>
            <button className="btn text" onClick={onLogout}>Log out</button>
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <h1>{VIEW_TITLES[view]}</h1>
          <span className="pill">Planner · Writer · Reviewer</span>
        </header>

        <main className="content">
          {view === "brand" && (
            <>
              <section className="card">
                <h2>Upload guidelines</h2>
                <p className="muted-small">
                  Upload a .txt or .md file with tone rules, banned words, and product facts. The
                  writer retrieves the most relevant rules for each brief.
                </p>
                <div className="upload-row">
                  <input
                    type="file"
                    accept=".txt,.md"
                    onChange={(e) => setUploadFile(e.target.files[0] ?? null)}
                  />
                  <button className="btn primary" onClick={uploadBrand} disabled={!uploadFile || uploading}>
                    {uploading ? "Uploading…" : "Upload"}
                  </button>
                </div>

                <h2 className="section-title">Indexed files</h2>
                {brandDocs.length === 0 ? (
                  <div className="empty">No guidelines yet. Upload a file to get started.</div>
                ) : (
                  <ul className="history-list">
                    {brandDocs.map((d) => (
                      <li key={d.id} className="history-item">
                        <button className="history-open" onClick={() => openPreview(d)}>
                          <span className="history-title">{d.name}</span>
                          <span className="muted-small">{d.chunks} sections indexed</span>
                        </button>
                        <button className="btn text" onClick={() => removeBrand(d.id)}>
                          Delete
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {preview && (
                <section className="card">
                  <div className="result-head">
                    <h2>{preview.name}</h2>
                    <button className="btn text" onClick={() => setPreview(null)}>
                      Close
                    </button>
                  </div>
                  <pre className="preview-text">{preview.text}</pre>
                </section>
              )}
            </>
          )}

          {view === "history" && (
            <section className="card">
              <h2>Approved drafts</h2>
              {saved.length === 0 ? (
                <div className="empty">Approved drafts are saved here for later review.</div>
              ) : (
                <ul className="history-list">
                  {saved.map((item) => (
                    <li key={item.id} className="history-item">
                      <button className="history-open" onClick={() => openSaved(item)}>
                        <span className="history-title">{item.topic}</span>
                        <span className="muted-small">
                          {labelFor(item.contentType)} · {item.tone} ·{" "}
                          {new Date(item.createdAt).toLocaleString()}
                        </span>
                      </button>
                      <button className="btn text" onClick={() => removeSaved(item.id)}>
                        Delete
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {view === "create" && (
            <>
              <ol className="steps">
                {STEPS.map((label, i) => (
                  <li key={label} className={i <= currentStep ? "step active" : "step"}>
                    {label}
                  </li>
                ))}
              </ol>

              <div className="grid">
                <section className="card">
                  <h2>Brief</h2>
                  <textarea
                    rows={5}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder="Describe the topic, audience, and goal"
                  />

                  <div className="chips">
                    {SUGGESTIONS.map((s) => (
                      <button key={s} type="button" className="chip" onClick={() => setPrompt(s)}>
                        {s}
                      </button>
                    ))}
                  </div>

                  <div className="field-row">
                    <label className="field">
                      <span className="field-label">Format</span>
                      <select value={contentType} onChange={(e) => setContentType(e.target.value)}>
                        {CONTENT_TYPES.map((t) => (
                          <option key={t.value} value={t.value}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span className="field-label">Tone</span>
                      <select value={tone} onChange={(e) => setTone(e.target.value)}>
                        {TONES.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="field">
                    <span className="field-label">
                      Audience <span className="optional">(optional)</span>
                    </span>
                    <input
                      type="text"
                      value={audience}
                      onChange={(e) => setAudience(e.target.value)}
                      placeholder="e.g. engineering managers"
                    />
                  </label>

                  <label className="check">
                    <input
                      type="checkbox"
                      checked={useBrand}
                      onChange={(e) => setUseBrand(e.target.checked)}
                    />
                    Apply brand guidelines
                    {brandDocs.length === 0 && <span className="optional"> (none uploaded)</span>}
                  </label>

                  <div className="card-footer">
                    <span className="muted-small">Ctrl/⌘ + Enter to generate</span>
                    <button className="btn primary" onClick={generate} disabled={!canGenerate}>
                      {loading ? "Generating…" : "Generate draft"}
                    </button>
                  </div>
                </section>

                <section className="card">
                  {loading && (
                    <div className="live">
                      <div className="working">
                        <span className="spinner" />
                        <div>
                          <strong>Agents are working</strong>
                          <p className="muted-small">{seconds}s elapsed</p>
                        </div>
                      </div>
                      <ol className="timeline">
                        {events.map((e, i) => (
                          <li key={i} className={`tl-item ${e.tone}`}>
                            <span className="tl-label">{e.label}</span>
                            <span className="tl-text">{e.text}</span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}

                  {!session && !loading && (
                    <div className="empty">Your draft and quality metrics will appear here.</div>
                  )}

                  {session && shown && (
                    <>
                      <div className="result-head">
                        <div>
                          <h2>{meta ? labelFor(meta.contentType) : "Draft"}</h2>
                          <p className="muted-small">{meta?.topic}</p>
                        </div>
                        <span className={session.done ? "badge approved" : "badge review"}>
                          {session.done
                            ? "Approved"
                            : latestIndex > 0
                            ? `Awaiting review · revision ${latestIndex}`
                            : "Awaiting review"}
                        </span>
                      </div>

                      {sources.length > 0 && (
                        <div className="rules">
                          <span className="field-label">Brand rules applied</span>
                          <ul className="rule-list">
                            {sources.map((s, i) => (
                              <li key={i}>
                                <span className="rule-source">{s.source}</span>
                                <span className="rule-text">
                                  {s.text.length > 150 ? `${s.text.slice(0, 150)}…` : s.text}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      <div className="stats">
                        <Stat label="Words" value={stats.words} />
                        <Stat label="Sentences" value={stats.sentences} />
                        <Stat label="Avg sentence" value={`${stats.avgSentence} words`} />
                        <Stat label="Read time" value={`${stats.readingMinutes} min`} />
                        <Stat
                          label="Readability"
                          value={stats.readability}
                          hint={readabilityLabel(stats.readability)}
                        />
                      </div>

                      {versions.length > 1 && (
                        <div className="versions">
                          {versions.map((v, i) => (
                            <button
                              key={i}
                              className={i === shownIndex ? "vtab active" : "vtab"}
                              onClick={() => setActiveIndex(i)}
                              title={v.note}
                            >
                              v{i + 1}
                            </button>
                          ))}
                        </div>
                      )}

                      {scores && (
                        <div className="stats">
                          <Stat label="Relevance" value={`${scores.relevance}/5`} />
                          <Stat label="Grammar" value={`${scores.grammar}/5`} />
                          <Stat label="Readability" value={`${scores.readability}/5`} />
                          <Stat label="Quality" value={`${scores.quality}/5`} />
                        </div>
                      )}

                      {editing && viewingLatest ? (
                        <textarea
                          className="draft-edit"
                          rows={12}
                          value={editedDraft}
                          onChange={(e) => setEditedDraft(e.target.value)}
                        />
                      ) : (
                        <article className="draft">{shown.draft}</article>
                      )}

                      {!session.done && viewingLatest && (
                        <div className="actions">
                          <button
                            className="btn ghost"
                            onClick={() => {
                              setEditedDraft(shown.draft);
                              setEditing(!editing);
                            }}
                          >
                            {editing ? "Cancel edit" : "Edit draft"}
                          </button>
                        </div>
                      )}

                      {!session.done && viewingLatest && (
                        <>
                          <label className="field">
                            <span className="field-label">Request changes</span>
                            <textarea
                              rows={2}
                              value={feedback}
                              onChange={(e) => setFeedback(e.target.value)}
                              placeholder="Tone, length, focus, or specific edits"
                            />
                          </label>
                          <div className="actions">
                            <button className="btn primary" onClick={approve} disabled={loading}>
                              Approve
                            </button>
                            <button
                              className="btn ghost"
                              onClick={revise}
                              disabled={loading || !feedback.trim()}
                            >
                              Request revision
                            </button>
                          </div>
                        </>
                      )}

                      <div className="actions end">
                        <button className="btn ghost" onClick={() => copyText(shown.draft)}>
                          Copy
                        </button>
                        <button className="btn text" onClick={startNew}>
                          Start new
                        </button>
                      </div>
                    </>
                  )}
                </section>
              </div>
            </>
          )}

          {error && <div className="alert">{error}</div>}
        </main>
      </div>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

// Shows the sign-in page until a user is signed in.
export default function App() {
  const [account, setAccount] = useState(() =>
    localStorage.getItem("token") ? localStorage.getItem("email") : null
  );

  if (!account) return <Auth onAuthed={setAccount} />;

  function logout() {
    localStorage.removeItem("token");
    localStorage.removeItem("email");
    setAccount(null);
  }

  return <Workspace email={account} onLogout={logout} />;
}
