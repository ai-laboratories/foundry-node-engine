<script setup>
import { onMounted, ref } from "vue";

// This Vue app is previewed on port 5173 (the Vite worker). The Express API is a
// SEPARATE worker on port 3000, reachable through the engine's preview path —
// the service worker dispatches /__fp__/p/3000/… to the API worker. (In a normal
// deploy you'd use a same-origin reverse proxy; across worker threads the preview
// prefix is the cross-thread route.)
const API = "/__fp__/p/3000/api/projects";
const STATUSES = ["planning", "active", "done"];

const projects = ref([]);
const name = ref("");
const description = ref("");
const status = ref("planning");
const msg = ref("loading…");
// Fast Refresh probe: click to bump the count, then edit this file (e.g. change
// the heading). With working HMR the count SURVIVES the edit; a full page reload
// would reset it to 0.
const count = ref(0);

async function load() {
  const res = await fetch(API);
  const data = await res.json();
  projects.value = data.projects || [];
  msg.value = "";
}

async function submit() {
  msg.value = "saving…";
  try {
    const res = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.value, description: description.value, status: status.value }),
    });
    const data = await res.json();
    if (!res.ok) {
      msg.value = (data.errors || ["request failed"]).join(" · ");
      return;
    }
    projects.value = data.projects || [];
    name.value = "";
    description.value = "";
    status.value = "planning";
    msg.value = "saved ✓";
  } catch (e) {
    msg.value = "network error: " + e.message;
  }
}

onMounted(() => load().catch((e) => (msg.value = "failed to load: " + e.message)));
</script>

<template>
  <div :style="{ fontFamily: 'system-ui, sans-serif', padding: '24px', maxWidth: '560px', color: '#1a2233' }">
    <h2 style="margin-bottom: 4px">Projects</h2>
    <p style="color: #667; font-size: 13px; margin-bottom: 18px">
      Vue (Vite worker) → fetch → Express API + SQLite (a second worker thread).
    </p>

    <div style="display: flex; align-items: center; gap: 12px; background: #fff7ed; border: 1px solid #fcd9b6; border-radius: 10px; padding: 12px 14px; margin-bottom: 18px">
      <button @click="count++" style="padding: 8px 14px; border: 0; border-radius: 7px; background: #f59e0b; color: #fff; font-weight: 700; cursor: pointer">
        count is {{ count }}
      </button>
      <span style="font-size: 12.5px; color: #92590b">
        HMR probe — bump this, then edit <code>App.vue</code>. If the count survives, Vue HMR works. 🔥
      </span>
    </div>

    <form @submit.prevent="submit" style="display: grid; gap: 10px; background: #f4f6fb; border: 1px solid #dce3f0; border-radius: 10px; padding: 16px">
      <input v-model="name" maxlength="80" placeholder="Project name" style="padding: 9px; border-radius: 7px; border: 1px solid #cfd8ea" />
      <textarea v-model="description" maxlength="280" placeholder="Optional description…" style="padding: 9px; border-radius: 7px; border: 1px solid #cfd8ea; min-height: 56px; resize: vertical; font: inherit"></textarea>
      <select v-model="status" style="padding: 9px; border-radius: 7px; border: 1px solid #cfd8ea">
        <option v-for="s in STATUSES" :key="s" :value="s">{{ s }}</option>
      </select>
      <button type="submit" style="padding: 10px 14px; border: 0; border-radius: 7px; background: #3b82f6; color: #fff; font-weight: 600; cursor: pointer">Add project</button>
      <div :style="{ fontSize: '12.5px', minHeight: '16px', color: msg === 'saved ✓' ? '#1a8a4a' : '#b04848' }">{{ msg }}</div>
    </form>

    <ul style="list-style: none; margin-top: 20px; display: grid; gap: 8px; padding: 0">
      <li v-if="!projects.length" style="color: #889; font-size: 13px">No projects yet — add one above.</li>
      <li v-for="p in projects" :key="p.id" style="background: #f4f6fb; border: 1px solid #dce3f0; border-radius: 8px; padding: 10px 14px">
        <div style="display: flex; justify-content: space-between; gap: 10px">
          <span style="font-weight: 600">{{ p.name }}</span>
          <span style="font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #e4e9f5; color: #556; text-transform: uppercase">{{ p.status }}</span>
        </div>
        <div v-if="p.description" style="color: #667; font-size: 13px; margin-top: 4px">{{ p.description }}</div>
        <div style="color: #99a; font-size: 11px; margin-top: 6px">{{ new Date(p.created_at).toLocaleString() }}</div>
      </li>
    </ul>
  </div>
</template>
