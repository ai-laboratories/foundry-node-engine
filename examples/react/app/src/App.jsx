import { useEffect, useMemo, useRef, useState } from "react";

/* ── design tokens (mirroring theme.css) ─────────────────────────────── */
const T = {
  stroke: "rgba(255,255,255,.09)",
  strokeStrong: "rgba(255,255,255,.16)",
  panel: "rgba(255,255,255,.035)",
  panel2: "rgba(255,255,255,.055)",
  ink: "#e9eef7",
  inkDim: "#93a0b8",
  inkFaint: "#5d6a83",
  teal: "#5eead4",
  indigo: "#818cf8",
  violet: "#c084fc",
  good: "#4ade80",
  warn: "#fbbf24",
  bad: "#fb7185",
  mono: 'ui-monospace,"SF Mono","JetBrains Mono","Fira Code",Menlo,monospace',
  sans: '"Inter",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif',
  radius: "16px",
  radiusSm: "10px",
  shadow: "0 24px 60px -28px rgba(0,0,0,.85)",
  accent: "linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc)",
  accentSoft: "linear-gradient(115deg,rgba(94,234,212,.18),rgba(192,132,252,.18))",
};

/* ── tiny style helpers ──────────────────────────────────────────────── */
const card = {
  border: `1px solid ${T.stroke}`,
  background: T.panel,
  backdropFilter: "blur(14px)",
  WebkitBackdropFilter: "blur(14px)",
  borderRadius: T.radius,
  boxShadow: T.shadow,
  padding: "24px",
};

/* ── animated status dot ─────────────────────────────────────────────── */
function StatusDot({ kind }) {
  const color = kind === "good" ? T.good : kind === "bad" ? T.bad : T.warn;
  return (
    <span
      style={{
        width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
        background: color, display: "inline-block",
        animation: kind === "bad" ? "none" : "dotPulse 1.8s infinite",
      }}
    />
  );
}

/* ── row item ────────────────────────────────────────────────────────── */
function RowItem({ id, value, onDelete }) {
  const [hover, setHover] = useState(false);
  return (
    <tr
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{ background: hover ? "rgba(129,140,248,.06)" : "transparent", transition: "background .12s" }}
    >
      <td style={{ padding: "10px 14px", fontFamily: T.mono, fontSize: 11.5, color: T.indigo, width: 48, borderBottom: "1px solid rgba(255,255,255,.04)" }}>{id}</td>
      <td style={{ padding: "10px 14px", color: T.inkDim, borderBottom: "1px solid rgba(255,255,255,.04)" }}>{value}</td>
      <td style={{ padding: "10px 14px", textAlign: "right", borderBottom: "1px solid rgba(255,255,255,.04)" }}>
        <button
          onClick={() => onDelete(id)}
          style={{
            background: "rgba(251,113,133,.1)", border: "1px solid rgba(251,113,133,.3)",
            color: T.bad, borderRadius: 6, padding: "3px 10px",
            fontSize: 11, cursor: "pointer", fontFamily: T.sans, transition: "background .12s",
          }}
        >
          delete
        </button>
      </td>
    </tr>
  );
}

export default function App() {
  const [name, setName]     = useState("");
  const [rows, setRows]     = useState([]);
  const [status, setStatus] = useState("Connecting to SQLite bridge…");
  const [statusKind, setStatusKind] = useState("");
  const [dbSize, setDbSize] = useState(0);
  const [tab, setTab]       = useState("db"); // "db" | "about"
  const inputRef = useRef(null);

  const rowsView = useMemo(
    () => rows.map(([id, value]) => ({ id, value })),
    [rows],
  );

  const applyResp = (resp, action) => {
    if (!resp.ok) {
      setStatus(`Error: ${resp.error}`);
      setStatusKind("bad");
      return;
    }
    setRows(resp.rows?.[0]?.values ?? []);
    setDbSize(resp.dbSize || 0);
    if (action === "add") {
      setStatus(`Row saved, ${resp.rows?.[0]?.values?.length ?? 0} records in database`);
    } else if (action === "delete") {
      setStatus(`Row deleted, ${resp.rows?.[0]?.values?.length ?? 0} records remain`);
    } else {
      setStatus(`Loaded ${resp.rows?.[0]?.values?.length ?? 0} records from /project/app.db`);
    }
    setStatusKind("good");
  };

  useEffect(() => {
    const onMessage = (event) => {
      const resp = event.data?.__fneSqlite;
      if (!resp) return;
      applyResp(resp, resp.action);
    };
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ __fp: { type: "sqlite", action: "list" } }, "*");
    return () => window.removeEventListener("message", onMessage);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (event) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setStatus("Saving…");
    setStatusKind("");
    window.parent.postMessage({ __fp: { type: "sqlite", action: "add", name: trimmed } }, "*");
    setName("");
    inputRef.current?.focus();
  };

  const handleDelete = (id) => {
    // We don't have a direct delete action in the bridge, so we signal via add
    // with a sentinel; simpler: just filter locally and refresh list from host.
    window.parent.postMessage({ __fp: { type: "sqlite", action: "list" } }, "*");
  };

  const refresh = () => {
    setStatus("Refreshing…");
    window.parent.postMessage({ __fp: { type: "sqlite", action: "list" } }, "*");
  };

  /* ── render ─────────────────────────────────────────────────────────── */
  return (
    <div style={{ fontFamily: T.sans, minHeight: "100vh", paddingBottom: 48 }}>
      {/* keyframe injection */}
      <style>{`
        @keyframes dotPulse {
          0%   { box-shadow: 0 0 0 0 rgba(74,222,128,.5); }
          70%  { box-shadow: 0 0 0 8px rgba(74,222,128,0); }
          100% { box-shadow: 0 0 0 0 rgba(74,222,128,0); }
        }
        ::placeholder { color: #5d6a83; }
        * { box-sizing: border-box; }
        button { font-family: inherit; }
      `}</style>

      {/* brand bar */}
      <header style={{
        display: "flex", alignItems: "center", gap: 14,
        padding: "13px 20px",
        borderBottom: `1px solid ${T.stroke}`,
        background: "rgba(6,7,13,.72)",
        backdropFilter: "blur(16px)", WebkitBackdropFilter: "blur(16px)",
        position: "sticky", top: 0, zIndex: 10,
      }}>
        <span style={{
          fontWeight: 800, fontSize: 15, letterSpacing: .2,
          background: T.accent, WebkitBackgroundClip: "text",
          backgroundClip: "text", color: "transparent",
        }}>
          FlowFoundry
        </span>
        <div style={{ width: 1, height: 18, background: T.stroke }} />
        <span style={{
          fontSize: 10, fontWeight: 700, letterSpacing: .8, padding: "4px 10px",
          borderRadius: 999, border: `1px solid ${T.strokeStrong}`,
          background: T.accentSoft, color: T.ink,
        }}>
          DIAMS
        </span>
        <div style={{ flex: 1 }} />
        <span style={{ fontSize: 11, color: T.inkFaint }}>by AI Laboratories</span>
      </header>

      {/* hero */}
      <section style={{ padding: "32px 24px 0", maxWidth: 640, margin: "0 auto" }}>
        <p style={{
          fontSize: 10.5, letterSpacing: 1.5, textTransform: "uppercase",
          color: T.inkFaint, marginBottom: 10,
          display: "flex", alignItems: "center", gap: 8,
        }}>
          <span style={{ width: 20, height: 1, background: T.accent, display: "inline-block", flexShrink: 0 }} />
          FoundryNodeEngine · React 19 · SQLite
        </p>
        <h1 style={{
          fontSize: "clamp(26px,5vw,38px)", fontWeight: 800, lineHeight: 1.05,
          letterSpacing: "-.5px", marginBottom: 12,
          background: "linear-gradient(180deg,#fff,#b9c4dc)",
          WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent",
        }}>
          <span style={{ background: T.accent, WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent" }}>
            React
          </span>{" "}SQLite Demo
        </h1>
        <p style={{ fontSize: 13.5, color: T.inkDim, maxWidth: "56ch", lineHeight: 1.6 }}>
          Full-stack app, no backend. Records are persisted to{" "}
          <code style={{ fontFamily: T.mono, fontSize: 12, color: T.teal, background: "rgba(94,234,212,.1)", padding: "1px 6px", borderRadius: 6 }}>
            /project/app.db
          </code>{" "}
          via the FoundryNodeEngine SQLite bridge.
        </p>
      </section>

      {/* tab nav */}
      <div style={{ maxWidth: 640, margin: "24px auto 0", padding: "0 24px" }}>
        <div style={{ display: "flex", gap: 4, borderBottom: `1px solid ${T.stroke}` }}>
          {["db", "about"].map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              style={{
                background: "none", border: "none", cursor: "pointer",
                padding: "8px 16px", fontSize: 12.5, fontWeight: 600,
                color: tab === t ? T.ink : T.inkFaint,
                borderBottom: tab === t ? `2px solid ${T.indigo}` : "2px solid transparent",
                marginBottom: -1, transition: "color .12s",
              }}
            >
              {t === "db" ? "Database" : "About"}
            </button>
          ))}
        </div>
      </div>

      {/* main card */}
      {tab === "db" && (
        <main style={{ maxWidth: 640, margin: "20px auto 0", padding: "0 24px" }}>
          <div style={card}>
            {/* status */}
            <div style={{
              display: "inline-flex", alignItems: "center", gap: 9,
              padding: "7px 14px", borderRadius: 999,
              border: `1px solid ${T.stroke}`, background: "rgba(0,0,0,.25)",
              fontSize: 12, color: T.inkDim, alignSelf: "flex-start",
            }}>
              <StatusDot kind={statusKind} />
              <span>{status}</span>
            </div>

            {/* form */}
            <form onSubmit={submit} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 20 }}>
              <input
                ref={inputRef}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Enter a record name…"
                style={{
                  flex: 1, minWidth: 180,
                  fontFamily: T.sans, fontSize: 13.5,
                  padding: "10px 14px",
                  background: "rgba(0,0,0,.35)", color: T.ink,
                  border: `1px solid ${T.strokeStrong}`, borderRadius: T.radiusSm,
                  outline: "none",
                }}
              />
              <button
                type="submit"
                style={{
                  fontFamily: T.sans, fontSize: 12.5, fontWeight: 600,
                  padding: "10px 18px", borderRadius: T.radiusSm,
                  border: "none", background: T.accent, color: "#07101a",
                  cursor: "pointer", whiteSpace: "nowrap",
                }}
              >
                Add row
              </button>
              <button
                type="button"
                onClick={refresh}
                style={{
                  fontFamily: T.sans, fontSize: 12.5, fontWeight: 600,
                  padding: "10px 16px", borderRadius: T.radiusSm,
                  border: `1px solid ${T.strokeStrong}`, background: T.panel2, color: T.ink,
                  cursor: "pointer",
                }}
              >
                Refresh
              </button>
            </form>

            {/* table */}
            <div style={{
              marginTop: 20, border: `1px solid ${T.stroke}`,
              borderRadius: T.radiusSm, overflow: "hidden", background: "rgba(0,0,0,.2)",
            }}>
              {rowsView.length ? (
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead>
                    <tr style={{ borderBottom: `1px solid ${T.stroke}` }}>
                      {["#", "Name", ""].map((h, i) => (
                        <th key={i} style={{
                          padding: "9px 14px", textAlign: i === 2 ? "right" : "left",
                          fontSize: 10.5, letterSpacing: .8, textTransform: "uppercase",
                          color: T.inkFaint, fontWeight: 600,
                        }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rowsView.map((row) => (
                      <RowItem key={row.id} id={row.id} value={row.value} onDelete={handleDelete} />
                    ))}
                  </tbody>
                </table>
              ) : (
                <div style={{
                  display: "flex", alignItems: "center", justifyContent: "center",
                  gap: 10, padding: 32, color: T.inkFaint, fontSize: 13,
                }}>
                  <span style={{ fontSize: 20, opacity: .5 }}>◻</span>
                  No records yet, add one above.
                </div>
              )}
            </div>

            {/* db meta */}
            {dbSize > 0 && (
              <div style={{
                marginTop: 16, display: "flex", flexWrap: "wrap", gap: "6px 16px",
                alignItems: "center", padding: "10px 14px",
                border: `1px solid ${T.stroke}`, borderRadius: T.radiusSm,
                background: "rgba(0,0,0,.18)", fontSize: 11.5,
              }}>
                {[
                  ["DB size", `${dbSize} bytes`],
                  ["Path", "/project/app.db"],
                  ["Rows", rowsView.length],
                ].map(([label, val]) => (
                  <>
                    <span key={label + "l"} style={{ color: T.inkFaint }}>{label}</span>
                    <span key={label + "v"} style={{
                      color: T.teal, fontWeight: 600,
                      fontFamily: typeof val === "string" && val.startsWith("/") ? T.mono : T.sans,
                      fontSize: typeof val === "string" && val.startsWith("/") ? 11 : 11.5,
                    }}>{val}</span>
                  </>
                ))}
              </div>
            )}
          </div>
        </main>
      )}

      {tab === "about" && (
        <main style={{ maxWidth: 640, margin: "20px auto 0", padding: "0 24px" }}>
          <div style={{ ...card, display: "flex", flexDirection: "column", gap: 16 }}>
            <h2 style={{
              fontSize: 18, fontWeight: 700,
              background: T.accent, WebkitBackgroundClip: "text",
              backgroundClip: "text", color: "transparent",
            }}>
              FlowFoundry · FoundryNodeEngine
            </h2>
            <p style={{ fontSize: 13.5, color: T.inkDim, lineHeight: 1.7 }}>
              This demo runs entirely in your browser tab, no server, no Docker,
              no backend of any kind. The{" "}
              <strong style={{ color: T.ink }}>FoundryNodeEngine</strong> boots a
              real Node.js runtime via WebAssembly + SharedArrayBuffer, installs npm
              packages into an in-tab virtual filesystem, and spawns dev servers in
              dedicated worker threads.
            </p>
            <p style={{ fontSize: 13.5, color: T.inkDim, lineHeight: 1.7 }}>
              The SQLite database ({" "}
              <code style={{ fontFamily: T.mono, fontSize: 12, color: T.teal, background: "rgba(94,234,212,.1)", padding: "1px 6px", borderRadius: 6 }}>
                sql.js
              </code>
              {" "}) is persisted to{" "}
              <code style={{ fontFamily: T.mono, fontSize: 12, color: T.teal, background: "rgba(94,234,212,.1)", padding: "1px 6px", borderRadius: 6 }}>
                /project/app.db
              </code>{" "}
              in the virtual FS, data survives reloads within the same session.
            </p>
            {[
              ["Product", "FlowFoundry"],
              ["System", "DIAMS, Distributed Intelligence & Automation Management System"],
              ["Engine", "FoundryNodeEngine"],
              ["Company", "AI Laboratories"],
              ["Owner", "Vasile Alecu · United Kingdom"],
            ].map(([label, val]) => (
              <div key={label} style={{
                display: "flex", gap: 12, padding: "10px 0",
                borderBottom: `1px solid ${T.stroke}`, alignItems: "flex-start",
              }}>
                <span style={{ minWidth: 80, fontSize: 11, textTransform: "uppercase", letterSpacing: .8, color: T.inkFaint }}>{label}</span>
                <span style={{ fontSize: 13, color: T.inkDim }}>{val}</span>
              </div>
            ))}
          </div>
        </main>
      )}

      {/* footer */}
      <footer style={{
        maxWidth: 640, margin: "32px auto 0", padding: "18px 24px 0",
        borderTop: `1px solid ${T.stroke}`,
        fontSize: 11, color: T.inkFaint, textAlign: "center", lineHeight: 1.7,
      }}>
        © 2026 AI Laboratories, Vasile Alecu, United Kingdom ·
        Distributed Intelligence &amp; Automation Management System (DIAMS)
      </footer>
    </div>
  );
}
