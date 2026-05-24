import { createSignal } from "solid-js";
export default function App() {
  const [count, setCount] = createSignal(0);
  return (
    <div style={{ "font-family": "ui-monospace, monospace", padding: "24px" }}>
      <h2>Solid + Vite in the browser 🎉</h2>
      <button onClick={() => setCount(count() + 1)}>count is {count()}</button>
      <p>Edit src/App.jsx — HMR should hot-swap without a reload.</p>
    </div>
  );
}
