import React, { useState } from "react";
// Edit this file while the dev server runs — Vite's HMR (over the FNE WebSocket
// bridge, P14b/P14c) should hot-swap the component without losing `count`.
export default function App() {
  const [count, setCount] = useState(0);
  return (
    <div style={{ fontFamily: "ui-monospace, monospace", padding: 24, color: "#dfe", background: "#0a0d14" }}>
      <h2 style={{ color: "#7cf" }}>Vite + React (HMR)</h2>
      <p>Edit <code>src/App.jsx</code> — the change hot-swaps without a reload.</p>
      <button onClick={() => setCount((c) => c + 1)}>count is {count}</button>
    </div>
  );
}
