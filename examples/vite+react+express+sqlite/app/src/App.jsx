import { useEffect, useState } from "react";

// This React app is previewed on port 5173 (the Vite worker). The Express API
// is a SEPARATE worker on port 3000, reachable through the engine's preview
// path — the service worker dispatches /__fp__/p/3000/… to the API worker.
// (In a normal deploy you'd use a same-origin reverse proxy; across worker
// threads the preview prefix is the cross-thread route.)
const API = "/__fp__/p/3000/api/projects";

const STATUSES = ["planning", "active", "done"];

export default function App() {
  const [projects, setProjects] = useState([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState("planning");
  const [msg, setMsg] = useState("loading…");
  // Fast Refresh probe: click to bump the count, then edit this file (e.g. change
  // the heading below). With working HMR the count SURVIVES the edit; a full page
  // reload would reset it to 0.
  const [count, setCount] = useState(0);

  const load = async () => {
    const res = await fetch(API);
    const data = await res.json();
    setProjects(data.projects || []);
    setMsg("");
  };

  useEffect(() => {
    load().catch((e) => setMsg("failed to load: " + e.message));
  }, []);

  const submit = async (event) => {
    event.preventDefault();
    setMsg("saving…");
    try {
      const res = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, description, status }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMsg((data.errors || ["request failed"]).join(" · "));
        return;
      }
      setProjects(data.projects || []);
      setName("");
      setDescription("");
      setStatus("planning");
      setMsg("saved ✓");
    } catch (e) {
      setMsg("network error: " + e.message);
    }
  };

  return (
    <div style={{ fontFamily: "system-ui, sans-serif", padding: 24, maxWidth: 560, color: "#1a2233" }}>
      <h2 style={{ marginBottom: 4 }}>Projects</h2>
      <p style={{ color: "#667", fontSize: 13, marginBottom: 18 }}>
        React (Vite worker) → fetch → Express API + SQLite (a second worker thread).
      </p>

      <div style={{ display: "flex", alignItems: "center", gap: 12, background: "#fff7ed", border: "1px solid #fcd9b6", borderRadius: 10, padding: "12px 14px", marginBottom: 18 }}>
        <button onClick={() => setCount((c) => c + 1)} style={{ padding: "8px 14px", border: 0, borderRadius: 7, background: "#f59e0b", color: "#fff", fontWeight: 700, cursor: "pointer" }}>
          count is {count}
        </button>
        <span style={{ fontSize: 12.5, color: "#92590b" }}>
          HMR probe — bump this, then edit <code>App.jsx</code>. If the count survives, Fast Refresh works. 🔥
        </span>
      </div>

      <form onSubmit={submit} style={{ display: "grid", gap: 10, background: "#f4f6fb", border: "1px solid #dce3f0", borderRadius: 10, padding: 16 }}>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Project name" style={{ padding: 9, borderRadius: 7, border: "1px solid #cfd8ea" }} />
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={280} placeholder="Optional description…" style={{ padding: 9, borderRadius: 7, border: "1px solid #cfd8ea", minHeight: 56, resize: "vertical", font: "inherit" }} />
        <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ padding: 9, borderRadius: 7, border: "1px solid #cfd8ea" }}>
          {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <button type="submit" style={{ padding: "10px 14px", border: 0, borderRadius: 7, background: "#3b82f6", color: "#fff", fontWeight: 600, cursor: "pointer" }}>Add project</button>
        <div style={{ fontSize: 12.5, minHeight: 16, color: msg === "saved ✓" ? "#1a8a4a" : "#b04848" }}>{msg}</div>
      </form>

      <ul style={{ listStyle: "none", marginTop: 20, display: "grid", gap: 8 }}>
        {projects.length === 0 ? (
          <li style={{ color: "#889", fontSize: 13 }}>No projects yet — add one above.</li>
        ) : (
          projects.map((p) => (
            <li key={p.id} style={{ background: "#f4f6fb", border: "1px solid #dce3f0", borderRadius: 8, padding: "10px 14px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                <span style={{ fontWeight: 600 }}>{p.name}</span>
                <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 999, background: "#e4e9f5", color: "#556", textTransform: "uppercase" }}>{p.status}</span>
              </div>
              {p.description && <div style={{ color: "#667", fontSize: 13, marginTop: 4 }}>{p.description}</div>}
              <div style={{ color: "#99a", fontSize: 11, marginTop: 6 }}>{new Date(p.created_at).toLocaleString()}</div>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
