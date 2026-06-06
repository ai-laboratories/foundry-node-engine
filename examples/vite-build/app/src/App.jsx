import { useState } from "react";

// Brand bar constants (text-only, the PNG logo isn't reachable inside the iframe).
const BRAND = { product: "FlowFoundry", systemAbbr: "DIAMS", company: "AI Laboratories" };

const FEATURES = [
  { icon: "⚡", label: "Vite 7", desc: "Lightning-fast production bundler" },
  { icon: "⚛", label: "React 19", desc: "UI rendered in the browser tab" },
  { icon: "📦", label: "Tree-shaken", desc: "Dead code eliminated at build time" },
  { icon: "🔧", label: "In-browser", desc: "No backend, no CI, pure on-device" },
];

export default function App() {
  const [count, setCount] = useState(0);

  return (
    <div style={{
      fontFamily: "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif",
      background: "linear-gradient(180deg,#0a0c16,#06070d)",
      color: "#e9eef7",
      minHeight: "100vh",
      padding: "0 0 48px",
      WebkitFontSmoothing: "antialiased",
    }}>
      {/* Brand bar */}
      <div style={{
        display: "flex", alignItems: "center", gap: 10,
        padding: "12px 24px",
        background: "rgba(255,255,255,0.035)",
        borderBottom: "1px solid rgba(255,255,255,0.09)",
        backdropFilter: "blur(14px)",
      }}>
        <span style={{
          fontWeight: 700, fontSize: 14,
          background: "linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc)",
          WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent",
        }}>
          {BRAND.product}
        </span>
        <span style={{
          fontSize: 10, fontWeight: 600, letterSpacing: "0.6px",
          padding: "3px 9px", borderRadius: 999,
          border: "1px solid rgba(255,255,255,0.16)",
          background: "linear-gradient(115deg,rgba(94,234,212,.18),rgba(192,132,252,.18))",
          color: "#e9eef7",
        }}>
          {BRAND.systemAbbr}
        </span>
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: 10.5, color: "#93a0b8" }}>by {BRAND.company}</span>
      </div>

      {/* Hero */}
      <div style={{ padding: "40px 24px 0", maxWidth: 680, margin: "0 auto" }}>
        <div style={{ fontSize: 11, letterSpacing: "1.5px", textTransform: "uppercase", color: "#93a0b8", marginBottom: 14, display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ width: 22, height: 1, background: "linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc)", display: "inline-block" }} />
          FoundryNodeEngine · Vite build demo
        </div>
        <h1 style={{
          fontSize: "clamp(26px, 5vw, 40px)", fontWeight: 800, lineHeight: 1.06,
          letterSpacing: "-0.5px", margin: "0 0 14px",
          background: "linear-gradient(180deg,#fff,#b9c4dc)",
          WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent",
        }}>
          Vite + React,{" "}
          <span style={{
            background: "linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc)",
            WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent",
          }}>
            built in your browser
          </span>
        </h1>
        <p style={{ fontSize: 14, color: "#93a0b8", maxWidth: "60ch", lineHeight: 1.6, marginBottom: 32 }}>
          This bundle was produced by a real <code style={{ fontFamily: "ui-monospace,monospace", fontSize: 12, color: "#5eead4", background: "rgba(94,234,212,.1)", padding: "1px 6px", borderRadius: 6 }}>vite build</code> running
          on FoundryNodeEngine, no backend, no CI, entirely in this browser tab.
        </p>

        {/* Counter card */}
        <div style={{
          background: "rgba(255,255,255,0.035)",
          border: "1px solid rgba(255,255,255,0.09)",
          borderRadius: 16, padding: "28px 24px",
          marginBottom: 24, textAlign: "center",
          boxShadow: "0 24px 60px -28px rgba(0,0,0,.85)",
        }}>
          <div style={{ fontSize: 56, fontWeight: 800, color: "#818cf8", lineHeight: 1, marginBottom: 14 }}>{count}</div>
          <button
            onClick={() => setCount((c) => c + 1)}
            style={{
              display: "inline-flex", alignItems: "center", gap: 8,
              padding: "12px 28px",
              border: 0, borderRadius: 12,
              background: "linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc)",
              color: "#07101a", fontWeight: 700, fontSize: 14,
              cursor: "pointer", fontFamily: "inherit",
              transition: "filter 0.15s ease",
            }}
            onMouseOver={(e) => { e.currentTarget.style.filter = "brightness(1.1)"; }}
            onMouseOut={(e) => { e.currentTarget.style.filter = ""; }}
          >
            Click me
          </button>
          <p style={{ marginTop: 12, fontSize: 12, color: "#5d6a83" }}>
            React state, counter survives HMR hot-swaps
          </p>
        </div>

        {/* Feature grid */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(150px,1fr))", gap: 12, marginBottom: 28 }}>
          {FEATURES.map((f) => (
            <div key={f.label} style={{
              background: "rgba(255,255,255,0.035)",
              border: "1px solid rgba(255,255,255,0.09)",
              borderRadius: 12, padding: "16px 14px",
            }}>
              <div style={{ fontSize: 22, marginBottom: 6 }}>{f.icon}</div>
              <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 3, color: "#e9eef7" }}>{f.label}</div>
              <div style={{ fontSize: 11.5, color: "#93a0b8" }}>{f.desc}</div>
            </div>
          ))}
        </div>

        {/* Build badge */}
        <div style={{
          display: "inline-flex", alignItems: "center", gap: 10,
          padding: "9px 16px",
          border: "1px solid rgba(255,255,255,0.09)",
          borderRadius: 999,
          background: "rgba(255,255,255,0.035)",
          fontSize: 12, color: "#93a0b8",
        }}>
          <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#4ade80", display: "inline-block", boxShadow: "0 0 0 3px rgba(74,222,128,.25)" }} />
          Production build · served on-device · zero backend
        </div>
      </div>
    </div>
  );
}
