// Tiny client: poll /api/state once a second and update only the dynamic
// numbers — so the page updates smoothly with no full reload (no flicker).
async function tick() {
  try {
    const res = await fetch("/api/state", { cache: "no-store" });
    const s = await res.json();
    document.getElementById("time").textContent = s.now;
    document.getElementById("uptime").textContent = s.uptime + "s";
    document.getElementById("hits").textContent = s.hits;
  } catch {
    /* server momentarily unavailable — try again next tick */
  }
}
tick();
setInterval(tick, 1000);
