<script setup>
import { onMounted, ref } from "vue";

// This Vue app is previewed on port 5173 (the Vite worker). The Express API is a
// SEPARATE worker on port 3000, reachable through the engine's preview path —
// the service worker dispatches /__fp__/p/3000/… to the API worker.
const API = "/__fp__/p/3000/api/projects";
const STATUSES = ["planning", "active", "done"];

// Brand bar constants (text-only, PNG logo not reachable inside the iframe).
const BRAND = { product: "FlowFoundry", systemAbbr: "DIAMS", company: "AI Laboratories" };

const STATUS_COLORS = {
  planning: { bg: "rgba(251,191,36,.15)", text: "#fbbf24", border: "rgba(251,191,36,.35)" },
  active:   { bg: "rgba(94,234,212,.15)",  text: "#5eead4", border: "rgba(94,234,212,.35)" },
  done:     { bg: "rgba(74,222,128,.15)",  text: "#4ade80", border: "rgba(74,222,128,.35)" },
};

const projects = ref([]);
const name = ref("");
const description = ref("");
const status = ref("planning");
const msg = ref({ text: "loading…", kind: "dim" });
const submitting = ref(false);
// HMR probe: bump this, then edit App.vue, if count survives, Vue HMR works.
const count = ref(0);

const setNote = (text, kind = "dim") => { msg.value = { text, kind }; };

async function load() {
  try {
    const res = await fetch(API);
    const data = await res.json();
    projects.value = data.projects || [];
    setNote("", "dim");
  } catch (e) {
    setNote("failed to load: " + e.message, "bad");
  }
}

async function submit() {
  if (!name.value.trim()) { setNote("Project name is required.", "bad"); return; }
  submitting.value = true;
  setNote("saving…", "dim");
  try {
    const res = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.value.trim(), description: description.value.trim(), status: status.value }),
    });
    const data = await res.json();
    if (!res.ok) { setNote((data.errors || ["request failed"]).join(" · "), "bad"); return; }
    projects.value = data.projects || [];
    name.value = ""; description.value = ""; status.value = "planning";
    setNote("Project saved.", "good");
  } catch (e) {
    setNote("network error: " + e.message, "bad");
  } finally {
    submitting.value = false;
  }
}

async function deleteProject(id) {
  try {
    const res = await fetch(API + "/" + id, { method: "DELETE" });
    if (res.ok) {
      const data = await res.json();
      projects.value = data.projects || [];
      setNote("Deleted.", "dim");
    }
  } catch (e) {
    setNote("delete failed: " + e.message, "bad");
  }
}

function statusColor(s) { return STATUS_COLORS[s] || STATUS_COLORS.planning; }
function msgColor(kind) { return { good: "#4ade80", bad: "#fb7185", dim: "#5d6a83" }[kind] || "#93a0b8"; }

onMounted(() => load().catch((e) => setNote("failed to load: " + e.message, "bad")));
</script>

<template>
  <div :style="{
    fontFamily: `'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif`,
    background: 'linear-gradient(180deg,#0a0c16,#06070d)',
    color: '#e9eef7',
    minHeight: '100vh',
    padding: '0 0 48px',
    WebkitFontSmoothing: 'antialiased',
  }">

    <!-- Brand bar -->
    <div :style="{
      display: 'flex', alignItems: 'center', gap: '10px',
      padding: '11px 22px',
      background: 'rgba(255,255,255,0.035)',
      borderBottom: '1px solid rgba(255,255,255,0.09)',
      backdropFilter: 'blur(14px)',
    }">
      <span :style="{
        fontWeight: 700, fontSize: '14px',
        background: 'linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc)',
        WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent',
      }">{{ BRAND.product }}</span>
      <span :style="{
        fontSize: '10px', fontWeight: 600, letterSpacing: '0.6px',
        padding: '3px 9px', borderRadius: '999px',
        border: '1px solid rgba(255,255,255,0.16)',
        background: 'linear-gradient(115deg,rgba(94,234,212,.18),rgba(192,132,252,.18))',
        color: '#e9eef7',
      }">{{ BRAND.systemAbbr }}</span>
      <span style="flex: 1" />
      <span style="font-size: 10.5px; color: #93a0b8">by {{ BRAND.company }}</span>
    </div>

    <div style="padding: 28px 20px 0; max-width: 640px; margin: 0 auto">

      <!-- Heading -->
      <div style="margin-bottom: 22px">
        <div style="font-size: 10.5px; letter-spacing: 1.5px; text-transform: uppercase; color: #93a0b8; margin-bottom: 10px; display: flex; align-items: center; gap: 8px">
          <span style="width: 22px; height: 1px; background: linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc); display: inline-block" />
          Vite · Vue · Express · SQLite
        </div>
        <h1 :style="{
          fontSize: 'clamp(22px,4vw,32px)', fontWeight: 800, lineHeight: 1.1,
          letterSpacing: '-0.4px', marginBottom: '8px',
          background: 'linear-gradient(180deg,#fff,#b9c4dc)',
          WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent',
        }">Project Tracker</h1>
        <p style="font-size: 13px; color: #93a0b8; line-height: 1.55">
          Vue (Vite worker :5173) → fetch → Express API + SQLite (worker :3000).
          Data persists across page refreshes.
        </p>
      </div>

      <!-- HMR probe -->
      <div :style="{
        background: 'rgba(255,255,255,0.035)',
        border: '1px solid rgba(255,255,255,0.09)',
        borderRadius: '16px',
        boxShadow: '0 24px 60px -28px rgba(0,0,0,.85)',
        padding: '14px 16px', marginBottom: '18px',
        display: 'flex', alignItems: 'center', gap: '14px',
      }">
        <button @click="count++" :style="{
          padding: '8px 18px', border: 0, borderRadius: '9px',
          background: 'linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc)',
          color: '#07101a', fontWeight: 700, fontSize: '13px',
          cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
        }">HMR {{ count }}</button>
        <span style="font-size: 12px; color: #5d6a83; line-height: 1.5">
          Bump, then edit <code style="color: #5eead4; font-family: ui-monospace,monospace">App.vue</code>.
          If the count survives the hot-swap, Vue HMR is working.
        </span>
      </div>

      <!-- Add project form -->
      <div :style="{
        background: 'rgba(255,255,255,0.035)',
        border: '1px solid rgba(255,255,255,0.09)',
        borderRadius: '16px',
        boxShadow: '0 24px 60px -28px rgba(0,0,0,.85)',
        padding: '20px', marginBottom: '20px',
      }">
        <div style="font-size: 11px; letter-spacing: 0.5px; text-transform: uppercase; color: #93a0b8; border-bottom: 1px solid rgba(255,255,255,.07); padding-bottom: 10px; margin-bottom: 16px">
          New project
        </div>
        <form @submit.prevent="submit" style="display: grid; gap: 10px">
          <input
            v-model="name"
            maxlength="80"
            placeholder="Project name *"
            :style="{
              padding: '10px 13px', borderRadius: '10px',
              border: '1px solid rgba(255,255,255,.12)',
              background: 'rgba(255,255,255,.04)',
              color: '#e9eef7', fontFamily: 'inherit', fontSize: '13px',
              outline: 'none', width: '100%',
            }"
          />
          <textarea
            v-model="description"
            maxlength="280"
            placeholder="Description (optional)…"
            :style="{
              padding: '10px 13px', borderRadius: '10px',
              border: '1px solid rgba(255,255,255,.12)',
              background: 'rgba(255,255,255,.04)',
              color: '#e9eef7', fontFamily: 'inherit', fontSize: '13px',
              outline: 'none', width: '100%',
              minHeight: '64px', resize: 'vertical',
            }"
          ></textarea>
          <select
            v-model="status"
            :style="{
              padding: '10px 13px', borderRadius: '10px',
              border: '1px solid rgba(255,255,255,.12)',
              background: 'rgba(255,255,255,.04)',
              color: '#e9eef7', fontFamily: 'inherit', fontSize: '13px',
              outline: 'none', width: '100%', cursor: 'pointer',
            }"
          >
            <option v-for="s in STATUSES" :key="s" :value="s">{{ s }}</option>
          </select>
          <div style="display: flex; gap: 10px; align-items: center">
            <button
              type="submit"
              :disabled="submitting"
              :style="{
                padding: '10px 22px', border: 0, borderRadius: '10px',
                background: 'linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc)',
                color: '#07101a', fontWeight: 700, fontSize: '13px',
                cursor: submitting ? 'not-allowed' : 'pointer',
                opacity: submitting ? 0.7 : 1, fontFamily: 'inherit',
              }"
            >{{ submitting ? "Saving…" : "Add project" }}</button>
            <span v-if="msg.text" :style="{ fontSize: '12.5px', color: msgColor(msg.kind) }">{{ msg.text }}</span>
          </div>
        </form>
      </div>

      <!-- Project list -->
      <div style="display: grid; gap: 10px">
        <div v-if="!projects.length" :style="{
          background: 'rgba(255,255,255,0.035)',
          border: '1px solid rgba(255,255,255,0.09)',
          borderRadius: '16px', boxShadow: '0 24px 60px -28px rgba(0,0,0,.85)',
          padding: '24px', textAlign: 'center',
          color: '#5d6a83', fontSize: '13px',
        }">No projects yet, add one above.</div>

        <div
          v-for="p in projects"
          :key="p.id"
          :style="{
            background: 'rgba(255,255,255,0.035)',
            border: '1px solid rgba(255,255,255,0.09)',
            borderRadius: '16px', boxShadow: '0 24px 60px -28px rgba(0,0,0,.85)',
            padding: '14px 16px',
          }"
        >
          <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; margin-bottom: 4px">
            <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap; flex: 1">
              <span style="font-weight: 600; font-size: 14px; color: #e9eef7">{{ p.name }}</span>
              <span :style="{
                fontSize: '10.5px', fontWeight: 600, letterSpacing: '0.5px',
                padding: '3px 10px', borderRadius: '999px',
                background: statusColor(p.status).bg,
                color: statusColor(p.status).text,
                border: `1px solid ${statusColor(p.status).border}`,
                textTransform: 'uppercase',
              }">{{ p.status }}</span>
            </div>
            <button
              @click="deleteProject(p.id)"
              :style="{
                background: 'transparent',
                border: '1px solid rgba(255,255,255,.12)',
                color: '#93a0b8',
                borderRadius: '8px', padding: '4px 10px', fontSize: '11.5px',
                cursor: 'pointer', fontFamily: 'inherit',
              }"
            >delete</button>
          </div>
          <div v-if="p.description" style="font-size: 12.5px; color: #93a0b8; line-height: 1.55; margin-bottom: 4px">{{ p.description }}</div>
          <div style="font-size: 11px; color: #5d6a83">{{ new Date(p.created_at).toLocaleString() }}</div>
        </div>
      </div>

      <div v-if="projects.length" style="margin-top: 14px; font-size: 11.5px; color: #5d6a83; text-align: right">
        {{ projects.length }} project{{ projects.length !== 1 ? 's' : '' }} · SQLite on worker :3000
      </div>
    </div>
  </div>
</template>
