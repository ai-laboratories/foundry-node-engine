import { useState } from "react";
export default function App() {
  const [n, setN] = useState(0);
  return (
    <div style={{ fontFamily: "ui-monospace, monospace", padding: 24 }}>
      <h2>React + Vite in the browser 🎉</h2>
      <button onClick={() => setN(n + 1)}>count is {n}</button>
      <p>Edit src/App.jsx — HMR should hot-swap without a reload.</p>
    </div>
  );
}
