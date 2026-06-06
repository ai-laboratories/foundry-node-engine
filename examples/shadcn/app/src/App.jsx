import { useState } from "react";

// Tiny inline-SVG icon helper — keeps the demo dependency-free (no icon library).
const Icon = ({ d, className = "size-5" }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {Array.isArray(d) ? d.map((p, i) => <path key={i} d={p} />) : <path d={d} />}
  </svg>
);
const I = {
  spark: "M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7L12 3z",
  bolt: "M13 2L3 14h7l-1 8 10-12h-7l1-8z",
  arrow: "M5 12h14M13 6l6 6-6 6",
  check: "M20 6L9 17l-5-5",
  trend: "M3 17l6-6 4 4 7-7",
  globe: ["M12 3a9 9 0 100 18 9 9 0 000-18z", "M3 12h18", "M12 3c2.5 2.5 2.5 15.5 0 18M12 3c-2.5 2.5-2.5 15.5 0 18"],
  shield: ["M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6l7-3z", "M9 12l2 2 4-4"],
  cpu: ["M6 6h12v12H6z", "M9 9h6v6H9z", "M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2"],
};

const STATS = [
  { label: "Edge workers", value: "128", delta: "+12%", icon: I.cpu },
  { label: "Throughput", value: "2.4k/s", delta: "+8%", icon: I.bolt },
  { label: "Regions", value: "9", delta: "live", icon: I.globe },
  { label: "Uptime", value: "99.98%", delta: "30d", icon: I.shield },
];
const FEATURES = [
  { icon: I.bolt, title: "On-device builds", body: "Vite + React + Tailwind installed from npm and compiled in the tab — no backend." },
  { icon: I.shield, title: "Token-light theming", body: "A handful of utility classes and Tailwind's palette — recolor by editing classes." },
  { icon: I.globe, title: "Fully responsive", body: "One grid, fluid type, and Tailwind breakpoints — looks right from phone to wide." },
];
const TABS = [
  { id: "overview", label: "Overview", body: "Pure Tailwind utilities — no component library, no Radix. Every element here is plain JSX styled with class names." },
  { id: "pricing", label: "Pricing", body: "Compose cards, badges and buttons straight from the utility classes. The JIT engine emits only what you use." },
  { id: "activity", label: "Activity", body: "React state drives the UI; edit this file and it hot-swaps in the iframe while the counter below survives (HMR)." },
];

function Btn({ children, variant = "primary", ...p }) {
  const base = "inline-flex items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold transition active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/70";
  const styles = {
    primary: "bg-indigo-500 text-white shadow-lg shadow-indigo-500/30 hover:bg-indigo-400",
    outline: "border border-white/15 bg-white/5 text-slate-100 hover:bg-white/10",
    ghost: "text-slate-300 hover:bg-white/5 hover:text-white",
  };
  return <button className={`${base} ${styles[variant]}`} {...p}>{children}</button>;
}
const Chip = ({ children }) => (
  <span className="inline-flex items-center rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-slate-300">{children}</span>
);

export default function App() {
  const [count, setCount] = useState(0);
  const [tab, setTab] = useState("overview");
  const [on, setOn] = useState(true);

  return (
    <div className="relative z-10">
      {/* ── header ─────────────────────────────────────────────── */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-slate-950/60 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-6 py-3.5">
          <div className="grid size-9 place-items-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-lg shadow-indigo-500/30">
            <Icon d={I.spark} />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-bold tracking-tight text-white">FlowFoundry</div>
            <div className="text-[10px] uppercase tracking-[0.2em] text-slate-400">Pure Tailwind · v3</div>
          </div>
          <nav className="ml-6 hidden items-center gap-1 md:flex">
            {["Product", "Docs", "Pricing"].map((x) => (
              <a key={x} href="#" className="rounded-lg px-3 py-1.5 text-sm text-slate-300 transition hover:bg-white/5 hover:text-white">{x}</a>
            ))}
          </nav>
          <div className="flex-1" />
          <Btn variant="ghost">Sign in</Btn>
          <Btn>Get started</Btn>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 pb-24">
        {/* ── hero ─────────────────────────────────────────────── */}
        <section className="animate-fade-up pt-16 sm:pt-24">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-slate-300">
            <span className="size-1.5 animate-pulse rounded-full bg-teal-400" /> Running on-device, no server
          </div>
          <h1 className="max-w-3xl text-4xl font-extrabold leading-[1.05] tracking-tight text-white sm:text-6xl">
            A real UI,{" "}
            <span className="bg-gradient-to-r from-indigo-400 via-teal-300 to-violet-400 bg-clip-text text-transparent">built in your browser tab</span>
          </h1>
          <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-400">
            This page is plain React styled with <span className="font-medium text-slate-200">pure Tailwind</span> — no Radix, no
            component kit. Vite + Tailwind were installed from npm and compiled on-device by FoundryNodeEngine.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <Btn>Start building <Icon d={I.arrow} className="size-4" /></Btn>
            <Btn variant="outline">View components</Btn>
          </div>
          <div className="mt-6 flex flex-wrap gap-2">
            {["Vite 7", "React 19", "Tailwind v3", "JIT", "zero backend", "HMR"].map((t) => <Chip key={t}>{t}</Chip>)}
          </div>
        </section>

        {/* ── stats ────────────────────────────────────────────── */}
        <section className="mt-16 grid grid-cols-2 gap-4 lg:grid-cols-4">
          {STATS.map((s) => (
            <div key={s.label} className="group rounded-2xl border border-white/10 bg-white/5 p-5 backdrop-blur transition hover:border-white/20 hover:bg-white/[0.07]">
              <div className="flex items-center justify-between">
                <div className="grid size-9 place-items-center rounded-lg bg-indigo-500/15 text-indigo-300"><Icon d={s.icon} className="size-5" /></div>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-teal-400"><Icon d={I.trend} className="size-3.5" /> {s.delta}</span>
              </div>
              <div className="mt-4 text-2xl font-bold tracking-tight text-white">{s.value}</div>
              <div className="text-xs uppercase tracking-wide text-slate-400">{s.label}</div>
            </div>
          ))}
        </section>

        {/* ── interactive panel (tabs + counter + toggle) ──────── */}
        <section className="mt-16 grid gap-6 lg:grid-cols-5">
          <div className="rounded-2xl border border-white/10 bg-white/5 p-6 backdrop-blur lg:col-span-3">
            <div className="inline-flex rounded-xl border border-white/10 bg-slate-950/40 p-1">
              {TABS.map((t) => (
                <button key={t.id} onClick={() => setTab(t.id)}
                  className={`rounded-lg px-3.5 py-1.5 text-sm font-medium transition ${tab === t.id ? "bg-white/10 text-white shadow" : "text-slate-400 hover:text-slate-200"}`}>
                  {t.label}
                </button>
              ))}
            </div>
            <p className="mt-5 min-h-[3.5rem] text-sm leading-relaxed text-slate-300">{TABS.find((t) => t.id === tab).body}</p>
            <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-white/10 pt-5">
              <Btn onClick={() => setCount((c) => c + 1)}>count is {count}</Btn>
              <Btn variant="outline" onClick={() => setCount(0)}>reset</Btn>
              <span className="text-xs text-slate-500">state survives an HMR edit</span>
            </div>
          </div>

          {/* a "pro" card with gradient + toggle */}
          <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-indigo-500/20 via-slate-900 to-slate-900 p-6 lg:col-span-2">
            <div className="pointer-events-none absolute -right-10 -top-10 size-40 rounded-full bg-violet-500/20 blur-3xl" />
            <div className="flex items-center gap-2 text-white"><Icon d={I.spark} className="size-5 text-indigo-300" /><span className="font-semibold">Pro</span></div>
            <div className="mt-3 text-3xl font-bold tracking-tight text-white">$0<span className="text-base font-normal text-slate-400">/mo on-device</span></div>
            <div className="mt-5 space-y-2.5 text-sm text-slate-300">
              {["Unlimited edge workers", "Priority scheduling", "Live preview + HMR"].map((f) => (
                <div key={f} className="flex items-center gap-2"><Icon d={I.check} className="size-4 text-teal-400" /> {f}</div>
              ))}
            </div>
            <button onClick={() => setOn((v) => !v)} className="mt-6 flex w-full items-center justify-between rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm text-slate-200 transition hover:bg-white/10">
              Auto-scale
              <span className={`relative h-5 w-9 rounded-full transition ${on ? "bg-indigo-500" : "bg-slate-600"}`}>
                <span className={`absolute top-0.5 size-4 rounded-full bg-white transition-all ${on ? "left-[1.125rem]" : "left-0.5"}`} />
              </span>
            </button>
          </div>
        </section>

        {/* ── features ─────────────────────────────────────────── */}
        <section className="mt-16 grid gap-6 md:grid-cols-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="rounded-2xl border border-white/10 bg-white/5 p-6 backdrop-blur transition hover:-translate-y-0.5 hover:border-white/20">
              <div className="grid size-11 place-items-center rounded-xl bg-gradient-to-br from-indigo-500/25 to-teal-500/20 text-indigo-200"><Icon d={f.icon} /></div>
              <h3 className="mt-4 font-semibold text-white">{f.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-400">{f.body}</p>
            </div>
          ))}
        </section>

        <footer className="mt-20 border-t border-white/10 pt-8 text-center text-xs text-slate-500">
          Rendered live on-device by <span className="font-medium text-slate-300">FoundryNodeEngine</span> · FlowFoundry · AI Laboratories
        </footer>
      </main>
    </div>
  );
}
