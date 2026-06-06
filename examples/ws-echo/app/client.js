// WebSocket client, runs INSIDE the previewed iframe.
// ====================================================
// `window.WebSocket` here is the P14b shim (injected ahead of this script). It
// looks and behaves like the native WebSocket, but tunnels frames through the
// service worker to the in-engine `ws` server on :3001.
const chat = document.getElementById("chat");
const wsStatusEl = document.getElementById("ws-status");
const wsDotEl = document.getElementById("ws-dot");
const sendBtn = document.getElementById("send-btn");
const msgInput = document.getElementById("msg-input");
const frameCountEl = document.getElementById("frame-count");
const echoCountEl = document.getElementById("echo-count");
const connCountEl = document.getElementById("conn-count");

let framesSent = 0;
let echosRecv = 0;

function now() {
  return new Date().toLocaleTimeString("en-GB", { hour12: false });
}

function addMsg(dir, text, cls) {
  const row = document.createElement("div");
  row.className = "msg " + (cls || "");

  const dirEl = document.createElement("span");
  dirEl.className = "msg-dir";
  dirEl.textContent = dir;

  const txtEl = document.createElement("span");
  txtEl.className = "msg-txt";
  txtEl.textContent = text;

  const tsEl = document.createElement("span");
  tsEl.className = "msg-ts";
  tsEl.textContent = now();

  row.append(dirEl, txtEl, tsEl);
  chat.appendChild(row);
  chat.scrollTop = chat.scrollHeight;
  // Keep at most 300 rows
  while (chat.children.length > 300) chat.removeChild(chat.firstChild);
}

const ws = new WebSocket("ws://localhost:3001");

ws.onopen = () => {
  if (wsDotEl) { wsDotEl.className = "ws-dot open"; }
  if (wsStatusEl) wsStatusEl.textContent = "connected to ws://localhost:3001";
  if (sendBtn) sendBtn.disabled = false;
  if (msgInput) msgInput.disabled = false;
  addMsg("●", "socket open, connected to the in-engine ws server", "sys");

  // Auto-ping once per second
  let i = 0;
  setInterval(() => {
    i += 1;
    if (ws.readyState === WebSocket.OPEN) {
      ws.send("ping " + i + " @ " + new Date().toISOString());
      framesSent++;
      if (frameCountEl) frameCountEl.textContent = framesSent;
    }
  }, 1000);
};

ws.onmessage = (e) => {
  try {
    const d = JSON.parse(e.data);
    if (d.type === "welcome") {
      if (connCountEl) connCountEl.textContent = d.totalConnections;
      addMsg("←", "welcome (connection #" + d.id + " · server has seen " + d.totalConnections + " total)", "sys");
    } else if (d.type === "echo") {
      echosRecv++;
      if (echoCountEl) echoCountEl.textContent = echosRecv;
      addMsg("←", "echo[" + d.id + "] frame#" + d.frame + ": " + d.text, "recv");
    } else {
      addMsg("←", e.data, "recv");
    }
  } catch {
    echosRecv++;
    if (echoCountEl) echoCountEl.textContent = echosRecv;
    addMsg("←", e.data, "recv");
  }
};

ws.onclose = (e) => {
  if (wsDotEl) { wsDotEl.className = "ws-dot err"; }
  if (wsStatusEl) wsStatusEl.textContent = "closed (code " + e.code + ")";
  if (sendBtn) sendBtn.disabled = true;
  addMsg("●", "close, code " + e.code + " " + (e.reason || ""), "sys");
};

ws.onerror = () => {
  if (wsDotEl) { wsDotEl.className = "ws-dot err"; }
  addMsg("●", "error (see console)", "err-msg");
};

// Manual send
function sendMessage() {
  const text = msgInput ? msgInput.value.trim() : "";
  if (!text || ws.readyState !== WebSocket.OPEN) return;
  ws.send(text);
  framesSent++;
  if (frameCountEl) frameCountEl.textContent = framesSent;
  addMsg("→", text, "sent");
  if (msgInput) msgInput.value = "";
}

if (sendBtn) sendBtn.addEventListener("click", sendMessage);
if (msgInput) msgInput.addEventListener("keydown", (e) => { if (e.key === "Enter") sendMessage(); });
