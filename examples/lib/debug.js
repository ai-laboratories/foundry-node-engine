// Debug console panel, drop-in, classic (non-module) script.
// ============================================================
// Include BEFORE the example's module script:
//     <script src="../lib/debug.js"></script>
//
// It mirrors every console.* call + any uncaught error / unhandled rejection
// into a panel so you can see what's happening (and what breaks) without opening
// DevTools. Patches console immediately (it runs during parse, before the
// deferred module script); the panel is mounted INSIDE the page shell (.ff-app),
// just above the footer, so it stays within the page width, and is re-homed
// there automatically once mountShell() has built the shell.
(function () {
  var COLORS = { log: "#c3cde0", info: "#7dd3fc", warn: "#fbbf24", error: "#fb7185", debug: "#7890a8" };
  var pending = [];

  // Place the panel inside the shell (above the footer) if it exists, else fall
  // back to the body, and MOVE it into the shell later if it appears.
  function rehome(wrap) {
    var app = document.querySelector(".ff-app");
    var footer = app && app.querySelector(".ff-footer");
    if (app && footer) {
      if (wrap.parentNode !== app || wrap.nextSibling !== footer) app.insertBefore(wrap, footer);
    } else if (!wrap.parentNode && document.body) {
      document.body.appendChild(wrap);
    }
  }

  function mount() {
    var existing = document.getElementById("__fp_debug_body__");
    if (existing) { rehome(existing.parentNode); return existing; }
    if (!document.body) return null;

    var wrap = document.createElement("div");
    wrap.className = "ff-debug";
    wrap.style.cssText =
      "margin:18px 0 0;border:1px solid var(--stroke,rgba(255,255,255,.09));border-radius:var(--radius,16px);" +
      "overflow:hidden;font:12.5px/1.55 var(--mono,ui-monospace,monospace);" +
      "background:var(--panel,rgba(255,255,255,.035));box-shadow:var(--shadow,0 24px 60px -28px rgba(0,0,0,.85))";

    var head = document.createElement("div");
    head.textContent = "debug console, console.* + uncaught errors";
    head.style.cssText =
      "background:linear-gradient(180deg,rgba(255,255,255,.06),rgba(255,255,255,.02));" +
      "color:var(--ink-dim,#93a0b8);padding:9px 14px;font-weight:600;font-size:11px;letter-spacing:.6px;" +
      "text-transform:uppercase;border-bottom:1px solid var(--stroke,rgba(255,255,255,.09))";

    var body = document.createElement("div");
    body.id = "__fp_debug_body__";
    body.style.cssText =
      "background:rgba(2,4,10,.55);color:var(--ink,#e9eef7);padding:12px 14px;max-height:240px;" +
      "overflow:auto;white-space:pre-wrap;word-break:break-word";

    wrap.appendChild(head);
    wrap.appendChild(body);
    rehome(wrap);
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
    line.style.color = COLORS[level] || "#c3cde0";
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

  // Re-home the panel into the shell once it exists (the module script that calls
  // mountShell() is deferred, so it runs before DOMContentLoaded).
  function flush() { mount(); var q = pending; pending = []; q.forEach(function (x) { add(x[0], x[1]); }); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", flush);
  else flush();
  // A late re-home pass in case logs arrived before the shell mounted.
  setTimeout(function () { var b = document.getElementById("__fp_debug_body__"); if (b) rehome(b.parentNode); }, 0);
})();
