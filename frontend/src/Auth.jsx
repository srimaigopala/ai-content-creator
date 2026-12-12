import { useState } from "react";

const API = "http://localhost:8000";

export default function Auth({ onAuthed }) {
  const [mode, setMode] = useState("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const isSignup = mode === "signup";

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`${API}/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          typeof data.detail === "string" ? data.detail : "Please check your email and password."
        );
      }
      localStorage.setItem("token", data.token);
      localStorage.setItem("email", data.email);
      onAuthed(data.email);
    } catch (err) {
      setError(err.message || "Cannot reach the backend. Is it running on port 8000?");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <section className="auth-hero">
        <span className="brand-mark">✦</span>
        <h1>Content Creator</h1>
        <p>
          Generate blogs, LinkedIn posts and marketing copy with a team of AI agents. A Planner
          outlines, a Writer drafts, and a Reviewer scores the result before you approve it.
        </p>
        <ul className="auth-list">
          <li>Brand guidelines applied to every draft</li>
          <li>Live progress as each agent works</li>
          <li>Approved drafts saved to your history</li>
        </ul>
      </section>

      <section className="card auth-card">
        <h2>{isSignup ? "Create an account" : "Sign in"}</h2>
        <form onSubmit={submit}>
          <label className="field">
            <span className="field-label">Email</span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              required
            />
          </label>
          <label className="field">
            <span className="field-label">Password</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={isSignup ? "At least 8 characters" : "Your password"}
              required
            />
          </label>
          {error && <div className="alert">{error}</div>}
          <button className="btn primary" type="submit" disabled={busy}>
            {busy ? "Please wait…" : isSignup ? "Sign up" : "Sign in"}
          </button>
        </form>
        <p className="auth-switch">
          {isSignup ? "Already have an account?" : "New here?"}{" "}
          <button
            className="btn text"
            type="button"
            onClick={() => {
              setMode(isSignup ? "login" : "signup");
              setError("");
            }}
          >
            {isSignup ? "Sign in" : "Create an account"}
          </button>
        </p>
      </section>
    </div>
  );
}
