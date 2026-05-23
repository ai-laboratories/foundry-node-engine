// Debug console panel — drop-in, classic (non-module) script.
// ============================================================
// Include BEFORE the example's module script:
//     <script src="../lib/debug.js"></script>
//
// It mirrors every console.* call + any uncaught error / unhandled rejection
// into a panel at the bottom of the page, so you can see what's happening (and
// what breaks) without opening DevTools. Patches console immediately (it runs
// during parse, before the deferred module script), and mounts the panel once
// the body exists.
(function () {
  var COLORS = { log: "#bcd", info: "#7cf", warn: "#e6c07a", error: "#e68a8a", debug: "#7890a8" };
  var pending = [];

  function mount() {
    if (document.getElementById("__fp_debug_body__")) return document.getElementById("__fp_debug_body__");
    if (!document.body) return null;
    var wrap = document.createElement("div");
    wrap.style.cssText = "margin-top:20px;border:1px solid #2a3a5a;border-radius:8px;overflow:hidden;font:12.5px/1.55 ui-monospace,monospace";
    var head = document.createElement("div");
    head.textContent = "▾ debug console — console.* + uncaught errors";
    head.style.cssText = "background:#16203a;color:#9cc8ff;padding:6px 12px;font-weight:bold";
    var body = document.createElement("div");
    body.id = "__fp_debug_body__";
    body.style.cssText = "background:#06080f;color:#bcd;padding:10px 12px;max-height:240px;overflow:auto;white-space:pre-wrap";
    wrap.appendChild(head);
    wrap.appendChild(body);
    document.body.appendChild(wrap);
    return body;
  }

  function fmt(a) {
    if (typeof a === "string") return a;
    if (a instanceof Error) return a.stack || a.name + ": " + a.message;
    try { return JSON.stringify(a); } catch (e) { return String(a); }
  }

  function add(level, args) {
    var body = mount();
    if (!body) { pending.push([level, args]); return; }
    var line = document.createElement("div");
    line.style.color = COLORS[level] || "#bcd";
    line.textContent = "[" + level + "] " + Array.prototype.map.call(args, fmt).join(" ");
    body.appendChild(line);
    body.scrollTop = body.scrollHeight;
  }

  ["log", "info", "warn", "error", "debug"].forEach(function (level) {
    var orig = console[level] ? console[level].bind(console) : function () {};
    console[level] = function () { add(level, arguments); orig.apply(console, arguments); };
  });
  window.addEventListener("error", function (e) { add("error", ["window error:", e.message || (e.error && e.error.stack) || String(e)]); });
  window.addEventListener("unhandledrejection", function (e) { add("error", ["unhandled rejection:", (e.reason && e.reason.stack) || String(e.reason)]); });

  function flush() { mount(); var q = pending; pending = []; q.forEach(function (x) { add(x[0], x[1]); }); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", flush);
  else flush();
})();
