import { useState } from "react";

export default function App() {
  const [n, setN] = useState(0);
  return (
    <div style={{ fontFamily: "system-ui", padding: 32, background: "#0b1020", color: "#dfe", minHeight: "100vh" }}>
      <h1>Vite + React — built inside your browser 🎉</h1>
      <p>This bundle was produced by a real <code>vite build</code> running on FoundryNodeEngine.</p>
      <button onClick={() => setN(n + 1)} style={{ fontSize: 16, padding: "8px 16px" }}>count is {n}</button>
    </div>
  );
}
