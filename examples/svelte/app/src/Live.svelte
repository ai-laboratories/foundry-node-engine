<script>
  // HMR target. The "✎ Edit source live" button rewrites THIS file (not App.svelte),
  // so the whole page stays mounted while just this badge hot-swaps — and the
  // counter state below survives the swap, which is the Svelte HMR proof.
  let n = $state(0);
</script>

<div class="live">
  <span class="dot"></span>
  Live · edit me
  <button onclick={() => n++}>count is {n}</button>
</div>

<style>
  .live {
    display: inline-flex; align-items: center; gap: 8px;
    border: 1px solid rgba(255, 255, 255, 0.1);
    background: rgba(255, 255, 255, 0.05);
    border-radius: 999px;
    padding: 5px 12px; font-size: 12px; color: #cbd5e1;
  }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: #5eead4; animation: pulse 1.6s infinite; }
  @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }
  button {
    border: 0; background: rgba(255, 255, 255, 0.1); color: #fff;
    border-radius: 6px; padding: 2px 9px; font: inherit; font-weight: 600; cursor: pointer;
  }
  button:hover { background: rgba(255, 255, 255, 0.2); }
</style>
