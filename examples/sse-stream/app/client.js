// SSE client — runs inside the previewed iframe. Uses the browser's native
// EventSource to subscribe to /events; each message that arrives is one event
// the in-tab Node server streamed through the service worker (P14a). If the
// stream were buffered (pre-P14a), onmessage would never fire.
const log = document.getElementById("log");
const es = new EventSource("/events");

es.onmessage = (e) => {
  const d = JSON.parse(e.data);
  const row = document.createElement("div");
  row.style.padding = "3px 0";
  row.style.borderBottom = "1px solid #16202a";
  row.innerHTML =
    '<span style="color:#7cf">#' + d.n + "</span> &nbsp; " + '<span style="color:#8aa">' + d.at + "</span>";
  log.appendChild(row);
};

es.onerror = () => {
  const row = document.createElement("div");
  row.style.color = "#e68a8a";
  row.textContent = "(EventSource error — see console)";
  log.appendChild(row);
};
