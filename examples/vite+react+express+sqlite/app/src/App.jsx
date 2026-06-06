import { useEffect, useRef, useState } from "react";

// This React app is previewed on port 5173 (the Vite worker). The Express API
// is a SEPARATE worker on port 3000, reachable through the engine's preview
// path, the service worker dispatches /__fp__/p/3000/… to the API worker.
const API = "/__fp__/p/3000/api/projects";

// Brand bar constants (text-only, PNG logo unreachable inside the iframe).
const BRAND = { product: "FlowFoundry", systemAbbr: "DIAMS", company: "AI Laboratories" };

const STATUSES = ["planning", "active", "done"];
const STATUS_COLORS = {
  planning: { bg: "rgba(251,191,36,.15)", text: "#fbbf24", border: "rgba(251,191,36,.35)" },
  active:   { bg: "rgba(94,234,212,.15)", text: "#5eead4", border: "rgba(94,234,212,.35)" },
  done:     { bg: "rgba(74,222,128,.15)", text: "#4ade80", border: "rgba(74,222,128,.35)" },
};

// ── helpers ──────────────────────────────────────────────────────────────────
const css = {
  page: {
    fontFamily: "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif",
    background: "linear-gradient(180deg,#0a0c16,#06070d)",
    color: "#e9eef7",
    minHeight: "100vh",
    padding: "0 0 48px",
    WebkitFontSmoothing: "antialiased",
  },
  brandBar: {
    display: "flex", alignItems: "center", gap: 10,
    padding: "11px 22px",
    background: "rgba(255,255,255,0.035)",
    borderBottom: "1px solid rgba(255,255,255,0.09)",
    backdropFilter: "blur(14px)",
  },
  wordmark: {
    fontWeight: 700, fontSize: 14,
    background: "linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc)",
    WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent",
  },
  diams: {
    fontSize: 10, fontWeight: 600, letterSpacing: "0.6px",
    padding: "3px 9px", borderRadius: 999,
    border: "1px solid rgba(255,255,255,0.16)",
    background: "linear-gradient(115deg,rgba(94,234,212,.18),rgba(192,132,252,.18))",
    color: "#e9eef7",
  },
  panel: {
    background: "rgba(255,255,255,0.035)",
    border: "1px solid rgba(255,255,255,0.09)",
    borderRadius: 16,
    boxShadow: "0 24px 60px -28px rgba(0,0,0,.85)",
  },
};

function BrandBar() {
  return (
    <div style={css.brandBar}>
      <span style={css.wordmark}>{BRAND.product}</span>
      <span style={css.diams}>{BRAND.systemAbbr}</span>
      <span style={{ flex: 1 }} />
      <span style={{ fontSize: 10.5, color: "#93a0b8" }}>by {BRAND.company}</span>
    </div>
  );
}

function StatusBadge({ status }) {
  const c = STATUS_COLORS[status] || STATUS_COLORS.planning;
  return (
    <span style={{
      fontSize: 10.5, fontWeight: 600, letterSpacing: "0.5px",
      padding: "3px 10px", borderRadius: 999,
      background: c.bg, color: c.text, border: `1px solid ${c.border}`,
      textTransform: "uppercase",
    }}>
      {status}
    </span>
  );
}

function DeleteBtn({ onClick }) {
  const [hov, setHov] = useState(false);
  return (
    <button
      onClick={onClick}
      onMouseOver={() => setHov(true)}
      onMouseOut={() => setHov(false)}
      style={{
        background: hov ? "rgba(251,113,133,.18)" : "transparent",
        border: "1px solid " + (hov ? "rgba(251,113,133,.45)" : "rgba(255,255,255,.12)"),
        color: hov ? "#fb7185" : "#93a0b8",
        borderRadius: 8, padding: "4px 10px", fontSize: 11.5,
        cursor: "pointer", fontFamily: "inherit",
        transition: "all .15s ease",
      }}
    >
      delete
    </button>
  );
}

export default function App() {
  const [projects, setProjects] = useState([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState("planning");
  const [msg, setMsg] = useState({ text: "loading…", kind: "dim" });
  const [submitting, setSubmitting] = useState(false);
  // HMR probe: bump this counter then edit App.jsx, if the count survives, Fast Refresh works.
  const [count, setCount] = useState(0);
  const nameRef = useRef(null);

  const setNote = (text, kind = "dim") => setMsg({ text, kind });

  const load = async () => {
    try {
      const res = await fetch(API);
      const data = await res.json();
      setProjects(data.projects || []);
      setNote("", "dim");
    } catch (e) {
      setNote("failed to load: " + e.message, "bad");
    }
  };

  useEffect(() => { void load(); }, []);

  const submit = async (event) => {
    event.preventDefault();
    if (!name.trim()) { setNote("Project name is required.", "bad"); nameRef.current?.focus(); return; }
    setSubmitting(true);
    setNote("saving…", "dim");
    try {
      const res = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), description: description.trim(), status }),
      });
      const data = await res.json();
      if (!res.ok) { setNote((data.errors || ["request failed"]).join(" · "), "bad"); return; }
      setProjects(data.projects || []);
      setName(""); setDescription(""); setStatus("planning");
      setNote("Project saved.", "good");
      nameRef.current?.focus();
    } catch (e) {
      setNote("network error: " + e.message, "bad");
    } finally {
      setSubmitting(false);
    }
  };

  const deleteProject = async (id) => {
    try {
      const res = await fetch(API + "/" + id, { method: "DELETE" });
      if (res.ok) {
        const data = await res.json();
        setProjects(data.projects || []);
        setNote("Deleted.", "dim");
      }
    } catch (e) {
      setNote("delete failed: " + e.message, "bad");
    }
  };

  const msgColor = { good: "#4ade80", bad: "#fb7185", dim: "#5d6a83" };

  const inputStyle = {
    padding: "10px 13px", borderRadius: 10,
    border: "1px solid rgba(255,255,255,.12)",
    background: "rgba(255,255,255,.04)",
    color: "#e9eef7", fontFamily: "inherit", fontSize: 13,
    outline: "none", width: "100%",
    transition: "border-color .15s ease",
  };

  return (
    <div style={css.page}>
      <BrandBar />

      <div style={{ padding: "28px 20px 0", maxWidth: 640, margin: "0 auto" }}>
        {/* Heading */}
        <div style={{ marginBottom: 22 }}>
          <div style={{ fontSize: 10.5, letterSpacing: "1.5px", textTransform: "uppercase", color: "#93a0b8", marginBottom: 10, display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ width: 22, height: 1, background: "linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc)", display: "inline-block" }} />
            Vite · React · Express · SQLite
          </div>
          <h1 style={{
            fontSize: "clamp(22px,4vw,32px)", fontWeight: 800, lineHeight: 1.1,
            letterSpacing: "-0.4px", marginBottom: 8,
            background: "linear-gradient(180deg,#fff,#b9c4dc)",
            WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent",
          }}>
            Project Tracker
          </h1>
          <p style={{ fontSize: 13, color: "#93a0b8", lineHeight: 1.55 }}>
            React (Vite worker :5173) → fetch → Express API + SQLite (worker :3000).
            Data persists across page refreshes.
          </p>
        </div>

        {/* HMR probe */}
        <div style={{
          ...css.panel,
          padding: "14px 16px", marginBottom: 18,
          display: "flex", alignItems: "center", gap: 14,
        }}>
          <button
            onClick={() => setCount((c) => c + 1)}
            style={{
              padding: "8px 18px", border: 0, borderRadius: 9,
              background: "linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc)",
              color: "#07101a", fontWeight: 700, fontSize: 13,
              cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap",
            }}
          >
            HMR {count}
          </button>
          <span style={{ fontSize: 12, color: "#5d6a83", lineHeight: 1.5 }}>
            Bump, then edit <code style={{ color: "#5eead4", fontFamily: "ui-monospace,monospace" }}>App.jsx</code>.
            If the count survives the hot-swap, Fast Refresh is working.
          </span>
        </div>

        {/* Add project form */}
        <div style={{ ...css.panel, padding: "20px", marginBottom: 20 }}>
          <div style={{
            fontSize: 11, letterSpacing: "0.5px", textTransform: "uppercase",
            color: "#93a0b8", borderBottom: "1px solid rgba(255,255,255,.07)",
            paddingBottom: 10, marginBottom: 16,
          }}>
            New project
          </div>
          <form onSubmit={submit} style={{ display: "grid", gap: 10 }}>
            <input
              ref={nameRef}
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              placeholder="Project name *"
              style={inputStyle}
              onFocus={(e) => { e.target.style.borderColor = "rgba(129,140,248,.6)"; }}
              onBlur={(e) => { e.target.style.borderColor = "rgba(255,255,255,.12)"; }}
            />
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={280}
              placeholder="Description (optional)…"
              style={{ ...inputStyle, minHeight: 64, resize: "vertical" }}
              onFocus={(e) => { e.target.style.borderColor = "rgba(129,140,248,.6)"; }}
              onBlur={(e) => { e.target.style.borderColor = "rgba(255,255,255,.12)"; }}
            />
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              style={{ ...inputStyle, cursor: "pointer" }}
            >
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <button
                type="submit"
                disabled={submitting}
                style={{
                  padding: "10px 22px", border: 0, borderRadius: 10,
                  background: "linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc)",
                  color: "#07101a", fontWeight: 700, fontSize: 13,
                  cursor: submitting ? "not-allowed" : "pointer",
                  opacity: submitting ? 0.7 : 1, fontFamily: "inherit",
                  transition: "opacity .15s, filter .15s",
                }}
              >
                {submitting ? "Saving…" : "Add project"}
              </button>
              {msg.text && (
                <span style={{ fontSize: 12.5, color: msgColor[msg.kind] || "#93a0b8" }}>{msg.text}</span>
              )}
            </div>
          </form>
        </div>

        {/* Project list */}
        <div style={{ display: "grid", gap: 10 }}>
          {projects.length === 0 ? (
            <div style={{
              ...css.panel, padding: "24px", textAlign: "center",
              color: "#5d6a83", fontSize: 13,
            }}>
              No projects yet, add one above.
            </div>
          ) : projects.map((p) => (
            <div key={p.id} style={{
              ...css.panel,
              padding: "14px 16px",
              transition: "border-color .15s ease, background .15s ease",
            }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, marginBottom: p.description ? 6 : 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", flex: 1 }}>
                  <span style={{ fontWeight: 600, fontSize: 14, color: "#e9eef7" }}>{p.name}</span>
                  <StatusBadge status={p.status} />
                </div>
                <DeleteBtn onClick={() => deleteProject(p.id)} />
              </div>
              {p.description && (
                <div style={{ fontSize: 12.5, color: "#93a0b8", lineHeight: 1.55, marginBottom: 6 }}>{p.description}</div>
              )}
              <div style={{ fontSize: 11, color: "#5d6a83" }}>
                {new Date(p.created_at).toLocaleString()}
              </div>
            </div>
          ))}
        </div>

        {projects.length > 0 && (
          <div style={{ marginTop: 14, fontSize: 11.5, color: "#5d6a83", textAlign: "right" }}>
            {projects.length} project{projects.length !== 1 ? "s" : ""} · SQLite on worker :3000
          </div>
        )}
      </div>
    </div>
  );
}
