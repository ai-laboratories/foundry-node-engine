import { useState } from "react";

// HMR target. The "✎ Edit source live" button rewrites THIS file (not App.jsx),
// so the whole showcase stays mounted while just this badge hot-swaps — and the
// counter state below survives the swap, which is the react-refresh HMR proof.
export default function Live() {
  const [n, setN] = useState(0);
  return (
    <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-slate-300">
      <span className="size-1.5 animate-pulse rounded-full bg-teal-400" />
      Live · edit me
      <button onClick={() => setN((c) => c + 1)} className="rounded-md bg-white/10 px-2 py-0.5 font-medium text-white transition hover:bg-white/20">
        count is {n}
      </button>
    </div>
  );
}
