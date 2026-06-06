// Polling client, fetches /api/state once a second and patches only the
// dynamic numbers. No full reload, no flicker.
let tickCount = 0;

async function tick() {
  try {
    const res = await fetch("/api/state", { cache: "no-store" });
    const s = await res.json();
    const timeEl = document.getElementById("time");
    const hitsEl = document.getElementById("hits");
    const uptimeEl = document.getElementById("uptime");
    const tickEl = document.getElementById("tick");
    if (timeEl) timeEl.textContent = new Date(s.now).toLocaleTimeString();
    if (hitsEl) hitsEl.textContent = s.hits;
    if (uptimeEl) uptimeEl.textContent = s.uptime;
    tickCount++;
    if (tickEl) tickEl.textContent = tickCount;
  } catch {
    /* server momentarily unavailable, retry next tick */
  }
}
tick();
setInterval(tick, 1000);
