import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Tabs from "@radix-ui/react-tabs";
import * as Tooltip from "@radix-ui/react-tooltip";
import * as Switch from "@radix-ui/react-switch";
import * as Slider from "@radix-ui/react-slider";
import * as Checkbox from "@radix-ui/react-checkbox";
import * as Accordion from "@radix-ui/react-accordion";
import * as Avatar from "@radix-ui/react-avatar";
import * as Progress from "@radix-ui/react-progress";
import { Button } from "./components/ui/button.jsx";
import { Badge } from "./components/ui/badge.jsx";
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from "./components/ui/card.jsx";
import { Alert, AlertTitle, AlertDescription } from "./components/ui/alert.jsx";
import { Input } from "./components/ui/input.jsx";
import { Label } from "./components/ui/label.jsx";
import { Separator } from "./components/ui/separator.jsx";
import { Skeleton } from "./components/ui/skeleton.jsx";
// aliased — the Radix section above imports the raw `* as Switch/Tabs` primitives.
import { Switch as ShadcnSwitch } from "./components/ui/switch.jsx";
import { Tabs as STabs, TabsList as STabsList, TabsTrigger as STabsTrigger, TabsContent as STabsContent } from "./components/ui/tabs.jsx";
import Live from "./Live.jsx";

/* ── inline-SVG icons (keeps the demo icon-library-free) ──────────────── */
const Icon = ({ d, className = "size-5" }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {Array.isArray(d) ? d.map((p, i) => <path key={i} d={p} />) : <path d={d} />}
  </svg>
);
const I = {
  spark: "M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7L12 3z",
  arrow: "M5 12h14M13 6l6 6-6 6",
  check: "M20 6L9 17l-5-5",
  chevron: "M6 9l6 6 6-6",
  trend: "M3 17l6-6 4 4 7-7",
  bolt: "M13 2L3 14h7l-1 8 10-12h-7l1-8z",
  bell: ["M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9", "M13.7 21a2 2 0 01-3.4 0"],
  info: ["M12 3a9 9 0 100 18 9 9 0 000-18z", "M12 11v5", "M12 8h.01"],
};

const AVATAR_IMG =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='80' height='80'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0' stop-color='%23818cf8'/%3E%3Cstop offset='1' stop-color='%235eead4'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='80' height='80' fill='url(%23g)'/%3E%3C/svg%3E";

/* ── shared chrome (pure Tailwind) ────────────────────────────────────── */
function Section({ eyebrow, title, blurb, children, cols = "sm:grid-cols-2 lg:grid-cols-3" }) {
  return (
    <section className="mt-16">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-[0.22em] text-indigo-300">{eyebrow}</div>
          <h2 className="mt-1 text-2xl font-bold tracking-tight text-white">{title}</h2>
          <p className="mt-1 max-w-2xl text-sm text-slate-400">{blurb}</p>
        </div>
      </div>
      <div className={`grid grid-cols-1 gap-4 ${cols}`}>{children}</div>
    </section>
  );
}
function Cell({ n, title, children }) {
  return (
    <div className="flex flex-col rounded-2xl border border-white/10 bg-white/[0.03] p-5 backdrop-blur transition hover:border-white/20">
      <div className="mb-4 flex items-center justify-between">
        <span className="text-xs font-medium text-slate-300">{title}</span>
        <span className="grid size-5 place-items-center rounded-md bg-white/5 text-[10px] font-semibold text-slate-400">{n}</span>
      </div>
      <div className="flex grow flex-wrap items-center gap-3">{children}</div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════════
   1 · TEN COMPONENTS — PURE TAILWIND (utility classes only, no library)
   ════════════════════════════════════════════════════════════════════════ */
function PureButtons() {
  const base = "inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold transition active:scale-[0.97]";
  return (
    <>
      <button className={`${base} bg-indigo-500 text-white shadow-lg shadow-indigo-500/30 hover:bg-indigo-400`}>Primary</button>
      <button className={`${base} border border-white/15 bg-white/5 text-slate-100 hover:bg-white/10`}>Outline</button>
      <button className={`${base} text-slate-300 hover:bg-white/5 hover:text-white`}>Ghost</button>
    </>
  );
}
function PureBadges() {
  return (
    <>
      <span className="rounded-full bg-teal-500/15 px-2.5 py-0.5 text-xs font-medium text-teal-300">Stable</span>
      <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-300">Beta</span>
      <span className="rounded-full bg-rose-500/15 px-2.5 py-0.5 text-xs font-medium text-rose-300">Deprecated</span>
      <span className="rounded-full border border-white/15 px-2.5 py-0.5 text-xs font-medium text-slate-300">v3.4</span>
    </>
  );
}
function PureAlert() {
  return (
    <div className="flex w-full gap-3 rounded-xl border border-indigo-400/20 bg-indigo-500/10 p-3">
      <Icon d={I.info} className="size-5 shrink-0 text-indigo-300" />
      <div>
        <div className="text-sm font-semibold text-white">Heads up</div>
        <div className="text-xs text-slate-300">Everything here compiled on-device — no backend.</div>
      </div>
    </div>
  );
}
function PureAvatars() {
  const people = [["from-indigo-500 to-violet-500", "VA"], ["from-teal-500 to-emerald-500", "JS"], ["from-rose-500 to-orange-500", "KP"]];
  return (
    <div className="flex items-center -space-x-2">
      {people.map(([g, t]) => (
        <span key={t} className={`grid size-9 place-items-center rounded-full bg-gradient-to-br ${g} text-xs font-semibold text-white ring-2 ring-slate-950`}>{t}</span>
      ))}
      <span className="grid size-9 place-items-center rounded-full bg-white/10 text-xs font-semibold text-slate-300 ring-2 ring-slate-950">+6</span>
    </div>
  );
}
function PureProgress() {
  return (
    <div className="w-full">
      <div className="mb-1.5 flex justify-between text-xs text-slate-400"><span>Build</span><span>68%</span></div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
        <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-teal-400" style={{ width: "68%" }} />
      </div>
    </div>
  );
}
function PureToggle() {
  const [on, setOn] = useState(true);
  return (
    <button onClick={() => setOn((v) => !v)} className="flex w-full items-center justify-between text-sm text-slate-200">
      Notifications
      <span className={`relative h-6 w-11 rounded-full transition ${on ? "bg-indigo-500" : "bg-slate-600"}`}>
        <span className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-all ${on ? "left-[1.375rem]" : "left-0.5"}`} />
      </span>
    </button>
  );
}
function PureInput() {
  return (
    <label className="w-full text-sm">
      <span className="mb-1 block text-xs font-medium text-slate-400">Email</span>
      <input type="email" placeholder="you@edge.dev" className="w-full rounded-lg border border-white/10 bg-slate-950/40 px-3 py-2 text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-indigo-400/60 focus:ring-2 focus:ring-indigo-400/20" />
    </label>
  );
}
function PurePagination() {
  const [page, setPage] = useState(2);
  return (
    <div className="flex items-center gap-1">
      <button onClick={() => setPage((p) => Math.max(1, p - 1))} className="rounded-lg px-2 py-1 text-sm text-slate-400 hover:bg-white/5 hover:text-white">‹</button>
      {[1, 2, 3, 4].map((p) => (
        <button key={p} onClick={() => setPage(p)} className={`size-8 rounded-lg text-sm font-medium transition ${page === p ? "bg-indigo-500 text-white" : "text-slate-300 hover:bg-white/5"}`}>{p}</button>
      ))}
      <button onClick={() => setPage((p) => Math.min(4, p + 1))} className="rounded-lg px-2 py-1 text-sm text-slate-400 hover:bg-white/5 hover:text-white">›</button>
    </div>
  );
}
function PureSegmented() {
  const [v, setV] = useState("day");
  return (
    <div className="inline-flex rounded-xl border border-white/10 bg-slate-950/40 p-1">
      {["day", "week", "month"].map((o) => (
        <button key={o} onClick={() => setV(o)} className={`rounded-lg px-3 py-1 text-sm font-medium capitalize transition ${v === o ? "bg-white/10 text-white shadow" : "text-slate-400 hover:text-slate-200"}`}>{o}</button>
      ))}
    </div>
  );
}
function PureStat() {
  return (
    <div className="w-full">
      <div className="flex items-center justify-between">
        <span className="grid size-9 place-items-center rounded-lg bg-indigo-500/15 text-indigo-300"><Icon d={I.bolt} className="size-5" /></span>
        <span className="inline-flex items-center gap-1 text-xs font-medium text-teal-400"><Icon d={I.trend} className="size-3.5" /> +8%</span>
      </div>
      <div className="mt-3 text-2xl font-bold tracking-tight text-white">2.4k/s</div>
      <div className="text-xs uppercase tracking-wide text-slate-400">Throughput</div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════════
   2 · TEN COMPONENTS — RADIX UI primitives, styled with Tailwind
   ════════════════════════════════════════════════════════════════════════ */
const trig = "inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-sm font-medium text-slate-100 outline-none transition hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-indigo-400/60";

function RxDialog() {
  return (
    <Dialog.Root>
      <Dialog.Trigger className={trig}>Open dialog</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm data-[state=open]:animate-pop-in" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-white/10 bg-slate-900 p-6 shadow-2xl outline-none data-[state=open]:animate-pop-in">
          <Dialog.Title className="text-base font-semibold text-white">Deploy to edge</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-slate-400">This ships your latest build to all 9 regions. Continue?</Dialog.Description>
          <div className="mt-5 flex justify-end gap-2">
            <Dialog.Close className={trig}>Cancel</Dialog.Close>
            <Dialog.Close className="rounded-lg bg-indigo-500 px-3.5 py-2 text-sm font-semibold text-white transition hover:bg-indigo-400">Deploy</Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
function RxDropdown() {
  const item = "flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-sm text-slate-200 outline-none transition data-[highlighted]:bg-white/10";
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className={trig}>Options <Icon d={I.chevron} className="size-4" /></DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content sideOffset={6} className="z-50 min-w-[12rem] rounded-xl border border-white/10 bg-slate-900 p-1 shadow-xl data-[state=open]:animate-pop-in">
          <DropdownMenu.Item className={item}>Profile <span className="text-xs text-slate-500">⌘P</span></DropdownMenu.Item>
          <DropdownMenu.Item className={item}>Billing</DropdownMenu.Item>
          <DropdownMenu.Item className={item}>Settings</DropdownMenu.Item>
          <DropdownMenu.Separator className="my-1 h-px bg-white/10" />
          <DropdownMenu.Item className="flex cursor-pointer rounded-lg px-2.5 py-1.5 text-sm text-rose-300 outline-none transition data-[highlighted]:bg-rose-500/15">Sign out</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
function RxTabs() {
  const t = "rounded-md px-3 py-1 text-sm font-medium text-slate-400 outline-none transition data-[state=active]:bg-white/10 data-[state=active]:text-white";
  return (
    <Tabs.Root defaultValue="code" className="w-full">
      <Tabs.List className="inline-flex rounded-lg border border-white/10 bg-slate-950/40 p-1">
        <Tabs.Trigger value="code" className={t}>Code</Tabs.Trigger>
        <Tabs.Trigger value="build" className={t}>Build</Tabs.Trigger>
        <Tabs.Trigger value="ship" className={t}>Ship</Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="code" className="mt-3 text-sm text-slate-300 outline-none">Write JSX — Vite transforms it on-device.</Tabs.Content>
      <Tabs.Content value="build" className="mt-3 text-sm text-slate-300 outline-none">esbuild + Tailwind JIT, all in the tab.</Tabs.Content>
      <Tabs.Content value="ship" className="mt-3 text-sm text-slate-300 outline-none">Preview streams straight to the iframe.</Tabs.Content>
    </Tabs.Root>
  );
}
function RxTooltip() {
  return (
    <Tooltip.Provider delayDuration={120}>
      <Tooltip.Root>
        <Tooltip.Trigger className={trig}>Hover me</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content sideOffset={6} className="z-50 rounded-lg bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900 shadow-lg data-[state=delayed-open]:animate-pop-in">
            Ships in ~12 ms
            <Tooltip.Arrow className="fill-white" />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
function RxSwitch() {
  return (
    <label className="flex w-full items-center justify-between text-sm text-slate-200">
      Auto-scale
      <Switch.Root defaultChecked className="relative h-6 w-11 rounded-full bg-slate-600 outline-none transition data-[state=checked]:bg-indigo-500 focus-visible:ring-2 focus-visible:ring-indigo-400/60">
        <Switch.Thumb className="block size-5 translate-x-0.5 rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-[1.375rem]" />
      </Switch.Root>
    </label>
  );
}
function RxSlider() {
  return (
    <Slider.Root defaultValue={[40]} max={100} step={1} className="relative flex h-5 w-full touch-none select-none items-center">
      <Slider.Track className="relative h-1.5 w-full grow rounded-full bg-white/10">
        <Slider.Range className="absolute h-full rounded-full bg-indigo-500" />
      </Slider.Track>
      <Slider.Thumb className="block size-4 rounded-full border border-indigo-300 bg-white shadow outline-none transition focus-visible:ring-2 focus-visible:ring-indigo-400/60" aria-label="Volume" />
    </Slider.Root>
  );
}
function RxCheckbox() {
  return (
    <label className="flex items-center gap-2.5 text-sm text-slate-200">
      <Checkbox.Root defaultChecked className="grid size-5 place-items-center rounded-md border border-white/15 bg-white/5 outline-none transition data-[state=checked]:border-indigo-500 data-[state=checked]:bg-indigo-500 focus-visible:ring-2 focus-visible:ring-indigo-400/60">
        <Checkbox.Indicator><Icon d={I.check} className="size-3.5 text-white" /></Checkbox.Indicator>
      </Checkbox.Root>
      Deploy on push
    </label>
  );
}
function RxAccordion() {
  const items = [
    ["i1", "What runs on-device?", "Vite, esbuild and Tailwind's JIT — the whole toolchain, in your tab."],
    ["i2", "Is there a backend?", "None. The engine is a virtual Node runtime over an in-browser FS."],
  ];
  return (
    <Accordion.Root type="single" collapsible defaultValue="i1" className="w-full">
      {items.map(([v, q, a]) => (
        <Accordion.Item key={v} value={v} className="border-b border-white/10">
          <Accordion.Header>
            <Accordion.Trigger className="group flex w-full items-center justify-between py-2.5 text-left text-sm font-medium text-slate-200 outline-none">
              {q}
              <Icon d={I.chevron} className="size-4 shrink-0 text-slate-400 transition-transform group-data-[state=open]:rotate-180" />
            </Accordion.Trigger>
          </Accordion.Header>
          <Accordion.Content className="overflow-hidden text-sm text-slate-400 data-[state=open]:animate-accordion-down data-[state=closed]:animate-accordion-up">
            <div className="pb-2.5">{a}</div>
          </Accordion.Content>
        </Accordion.Item>
      ))}
    </Accordion.Root>
  );
}
function RxAvatar() {
  return (
    <div className="flex items-center gap-3">
      <Avatar.Root className="inline-flex size-11 select-none items-center justify-center overflow-hidden rounded-full align-middle">
        <Avatar.Image className="size-full object-cover" src={AVATAR_IMG} alt="VA" />
        <Avatar.Fallback delayMs={0} className="grid size-full place-items-center bg-indigo-500/20 text-sm font-semibold text-indigo-200">VA</Avatar.Fallback>
      </Avatar.Root>
      <Avatar.Root className="inline-flex size-11 select-none items-center justify-center overflow-hidden rounded-full align-middle">
        {/* no <Avatar.Image> → Radix renders the initials fallback */}
        <Avatar.Fallback delayMs={0} className="grid size-full place-items-center bg-teal-500/20 text-sm font-semibold text-teal-200">JS</Avatar.Fallback>
      </Avatar.Root>
    </div>
  );
}
function RxProgress() {
  const [pct, setPct] = useState(12);
  useEffect(() => {
    const t = setTimeout(() => setPct(74), 350);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="w-full">
      <div className="mb-1.5 flex justify-between text-xs text-slate-400"><span>Indexing</span><span>{pct}%</span></div>
      <Progress.Root value={pct} className="relative h-2.5 w-full overflow-hidden rounded-full bg-white/10">
        <Progress.Indicator className="size-full bg-gradient-to-r from-indigo-500 to-teal-400 transition-transform duration-700 ease-out" style={{ transform: `translateX(-${100 - pct}%)` }} />
      </Progress.Root>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════════
   page
   ════════════════════════════════════════════════════════════════════════ */
export default function App() {
  return (
    <div className="relative z-10">
      {/* ── header (pure Tailwind) ───────────────────────────────────── */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-slate-950/60 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-6 py-3.5">
          <div className="grid size-9 place-items-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-lg shadow-indigo-500/30"><Icon d={I.spark} /></div>
          <div className="leading-tight">
            <div className="text-sm font-bold tracking-tight text-white">FlowFoundry</div>
            <div className="text-[10px] uppercase tracking-[0.2em] text-slate-400">Tailwind · Radix · shadcn</div>
          </div>
          <nav className="ml-6 hidden items-center gap-1 md:flex">
            {["Components", "Docs", "Pricing"].map((x) => (
              <a key={x} href="#" className="rounded-lg px-3 py-1.5 text-sm text-slate-300 transition hover:bg-white/5 hover:text-white">{x}</a>
            ))}
          </nav>
          <div className="flex-1" />
          <a href="#" className="rounded-lg px-3 py-1.5 text-sm text-slate-300 transition hover:bg-white/5 hover:text-white">Sign in</a>
          <a href="#" className="rounded-lg bg-indigo-500 px-3.5 py-2 text-sm font-semibold text-white shadow-lg shadow-indigo-500/30 transition hover:bg-indigo-400">Get started</a>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 pb-24">
        {/* ── hero (pure Tailwind) ───────────────────────────────────── */}
        <section className="animate-fade-up pt-16 sm:pt-24">
          <div className="mb-4"><Live /></div>
          <h1 className="max-w-3xl text-4xl font-extrabold leading-[1.05] tracking-tight text-white sm:text-6xl">
            One page, three styling stacks,{" "}
            <span className="bg-gradient-to-r from-indigo-400 via-teal-300 to-violet-400 bg-clip-text text-transparent">all compiled in your tab</span>
          </h1>
          <p className="mt-5 max-w-2xl text-base leading-relaxed text-slate-400">
            The layout is <span className="font-medium text-slate-200">pure Tailwind</span>. Below: <span className="font-medium text-slate-200">10 components in pure Tailwind</span>,
            <span className="font-medium text-slate-200"> 10 built on Radix UI</span> primitives, and <span className="font-medium text-slate-200">10 from the shadcn/ui collection</span> — Vite + Tailwind + Radix
            all installed from npm and compiled on-device by FoundryNodeEngine.
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            {["Vite 7", "React 19", "Tailwind v3", "Radix UI", "shadcn/ui", "JIT", "HMR"].map((t) => (
              <span key={t} className="inline-flex items-center rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-slate-300">{t}</span>
            ))}
          </div>
        </section>

        {/* ── 1 · pure Tailwind ──────────────────────────────────────── */}
        <Section eyebrow="Section 01" title="10 components · Pure Tailwind" blurb="Nothing but utility classes — no component library. Each tile is plain JSX styled inline.">
          <Cell n="01" title="Buttons"><PureButtons /></Cell>
          <Cell n="02" title="Badges"><PureBadges /></Cell>
          <Cell n="03" title="Alert"><PureAlert /></Cell>
          <Cell n="04" title="Avatar stack"><PureAvatars /></Cell>
          <Cell n="05" title="Progress"><PureProgress /></Cell>
          <Cell n="06" title="Toggle"><PureToggle /></Cell>
          <Cell n="07" title="Input"><PureInput /></Cell>
          <Cell n="08" title="Pagination"><PurePagination /></Cell>
          <Cell n="09" title="Segmented"><PureSegmented /></Cell>
          <Cell n="10" title="Stat"><PureStat /></Cell>
        </Section>

        {/* ── 2 · Radix UI ───────────────────────────────────────────── */}
        <Section eyebrow="Section 02" title="10 components · Tailwind + Radix UI" blurb="Unstyled, accessible Radix primitives (real focus management, ARIA, portals) styled with Tailwind classes.">
          <Cell n="01" title="Dialog"><RxDialog /></Cell>
          <Cell n="02" title="Dropdown menu"><RxDropdown /></Cell>
          <Cell n="03" title="Tabs"><RxTabs /></Cell>
          <Cell n="04" title="Tooltip"><RxTooltip /></Cell>
          <Cell n="05" title="Switch"><RxSwitch /></Cell>
          <Cell n="06" title="Slider"><RxSlider /></Cell>
          <Cell n="07" title="Checkbox"><RxCheckbox /></Cell>
          <Cell n="08" title="Accordion"><RxAccordion /></Cell>
          <Cell n="09" title="Avatar"><RxAvatar /></Cell>
          <Cell n="10" title="Progress"><RxProgress /></Cell>
        </Section>

        {/* ── 3 · shadcn/ui (10 components from the collection) ───────── */}
        <Section eyebrow="Section 03" title="10 components · shadcn/ui" blurb="Copied straight from the shadcn collection — Radix + class-variance-authority on the design-token theme (hsl(var(--token))).">
          <Cell n="01" title="Button">
            <Button>Default</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="destructive">Delete</Button>
            <Button variant="outline">Outline</Button>
            <Button variant="ghost">Ghost</Button>
            <Button asChild variant="link"><a href="#">Link ↗</a></Button>
          </Cell>

          <Cell n="02" title="Badge">
            <Badge>Default</Badge>
            <Badge variant="secondary">Secondary</Badge>
            <Badge variant="destructive">Destructive</Badge>
            <Badge variant="outline">Outline</Badge>
          </Cell>

          <Cell n="03" title="Card">
            <Card className="w-full">
              <CardHeader className="p-4">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base">Edge plan</CardTitle>
                  <Badge variant="secondary">Popular</Badge>
                </div>
                <CardDescription>Token-themed, on-device.</CardDescription>
              </CardHeader>
              <CardContent className="p-4 pt-0">
                <div className="text-2xl font-bold text-foreground">$0<span className="text-sm font-normal text-muted-foreground">/mo</span></div>
              </CardContent>
              <CardFooter className="p-4 pt-0"><Button size="sm" className="w-full">Choose</Button></CardFooter>
            </Card>
          </Cell>

          <Cell n="04" title="Alert">
            <Alert>
              <Icon d={I.info} className="size-4" />
              <AlertTitle>On-device</AlertTitle>
              <AlertDescription>Compiled in your browser tab — no backend.</AlertDescription>
            </Alert>
          </Cell>

          <Cell n="05" title="Input">
            <Input type="email" placeholder="you@edge.dev" />
          </Cell>

          <Cell n="06" title="Label + Input">
            <div className="grid w-full gap-1.5">
              <Label htmlFor="email-sc">Email</Label>
              <Input id="email-sc" type="email" placeholder="you@edge.dev" />
            </div>
          </Cell>

          <Cell n="07" title="Separator">
            <div className="w-full text-sm">
              <div className="font-medium text-foreground">shadcn/ui</div>
              <div className="text-muted-foreground">Beautifully designed components.</div>
              <Separator className="my-3" />
              <div className="flex h-5 items-center gap-3 text-xs text-muted-foreground">
                <span>Docs</span>
                <Separator orientation="vertical" />
                <span>Source</span>
                <Separator orientation="vertical" />
                <span>API</span>
              </div>
            </div>
          </Cell>

          <Cell n="08" title="Skeleton">
            <div className="flex w-full items-center gap-3">
              <Skeleton className="size-10 rounded-full" />
              <div className="grid flex-1 gap-2">
                <Skeleton className="h-3 w-3/4" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            </div>
          </Cell>

          <Cell n="09" title="Switch">
            <div className="flex items-center gap-2.5">
              <ShadcnSwitch id="airplane" defaultChecked />
              <Label htmlFor="airplane">Airplane mode</Label>
            </div>
          </Cell>

          <Cell n="10" title="Tabs">
            <STabs defaultValue="acc" className="w-full">
              <STabsList>
                <STabsTrigger value="acc">Account</STabsTrigger>
                <STabsTrigger value="pw">Password</STabsTrigger>
              </STabsList>
              <STabsContent value="acc" className="text-sm text-muted-foreground">Make changes to your account here.</STabsContent>
              <STabsContent value="pw" className="text-sm text-muted-foreground">Change your password here.</STabsContent>
            </STabs>
          </Cell>
        </Section>

        <footer className="mt-20 border-t border-white/10 pt-8 text-center text-xs text-slate-500">
          30 components · 10 pure Tailwind + 10 Radix UI + 10 shadcn/ui · rendered live on-device by <span className="font-medium text-slate-300">FoundryNodeEngine</span>
        </footer>
      </main>
    </div>
  );
}
