// WebSocket client — runs INSIDE the previewed iframe.
// ====================================================
// `window.WebSocket` here is the P14b shim (injected ahead of this script). It
// looks and behaves like the native WebSocket, but tunnels frames through the
// service worker to the in-engine `ws` server on :3001. We open one socket,
// send a frame per second, and render every echo the server streams back.
const log = document.getElementById("log");
function row(text, color) {
  const d = document.createElement("div");
  d.style.padding = "3px 0";
  d.style.borderBottom = "1px solid #16202a";
  d.style.color = color || "#a8e6a3";
  d.textContent = text;
  log.appendChild(d);
}

const ws = new WebSocket("ws://localhost:3001");
ws.onopen = () => {
  row("● open — socket connected to the in-engine ws server", "#7cf");
  let i = 0;
  setInterval(() => {
    i += 1;
    if (ws.readyState === WebSocket.OPEN) ws.send("ping " + i + " @ " + new Date().toISOString());
  }, 1000);
};
ws.onmessage = (e) => row("⟵ " + e.data);
ws.onclose = (e) => row("● close — code " + e.code + " " + (e.reason || ""), "#e6c08a");
ws.onerror = () => row("● error (see console)", "#e68a8a");
