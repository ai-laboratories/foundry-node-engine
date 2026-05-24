import { useState } from "react";
import { Button } from "./components/ui/button.jsx";
export default function App() {
  const [n, setN] = useState(0);
  return (
    <div className="p-6 font-mono">
      <h2 className="text-xl font-bold text-slate-900">shadcn + Tailwind in the browser 🎉</h2>
      <div className="mt-4 flex gap-3">
        <Button onClick={() => setN(n + 1)}>count is {n}</Button>
        <Button variant="outline" onClick={() => setN(0)}>reset</Button>
      </div>
      <p className="mt-4 text-sm text-slate-500">A shadcn Button (Radix Slot + CVA) styled by Tailwind utilities. Edit src/App.jsx — HMR hot-swaps it.</p>
    </div>
  );
}
