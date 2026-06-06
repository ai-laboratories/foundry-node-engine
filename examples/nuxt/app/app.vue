<template>
  <div class="ff-root">
    <!-- ── brand bar ──────────────────────────────────────────────────── -->
    <header class="ff-header">
      <span class="ff-wordmark">FlowFoundry</span>
      <div class="ff-header-divider"></div>
      <span class="ff-diams-pill">DIAMS</span>
      <div class="ff-header-spacer"></div>
      <span class="ff-by">by AI Laboratories</span>
    </header>

    <!-- ── hero ──────────────────────────────────────────────────────── -->
    <section class="ff-hero">
      <p class="ff-eyebrow">FoundryNodeEngine · Nuxt 4 · SQLite</p>
      <h1 class="ff-title"><span class="ff-grad">Nuxt 4</span> SQLite Demo</h1>
      <p class="ff-subtitle">
        Full-stack SSR in the browser tab, no backend. Data written to
        <code>/project/app.db</code> via the FoundryNodeEngine SQLite bridge.
      </p>
    </section>

    <!-- ── main card ─────────────────────────────────────────────────── -->
    <main class="ff-card">
      <!-- status bar -->
      <div class="ff-status-bar">
        <span class="ff-status-dot" :class="statusKind"></span>
        <span class="ff-status-txt">{{ status }}</span>
      </div>

      <!-- add row form -->
      <form class="ff-form" @submit.prevent="submit">
        <input
          v-model="name"
          class="ff-input"
          placeholder="Enter a record name…"
          autocomplete="off"
        />
        <button class="ff-btn ff-btn-primary" type="submit">Add row</button>
        <button class="ff-btn" type="button" @click="requestRows">Refresh</button>
      </form>

      <!-- rows table -->
      <div class="ff-table-wrap">
        <table class="ff-table" v-if="rows.length">
          <thead>
            <tr>
              <th>#</th>
              <th>Name</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.id">
              <td class="ff-td-id">{{ row.id }}</td>
              <td>{{ row.value }}</td>
            </tr>
          </tbody>
        </table>
        <div class="ff-empty" v-else>
          <span class="ff-empty-icon">◻</span>
          <span>No records yet, add one above.</span>
        </div>
      </div>

      <!-- db meta -->
      <div class="ff-meta" v-if="dbSize">
        <span class="ff-meta-label">DB size</span>
        <span class="ff-meta-val">{{ dbSize }} bytes</span>
        <span class="ff-meta-label">path</span>
        <span class="ff-meta-val ff-mono">/project/app.db</span>
        <span class="ff-meta-label">rows</span>
        <span class="ff-meta-val">{{ rows.length }}</span>
      </div>
    </main>

    <!-- ── footer ────────────────────────────────────────────────────── -->
    <footer class="ff-footer">
      © 2026 AI Laboratories, Vasile Alecu, United Kingdom ·
      Distributed Intelligence &amp; Automation Management System (DIAMS)
    </footer>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';

const name = ref('');
const rows = ref([]);
const status = ref('Connecting to SQLite bridge…');
const statusKind = ref('');
const dbSize = ref(0);

const requestRows = () => window.parent.postMessage({ __fp: { type: 'sqlite', action: 'list' } }, '*');

const submit = () => {
  const trimmed = name.value.trim();
  if (!trimmed) return;
  status.value = 'Saving…';
  statusKind.value = '';
  window.parent.postMessage({ __fp: { type: 'sqlite', action: 'add', name: trimmed } }, '*');
  name.value = '';
};

const onMessage = (event) => {
  const resp = event.data?.__fneSqlite;
  if (!resp) return;
  if (!resp.ok) {
    status.value = `Error: ${resp.error}`;
    statusKind.value = 'bad';
    return;
  }
  rows.value = resp.rows?.[0]?.values?.map(([id, value]) => ({ id, value })) ?? [];
  dbSize.value = resp.dbSize || 0;
  status.value = resp.action === 'add'
    ? `Row saved ✓, ${rows.value.length} records in database`
    : `Loaded ${rows.value.length} records from /project/app.db`;
  statusKind.value = 'good';
};

onMounted(() => {
  window.addEventListener('message', onMessage);
  requestRows();
});

onBeforeUnmount(() => window.removeEventListener('message', onMessage));
</script>

<style>
/* ── reset ───────────────────────────────────────────────────────────── */
*, *::before, *::after { margin: 0; padding: 0; box-sizing: border-box; }

/* ── tokens ──────────────────────────────────────────────────────────── */
:root {
  --bg-0: #06070d;
  --bg-1: #0a0c16;
  --panel: rgba(255,255,255,0.035);
  --panel-2: rgba(255,255,255,0.055);
  --stroke: rgba(255,255,255,0.09);
  --stroke-strong: rgba(255,255,255,0.16);
  --ink: #e9eef7;
  --ink-dim: #93a0b8;
  --ink-faint: #5d6a83;
  --teal: #5eead4;
  --indigo: #818cf8;
  --violet: #c084fc;
  --accent: linear-gradient(115deg, #5eead4, #818cf8 55%, #c084fc);
  --accent-soft: linear-gradient(115deg, rgba(94,234,212,.18), rgba(192,132,252,.18));
  --good: #4ade80;
  --warn: #fbbf24;
  --bad: #fb7185;
  --radius: 16px;
  --radius-sm: 10px;
  --shadow: 0 24px 60px -28px rgba(0,0,0,.85);
  --mono: ui-monospace,"SF Mono","JetBrains Mono","Fira Code",Menlo,monospace;
  --sans: "Inter",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
}

/* ── root / bg ───────────────────────────────────────────────────────── */
.ff-root {
  font-family: var(--sans);
  color: var(--ink);
  min-height: 100vh;
  background:
    radial-gradient(900px 600px at 10% -10%, rgba(94,234,212,.14), transparent 60%),
    radial-gradient(800px 640px at 90% 5%,  rgba(129,140,248,.17), transparent 58%),
    radial-gradient(700px 700px at 70% 110%,rgba(192,132,252,.12), transparent 60%),
    linear-gradient(180deg, var(--bg-1), var(--bg-0));
  background-attachment: fixed;
  -webkit-font-smoothing: antialiased;
  letter-spacing: .1px;
  line-height: 1.55;
  padding: 0 0 48px;
  position: relative;
}
.ff-root::before {
  content: "";
  position: fixed; inset: 0; pointer-events: none; z-index: 0;
  background-image: radial-gradient(rgba(255,255,255,.04) 1px, transparent 1px);
  background-size: 26px 26px;
  mask-image: radial-gradient(1000px 600px at 50% 0%, #000 35%, transparent 80%);
}

/* ── header / brand bar ──────────────────────────────────────────────── */
.ff-header {
  position: relative; z-index: 1;
  display: flex; align-items: center; gap: 14px;
  padding: 13px 20px;
  border-bottom: 1px solid var(--stroke);
  background: rgba(6,7,13,.72);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
}
.ff-wordmark {
  font-weight: 800; font-size: 15px; letter-spacing: .2px;
  background: var(--accent);
  -webkit-background-clip: text; background-clip: text; color: transparent;
}
.ff-header-divider { width: 1px; height: 18px; background: var(--stroke); }
.ff-diams-pill {
  font-size: 10px; font-weight: 700; letter-spacing: .8px;
  padding: 4px 10px; border-radius: 999px;
  border: 1px solid var(--stroke-strong);
  background: var(--accent-soft); color: var(--ink);
}
.ff-header-spacer { flex: 1; }
.ff-by { font-size: 11px; color: var(--ink-faint); letter-spacing: .2px; }

/* ── hero ────────────────────────────────────────────────────────────── */
.ff-hero {
  position: relative; z-index: 1;
  padding: 32px 24px 0;
  max-width: 640px; margin: 0 auto;
}
.ff-eyebrow {
  font-size: 10.5px; letter-spacing: 1.5px; text-transform: uppercase;
  color: var(--ink-faint); margin-bottom: 10px;
  display: flex; align-items: center; gap: 8px;
}
.ff-eyebrow::before { content: ""; width: 20px; height: 1px; background: var(--accent); }
.ff-title {
  font-size: clamp(26px, 5vw, 40px); font-weight: 800; line-height: 1.05;
  letter-spacing: -.5px;
  background: linear-gradient(180deg, #fff, #b9c4dc);
  -webkit-background-clip: text; background-clip: text; color: transparent;
  margin-bottom: 12px;
}
.ff-grad {
  background: var(--accent);
  -webkit-background-clip: text; background-clip: text; color: transparent;
}
.ff-subtitle {
  font-size: 13.5px; color: var(--ink-dim); max-width: 56ch;
}
.ff-subtitle code {
  font-family: var(--mono); font-size: 12px;
  color: var(--teal); background: rgba(94,234,212,.1);
  padding: 1px 6px; border-radius: 6px;
}

/* ── main card ───────────────────────────────────────────────────────── */
.ff-card {
  position: relative; z-index: 1;
  max-width: 640px; margin: 28px auto 0;
  padding: 24px;
  border: 1px solid var(--stroke);
  background: var(--panel);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  display: flex; flex-direction: column; gap: 20px;
}

/* status bar */
.ff-status-bar {
  display: inline-flex; align-items: center; gap: 9px;
  padding: 8px 14px; border-radius: 999px;
  border: 1px solid var(--stroke); background: rgba(0,0,0,.25);
  font-size: 12px; color: var(--ink-dim);
  align-self: flex-start;
}
.ff-status-dot {
  width: 8px; height: 8px; border-radius: 50%; flex: none;
  background: var(--warn);
  animation: dot-pulse 1.6s infinite;
}
.ff-status-dot.good { background: var(--good); animation: dot-pulse-good 1.8s infinite; }
.ff-status-dot.bad  { background: var(--bad); animation: none; }
@keyframes dot-pulse      { 0%{box-shadow:0 0 0 0 rgba(251,191,36,.5)}  70%{box-shadow:0 0 0 8px rgba(251,191,36,0)} 100%{box-shadow:0 0 0 0 rgba(251,191,36,0)} }
@keyframes dot-pulse-good { 0%{box-shadow:0 0 0 0 rgba(74,222,128,.5)}  70%{box-shadow:0 0 0 8px rgba(74,222,128,0)} 100%{box-shadow:0 0 0 0 rgba(74,222,128,0)} }

/* form */
.ff-form { display: flex; gap: 8px; flex-wrap: wrap; }
.ff-input {
  flex: 1; min-width: 180px;
  font-family: var(--sans); font-size: 13.5px;
  padding: 10px 14px;
  background: rgba(0,0,0,.35); color: var(--ink);
  border: 1px solid var(--stroke-strong); border-radius: var(--radius-sm);
  outline: none; transition: border-color .15s;
}
.ff-input::placeholder { color: var(--ink-faint); }
.ff-input:focus { border-color: rgba(129,140,248,.7); }
.ff-btn {
  font-family: var(--sans); font-size: 12.5px; font-weight: 600;
  padding: 10px 16px; border-radius: var(--radius-sm);
  border: 1px solid var(--stroke-strong);
  background: var(--panel-2); color: var(--ink);
  cursor: pointer; white-space: nowrap;
  transition: transform .12s ease, border-color .12s ease, background .12s ease;
  display: inline-flex; align-items: center; gap: 6px;
}
.ff-btn:hover { transform: translateY(-1px); border-color: rgba(129,140,248,.6); background: rgba(129,140,248,.12); }
.ff-btn:active { transform: translateY(0); }
.ff-btn-primary { border-color: transparent; background: var(--accent); color: #07101a; }
.ff-btn-primary:hover { filter: brightness(1.08); background: var(--accent); }

/* table */
.ff-table-wrap {
  border: 1px solid var(--stroke);
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: rgba(0,0,0,.2);
}
.ff-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.ff-table thead tr { border-bottom: 1px solid var(--stroke); }
.ff-table th {
  padding: 9px 14px; text-align: left;
  font-size: 10.5px; letter-spacing: .8px; text-transform: uppercase;
  color: var(--ink-faint); font-weight: 600;
}
.ff-table td { padding: 10px 14px; color: var(--ink-dim); border-bottom: 1px solid rgba(255,255,255,.04); }
.ff-table tbody tr:last-child td { border-bottom: none; }
.ff-table tbody tr:hover td { background: rgba(129,140,248,.06); color: var(--ink); }
.ff-td-id {
  font-family: var(--mono); font-size: 11.5px; color: var(--indigo);
  width: 48px;
}
.ff-empty {
  display: flex; align-items: center; justify-content: center; gap: 10px;
  padding: 32px; color: var(--ink-faint); font-size: 13px;
}
.ff-empty-icon { font-size: 20px; opacity: .5; }

/* db meta */
.ff-meta {
  display: flex; flex-wrap: wrap; gap: 6px 16px; align-items: center;
  padding: 10px 14px;
  border: 1px solid var(--stroke); border-radius: var(--radius-sm);
  background: rgba(0,0,0,.18); font-size: 11.5px;
}
.ff-meta-label { color: var(--ink-faint); }
.ff-meta-val   { color: var(--teal); font-weight: 600; }
.ff-mono { font-family: var(--mono); font-size: 11px; }

/* ── footer ──────────────────────────────────────────────────────────── */
.ff-footer {
  position: relative; z-index: 1;
  max-width: 640px; margin: 32px auto 0; padding-top: 18px;
  border-top: 1px solid var(--stroke);
  font-size: 11px; color: var(--ink-faint); text-align: center;
  line-height: 1.7;
}
</style>
