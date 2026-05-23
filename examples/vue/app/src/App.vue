<script setup>
import { ref } from "vue";
const n = ref(0);
</script>
<template>
  <div style="font-family: ui-monospace, monospace; padding: 24px">
    <h2>Vue + Vite in the browser 🎉</h2>
    <button @click="n++">count is {{ n }}</button>
    <p>Edit src/App.vue — HMR should hot-swap without a reload.</p>
  </div>
</template>
