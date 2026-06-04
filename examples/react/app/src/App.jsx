import { useEffect, useMemo, useState } from "react";
export default function App() {
  const [name, setName] = useState("");
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState("waiting for sqlite data…");

  const rowsView = useMemo(
    () => rows.map(([id, value]) => ({ id, value })),
    [rows],
  );

  useEffect(() => {
    const onMessage = (event) => {
      const resp = event.data?.__fneSqlite;
      if (!resp) return;
      if (!resp.ok) {
        setStatus(`error: ${resp.error}`);
        return;
      }
      setRows(resp.rows?.[0]?.values ?? []);
      setStatus(`${resp.action} ✓ /project/app.db → ${resp.dbSize} bytes`);
    };

    window.addEventListener("message", onMessage);
    window.parent.postMessage({ __fp: { type: "sqlite", action: "list" } }, "*");
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const submit = (event) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setStatus("saving…");
    window.parent.postMessage({ __fp: { type: "sqlite", action: "add", name: trimmed } }, "*");
    setName("");
  };

  return (
    <div style={{ fontFamily: "ui-monospace, monospace", padding: 24, maxWidth: 720 }}>
      <h2>React sqlite demo</h2>
      <p>Use the form to add rows, then read the same rows back from the engine-backed <code>/project/app.db</code>.</p>
      <form onSubmit={submit} style={{ display: "flex", gap: 8, margin: "16px 0" }}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="enter a name" style={{ flex: 1, padding: 8 }} />
        <button type="submit">add row</button>
        <button type="button" onClick={() => window.parent.postMessage({ __fp: { type: "sqlite", action: "list" } }, "*")}>refresh</button>
      </form>
      <p>{status}</p>
      <ul style={{ margin: "12px 0 0 18px", lineHeight: 1.8 }}>
        {rowsView.length ? rowsView.map((row) => <li key={row.id}>{row.id}: {row.value}</li>) : <li style={{ opacity: 0.7 }}>no rows yet</li>}
      </ul>
    </div>
  );
}
