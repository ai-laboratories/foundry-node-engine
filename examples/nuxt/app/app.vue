<template>
  <div style="font-family: ui-monospace, monospace; padding: 24px; max-width: 720px">
    <h2>Nuxt sqlite demo</h2>
    <p>Use the form to add rows, then read the same rows back from the engine-backed <code>/project/app.db</code>.</p>
    <form @submit.prevent="submit" style="display:flex; gap:8px; margin:16px 0">
      <input v-model="name" placeholder="enter a name" style="flex:1; padding:8px" />
      <button type="submit">add row</button>
      <button type="button" @click="requestRows">refresh</button>
    </form>
    <p>{{ status }}</p>
    <ul style="margin:12px 0 0 18px; line-height:1.8">
      <li v-if="!rows.length" style="opacity:.7">no rows yet</li>
      <li v-for="row in rows" :key="row.id">{{ row.id }}: {{ row.value }}</li>
    </ul>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';

const name = ref('');
const rows = ref([]);
const status = ref('waiting for sqlite data…');

const requestRows = () => window.parent.postMessage({ __fp: { type: 'sqlite', action: 'list' } }, '*');
const submit = () => {
  const trimmed = name.value.trim();
  if (!trimmed) return;
  status.value = 'saving…';
  window.parent.postMessage({ __fp: { type: 'sqlite', action: 'add', name: trimmed } }, '*');
  name.value = '';
};

const onMessage = (event) => {
  const resp = event.data?.__fneSqlite;
  if (!resp) return;
  if (!resp.ok) {
    status.value = `error: ${resp.error}`;
    return;
  }
  rows.value = resp.rows?.[0]?.values?.map(([id, value]) => ({ id, value })) ?? [];
  status.value = `${resp.action} ✓ /project/app.db → ${resp.dbSize} bytes`;
};

onMounted(() => {
  window.addEventListener('message', onMessage);
  requestRows();
});

onBeforeUnmount(() => window.removeEventListener('message', onMessage));
</script>
