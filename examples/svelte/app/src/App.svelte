<script>
  let count = $state(0);
</script>

<div style="font-family: ui-monospace, monospace; padding: 24px">
  <h2>Svelte + Vite in the browser 🎉</h2>
  <button onclick={() => count++}>count is {count}</button>
  <p>Edit src/App.svelte — HMR should hot-swap without a reload.</p>
</div>
