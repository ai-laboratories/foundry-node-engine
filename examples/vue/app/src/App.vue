<script setup>
import { onBeforeUnmount, onMounted, ref, computed } from "vue";

const name = ref("");
const rows = ref([]);
const status = ref("waiting for sqlite data…");
const isLoading = ref(false);
const activeTab = ref("data");
const filterText = ref("");
const counter = ref(0);
const theme = ref("teal");

const themes = [
  { id: "teal", label: "Teal", color: "#5eead4" },
  { id: "indigo", label: "Indigo", color: "#818cf8" },
  { id: "violet", label: "Violet", color: "#c084fc" },
];

const filteredRows = computed(() =>
  rows.value.filter((r) => !filterText.value || String(r.value).toLowerCase().includes(filterText.value.toLowerCase()))
);

const requestRows = () => {
  isLoading.value = true;
  window.parent.postMessage({ __fp: { type: "sqlite", action: "list" } }, "*");
};

const submit = () => {
  const trimmed = name.value.trim();
  if (!trimmed) return;
  status.value = "saving…";
  isLoading.value = true;
  window.parent.postMessage({ __fp: { type: "sqlite", action: "add", name: trimmed } }, "*");
  name.value = "";
};

const onMessage = (event) => {
  const resp = event.data?.__fneSqlite;
  if (!resp) return;
  isLoading.value = false;
  if (!resp.ok) {
    status.value = `error: ${resp.error}`;
    return;
  }
  rows.value = resp.rows?.[0]?.values?.map(([id, value]) => ({ id, value })) ?? [];
  status.value = `${resp.action} ✓  ·  ${rows.value.length} rows  ·  /project/app.db ${resp.dbSize} bytes`;
};

const currentThemeColor = computed(() => themes.find((t) => t.id === theme.value)?.color ?? "#5eead4");

onMounted(() => {
  window.addEventListener("message", onMessage);
  requestRows();
});
onBeforeUnmount(() => window.removeEventListener("message", onMessage));
</script>

<template>
  <div class="shell">
    <!-- brand bar -->
    <header class="brand-bar">
      <span class="wordmark">FlowFoundry</span>
      <span class="diams-pill">DIAMS</span>
      <span class="by-labs">by AI Laboratories</span>
    </header>

    <!-- hero -->
    <section class="hero">
      <h1 class="hero-title">
        <span class="grad">Vue 3</span> · SQLite Demo
      </h1>
      <p class="hero-sub">
        Running entirely in the browser, no server, no cloud.
        Powered by <strong>FoundryNodeEngine</strong>.
      </p>
    </section>

    <!-- tab bar -->
    <nav class="tabs">
      <button
        class="tab-btn"
        :class="{ active: activeTab === 'data' }"
        @click="activeTab = 'data'"
      >
        Database
      </button>
      <button
        class="tab-btn"
        :class="{ active: activeTab === 'counter' }"
        @click="activeTab = 'counter'"
      >
        Reactive Counter
      </button>
      <button
        class="tab-btn"
        :class="{ active: activeTab === 'theme' }"
        @click="activeTab = 'theme'"
      >
        Theme Picker
      </button>
    </nav>

    <!-- DATABASE TAB -->
    <div v-if="activeTab === 'data'" class="card">
      <div class="card-header">
        <span class="card-title">SQLite, live in the browser</span>
        <span class="badge" :class="isLoading ? 'badge-warn' : 'badge-good'">
          {{ isLoading ? "syncing…" : "ready" }}
        </span>
      </div>

      <form class="input-row" @submit.prevent="submit">
        <input
          v-model="name"
          class="text-input"
          placeholder="Enter a value to persist…"
          :disabled="isLoading"
        />
        <button class="btn btn-primary" type="submit" :disabled="isLoading || !name.trim()">
          Add row
        </button>
        <button class="btn" type="button" @click="requestRows" :disabled="isLoading">
          Refresh
        </button>
      </form>

      <div v-if="rows.length > 1" class="filter-row">
        <input v-model="filterText" class="text-input filter-input" placeholder="Filter rows…" />
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!filteredRows.length">
              <td colspan="2" class="empty-cell">
                {{ rows.length ? "No matches for filter" : "No rows yet, add one above" }}
              </td>
            </tr>
            <tr v-for="row in filteredRows" :key="row.id" class="data-row">
              <td class="id-cell">{{ row.id }}</td>
              <td>{{ row.value }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <p class="status-line">{{ status }}</p>
    </div>

    <!-- REACTIVE COUNTER TAB -->
    <div v-if="activeTab === 'counter'" class="card">
      <div class="card-header">
        <span class="card-title">Vue 3 Reactivity</span>
        <span class="badge badge-good">live</span>
      </div>
      <div class="counter-display">
        <span class="counter-num" :style="{ color: currentThemeColor }">{{ counter }}</span>
        <p class="counter-label">Reactive ref, no page reload needed</p>
      </div>
      <div class="btn-row">
        <button class="btn btn-primary" @click="counter++">Increment</button>
        <button class="btn" @click="counter--">Decrement</button>
        <button class="btn btn-danger" @click="counter = 0">Reset</button>
      </div>
      <div class="info-box">
        <p>This counter is a <code>ref(0)</code>. Vue's reactivity system tracks it and re-renders
        only the parts of the DOM that depend on it, no virtual DOM diff, just fine-grained signal updates.</p>
      </div>
    </div>

    <!-- THEME PICKER TAB -->
    <div v-if="activeTab === 'theme'" class="card">
      <div class="card-header">
        <span class="card-title">FlowFoundry Palette</span>
        <span class="badge" :style="{ background: currentThemeColor + '22', color: currentThemeColor, borderColor: currentThemeColor + '44' }">
          {{ theme }}
        </span>
      </div>
      <div class="swatch-grid">
        <button
          v-for="t in themes"
          :key="t.id"
          class="swatch-btn"
          :class="{ 'swatch-active': theme === t.id }"
          :style="{ '--sw': t.color }"
          @click="theme = t.id"
        >
          <span class="swatch-dot" :style="{ background: t.color }"></span>
          {{ t.label }}
        </button>
      </div>
      <div class="palette-preview" :style="{ '--accent': currentThemeColor }">
        <div class="palette-bar"></div>
        <p class="palette-desc">
          The selected accent, <strong :style="{ color: currentThemeColor }">{{ currentThemeColor }}</strong>
, is part of the FlowFoundry DIAMS design system.
          Accent gradients span teal → indigo → violet across the brand.
        </p>
      </div>
    </div>

    <!-- footer -->
    <footer class="app-footer">
      © 2026 AI Laboratories · Vasile Alecu · United Kingdom
    </footer>
  </div>
</template>

<style>
*, *::before, *::after { margin: 0; padding: 0; box-sizing: border-box; }

:root {
  --bg-0: #06070d;
  --bg-1: #0a0c16;
  --panel: rgba(255,255,255,0.04);
  --stroke: rgba(255,255,255,0.09);
  --stroke-strong: rgba(255,255,255,0.15);
  --ink: #e9eef7;
  --ink-dim: #93a0b8;
  --ink-faint: #5d6a83;
  --teal: #5eead4;
  --indigo: #818cf8;
  --violet: #c084fc;
  --good: #4ade80;
  --warn: #fbbf24;
  --bad: #fb7185;
  --radius: 14px;
  --mono: ui-monospace, "SF Mono", "Fira Code", Menlo, monospace;
  --sans: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}

body {
  font-family: var(--sans);
  color: var(--ink);
  background:
    radial-gradient(900px 600px at 10% -5%, rgba(94,234,212,0.12), transparent 60%),
    radial-gradient(800px 700px at 90% 5%, rgba(129,140,248,0.14), transparent 55%),
    radial-gradient(700px 800px at 70% 110%, rgba(192,132,252,0.10), transparent 60%),
    linear-gradient(180deg, var(--bg-1), var(--bg-0));
  background-attachment: fixed;
  min-height: 100vh;
  -webkit-font-smoothing: antialiased;
}

.shell {
  width: min(760px, 100% - 32px);
  margin: 0 auto;
  padding: 24px 0 48px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* brand bar */
.brand-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  border: 1px solid var(--stroke);
  border-radius: var(--radius);
  background: var(--panel);
  backdrop-filter: blur(12px);
}
.wordmark {
  font-weight: 800;
  font-size: 15px;
  letter-spacing: 0.2px;
  background: linear-gradient(115deg, #5eead4, #818cf8 55%, #c084fc);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.diams-pill {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 1px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--stroke-strong);
  background: rgba(129,140,248,0.12);
  color: var(--indigo);
}
.by-labs {
  font-size: 11px;
  color: var(--ink-faint);
  margin-left: auto;
}

/* hero */
.hero { padding: 8px 2px; }
.hero-title {
  font-size: clamp(22px, 5vw, 34px);
  font-weight: 800;
  line-height: 1.1;
  letter-spacing: -0.5px;
  background: linear-gradient(180deg, #fff, #b9c4dc);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.grad {
  background: linear-gradient(115deg, #5eead4, #818cf8 55%, #c084fc);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.hero-sub {
  margin-top: 8px;
  font-size: 13.5px;
  color: var(--ink-dim);
  line-height: 1.6;
}
.hero-sub strong { color: var(--teal); font-weight: 600; }

/* tabs */
.tabs {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--stroke);
  padding-bottom: 0;
}
.tab-btn {
  font-family: var(--sans);
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-faint);
  background: none;
  border: none;
  padding: 8px 14px;
  cursor: pointer;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  transition: color 0.15s, border-color 0.15s;
}
.tab-btn:hover { color: var(--ink-dim); }
.tab-btn.active {
  color: var(--teal);
  border-bottom-color: var(--teal);
}

/* card */
.card {
  border: 1px solid var(--stroke);
  border-radius: var(--radius);
  background: var(--panel);
  backdrop-filter: blur(14px);
  overflow: hidden;
  box-shadow: 0 20px 50px -24px rgba(0,0,0,0.8);
}
.card-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--stroke);
}
.card-title {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.4px;
  text-transform: uppercase;
  color: var(--ink-dim);
  flex: 1;
}

/* badges */
.badge {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.5px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid transparent;
}
.badge-good { background: rgba(74,222,128,0.12); color: var(--good); border-color: rgba(74,222,128,0.25); }
.badge-warn { background: rgba(251,191,36,0.12); color: var(--warn); border-color: rgba(251,191,36,0.25); }

/* form */
.input-row {
  display: flex;
  gap: 8px;
  padding: 14px 16px 10px;
  flex-wrap: wrap;
}
.filter-row { padding: 0 16px 10px; }

.text-input {
  font-family: var(--sans);
  font-size: 13.5px;
  color: var(--ink);
  background: rgba(0,0,0,0.3);
  border: 1px solid var(--stroke-strong);
  border-radius: 9px;
  padding: 8px 12px;
  flex: 1;
  min-width: 0;
  outline: none;
  transition: border-color 0.15s;
}
.text-input:focus { border-color: var(--indigo); }
.text-input::placeholder { color: var(--ink-faint); }
.text-input:disabled { opacity: 0.5; }
.filter-input { width: 100%; }

.btn {
  font-family: var(--sans);
  font-size: 13px;
  font-weight: 600;
  padding: 8px 14px;
  border-radius: 9px;
  border: 1px solid var(--stroke-strong);
  background: rgba(255,255,255,0.05);
  color: var(--ink);
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s, border-color 0.12s, transform 0.1s;
}
.btn:hover:not(:disabled) { background: rgba(255,255,255,0.09); border-color: rgba(129,140,248,0.5); }
.btn:active:not(:disabled) { transform: scale(0.97); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.btn-primary { background: linear-gradient(115deg, #5eead4, #818cf8 55%, #c084fc); border-color: transparent; color: #07101a; font-weight: 700; }
.btn-primary:hover:not(:disabled) { filter: brightness(1.08); }
.btn-danger { border-color: rgba(251,113,133,0.35); color: var(--bad); }
.btn-danger:hover:not(:disabled) { background: rgba(251,113,133,0.1); }

/* table */
.table-wrap { overflow-x: auto; padding: 0 4px; }
.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.data-table th {
  text-align: left;
  padding: 8px 16px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.7px;
  text-transform: uppercase;
  color: var(--ink-faint);
  border-bottom: 1px solid var(--stroke);
}
.data-table td { padding: 9px 16px; border-bottom: 1px solid var(--stroke); }
.data-table tr:last-child td { border-bottom: none; }
.data-row { transition: background 0.1s; }
.data-row:hover { background: rgba(255,255,255,0.03); }
.id-cell { font-family: var(--mono); font-size: 12px; color: var(--ink-faint); width: 60px; }
.empty-cell { text-align: center; color: var(--ink-faint); font-size: 12.5px; padding: 22px; }

.status-line {
  font-size: 11.5px;
  color: var(--ink-faint);
  padding: 8px 16px 12px;
  font-family: var(--mono);
}

/* counter */
.counter-display {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 32px 16px 20px;
  gap: 8px;
}
.counter-num {
  font-size: 72px;
  font-weight: 800;
  letter-spacing: -3px;
  line-height: 1;
  transition: color 0.3s;
}
.counter-label { font-size: 12px; color: var(--ink-faint); }
.btn-row { display: flex; gap: 8px; padding: 0 16px 16px; flex-wrap: wrap; }
.info-box {
  margin: 0 16px 16px;
  padding: 12px 14px;
  border: 1px solid var(--stroke);
  border-left: 3px solid var(--indigo);
  border-radius: 9px;
  background: rgba(129,140,248,0.07);
  font-size: 12.5px;
  color: var(--ink-dim);
  line-height: 1.6;
}
.info-box code { font-family: var(--mono); color: var(--teal); background: rgba(94,234,212,0.1); padding: 1px 5px; border-radius: 4px; }

/* swatches */
.swatch-grid { display: flex; gap: 10px; padding: 16px; flex-wrap: wrap; }
.swatch-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: var(--sans);
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-dim);
  background: rgba(0,0,0,0.25);
  border: 1px solid var(--stroke-strong);
  border-radius: 9px;
  padding: 8px 14px;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s;
}
.swatch-btn:hover { color: var(--ink); border-color: var(--sw); }
.swatch-active { border-color: var(--sw) !important; color: var(--ink) !important; background: rgba(255,255,255,0.05); }
.swatch-dot { width: 10px; height: 10px; border-radius: 50%; flex: none; }

.palette-preview { padding: 0 16px 16px; }
.palette-bar {
  height: 6px;
  border-radius: 999px;
  background: linear-gradient(90deg, #5eead4, #818cf8 55%, #c084fc);
  margin-bottom: 14px;
}
.palette-desc { font-size: 13px; color: var(--ink-dim); line-height: 1.6; }
.palette-desc strong { font-weight: 700; }

/* footer */
.app-footer {
  text-align: center;
  font-size: 11px;
  color: var(--ink-faint);
  padding-top: 4px;
}
</style>
