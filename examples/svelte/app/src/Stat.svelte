<script>
  // Svelte 5 props via the $props() rune (replaces `export let`).
  let { label, value, delta } = $props();
</script>

<div class="stat">
  <div class="delta">{delta}</div>
  <div class="value">{value}</div>
  <div class="label">{label}</div>
</div>

<style>
  .stat {
    border: 1px solid rgba(255, 255, 255, 0.09);
    background: rgba(255, 255, 255, 0.03);
    border-radius: 16px;
    padding: 18px;
  }
  .delta { font-size: 12px; font-weight: 600; color: #5eead4; }
  .value { font-size: 26px; font-weight: 700; color: #fff; margin-top: 6px; letter-spacing: -0.02em; }
  .label { font-size: 12px; color: #93a0b8; text-transform: uppercase; letter-spacing: 0.05em; margin-top: 2px; }
</style>
