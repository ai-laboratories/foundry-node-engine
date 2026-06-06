// SSE client, runs inside the previewed iframe. Uses the browser's native
// EventSource to subscribe to /events; each message that arrives is one event
// the in-tab Node server streamed through the service worker (P14a).
const feed = document.getElementById("feed");
const connBadge = document.getElementById("conn-badge");
const evtCountEl = document.getElementById("evt-count");
const uptimeEl = document.getElementById("uptime");
const rateEl = document.getElementById("rate");

let evtCount = 0;
let firstAt = null;

const es = new EventSource("/events");

es.onopen = () => {
  if (connBadge) {
    connBadge.textContent = "connected";
    connBadge.style.borderColor = "rgba(74,222,128,0.5)";
    connBadge.style.background = "rgba(74,222,128,0.1)";
    connBadge.style.color = "var(--good, #4ade80)";
  }
};

es.onmessage = (e) => {
  const d = JSON.parse(e.data);
  evtCount++;
  if (!firstAt) firstAt = Date.now();

  // Remove "waiting" placeholder
  const empty = feed.querySelector(".empty");
  if (empty) empty.remove();

  // Update counters
  if (evtCountEl) evtCountEl.textContent = evtCount;
  if (uptimeEl && d.uptime != null) uptimeEl.textContent = Number(d.uptime).toFixed(0);
  const elapsed = firstAt ? (Date.now() - firstAt) / 1000 : 1;
  if (rateEl) rateEl.textContent = elapsed > 0 ? (evtCount / elapsed).toFixed(1) : "1.0";

  // Build event row
  const row = document.createElement("div");
  row.className = "event-row";

  const nEl = document.createElement("span");
  nEl.className = "ev-n";
  nEl.textContent = "#" + d.n;

  const dataEl = document.createElement("span");
  dataEl.className = "ev-data";
  // Show the raw JSON payload in a readable way
  const time = new Date(d.at);
  dataEl.textContent = time.toLocaleTimeString("en-GB", { hour12: false }) + "." + String(time.getMilliseconds()).padStart(3, "0") + " · event #" + d.n;

  const tsEl = document.createElement("span");
  tsEl.className = "ev-time";
  tsEl.textContent = "+" + d.uptime + "s";

  row.append(nEl, dataEl, tsEl);
  feed.appendChild(row);

  // Auto-scroll to bottom
  feed.scrollTop = feed.scrollHeight;

  // Keep at most 200 rows
  while (feed.children.length > 200) feed.removeChild(feed.firstChild);
};

es.onerror = () => {
  if (connBadge) {
    connBadge.textContent = "error";
    connBadge.style.borderColor = "rgba(251,113,133,0.4)";
    connBadge.style.background = "rgba(251,113,133,0.08)";
    connBadge.style.color = "var(--bad, #fb7185)";
  }
  const row = document.createElement("div");
  row.className = "err-row";
  row.textContent = "EventSource error, see console";
  feed.appendChild(row);
};
