// mountShell, the branded page chrome shared by every example.
// =============================================================
// Builds: header (AI LABS logo + FlowFoundry wordmark + DIAMS pill + company),
// a hero (title / subtitle / feature tags), a status pill, the content region
// (a styled console, or a "browser-chrome" preview iframe + runtime console, or
// a custom panel), and a branded footer, all styled by lib/theme.css.
//
//   import { mountShell } from "../lib/shell.js";
//   const ui = mountShell({ title: "Basic", subtitle: "…", tags: ["VFS"], layout: "console" });
//   ui.log("hello", "stdout"); ui.setStatus("done ✓", "good");
//
// layout:
//   "console" → a big #out console               → ui.log / ui.outEl
//   "preview" → #preview iframe (browser chrome)  → ui.previewEl / ui.setAddr
//               + a runtime #log console          → ui.log / ui.logEl
//               + a #ff-toolbar slot              → ui.toolbarEl
//               (these ids are what framework-harness.js expects, unchanged)
//   "custom"  → an empty #ff-content panel        → ui.contentEl
import { BRAND, BRAND_TEXT } from "./brand.js";
import { makeBatchedLog, setLogsEnabled } from "./log.js";

function el(tag, cls, html) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html != null) n.innerHTML = html;
  return n;
}

// ── Run gate ────────────────────────────────────────────────────────────────
// Examples don't auto-run: their body does `await ui.run()` (and the framework
// harness `await awaitRun()`), which resolves when the user clicks ▶ Run. One
// page = one mountShell = one gate.
let _runResolve = null;
let _runPromise = null;
// The re-runnable main function registered via `ui.onRun(fn)`. The shell invokes
// it on every ▶ Run (so ■ Stop → ▶ Run re-runs the example IN PLACE, no reload).
let _runFn = null;
/** Resolves when ▶ Run is clicked (or immediately if there's no shell). */
export function awaitRun() {
  return _runPromise || Promise.resolve();
}

// ── Stop handlers ─────────────────────────────────────────────────────────
// Examples register a teardown (e.g. `() => fp.dispose()`, which kills the
// spawned workers) so ■ Stop tears the runtime down IN PLACE — no page reload.
// If nothing is registered, Stop falls back to a reload (the only teardown then).
let _stopHandlers = [];
export function registerStop(cb) { if (typeof cb === "function") _stopHandlers.push(cb); }

export function mountShell(opts = {}) {
  const {
    title = "Example",
    subtitle = "",
    eyebrow = `${BRAND.engine} demo`,
    tags = [],
    layout = "console",
    note = "",
    previewHeight,
    previewDark = false,
    addr = "preview",
  } = opts;

  // <head>: theme stylesheet, title, favicon (served at root by serve.js).
  document.title = `${title} · ${BRAND.product} · ${BRAND.engine}`;
  if (!document.querySelector("link[data-ff-theme]")) {
    const link = el("link");
    link.rel = "stylesheet";
    link.href = "/lib/theme.css";
    link.setAttribute("data-ff-theme", "");
    document.head.appendChild(link);
  }
  if (!document.querySelector('link[rel="icon"]')) {
    const fav = el("link");
    fav.rel = "icon";
    fav.href = BRAND.logo;
    document.head.appendChild(fav);
  }

  const app = el("div", "ff-app");

  // ── header / brand bar ──────────────────────────────────────────────
  app.appendChild(
    el(
      "header",
      "ff-header",
      `<a class="ff-home" href="/" title="${BRAND.company}"><img class="ff-logo" src="${BRAND.logo}" alt="${BRAND.companyShort}" /></a>
       <div class="ff-brand-divider"></div>
       <div class="ff-brand">
         <span class="ff-brand-product">${BRAND.product}</span>
         <span class="ff-brand-sub">${BRAND.editions.join(" · ")}</span>
       </div>
       <div class="ff-header-spacer"></div>
       <div class="ff-header-meta"><b>${BRAND.company}</b><br>${BRAND.owner} · ${BRAND.location}</div>`,
    ),
  );

  // ── navigation line (back to the catalog) ───────────────────────────
  app.appendChild(
    el(
      "nav",
      "ff-nav",
      `<a class="ff-back" href="/" title="Back to the example gallery"><svg class="ff-chev" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>All examples</a>
       <span class="ff-crumb">/ <b>${title}</b></span>`,
    ),
  );

  // ── hero ────────────────────────────────────────────────────────────
  const tagsHtml = tags.length
    ? `<div class="ff-tags">${tags.map((t) => `<span class="ff-tag">${t}</span>`).join("")}</div>`
    : "";
  app.appendChild(
    el(
      "section",
      "ff-hero",
      `<div class="ff-eyebrow">${eyebrow}</div>
       <h1 class="ff-title">${title}</h1>
       ${subtitle ? `<p class="ff-subtitle">${subtitle}</p>` : ""}
       ${tagsHtml}`,
    ),
  );

  if (note) app.appendChild(el("div", "ff-note", note));

  // ── status pill (txt span carries id="status" for legacy callers) ───
  const statusWrap = el("div", "ff-status", `<span class="dot"></span><span class="txt" id="status">idle — press ▶ Run to start</span>`);
  app.appendChild(statusWrap);
  const statusEl = statusWrap.querySelector("#status");

  // ── controls: ▶ Run (every example) + Console-logs toggle (preview) ──
  // The example body awaits `ui.run()` (framework harness: `awaitRun()`), so
  // nothing runs until Run is pressed. The runtime console starts OFF.
  const controls = el("div", "ff-toolbar");
  controls.id = "ff-controls";
  controls.style.marginTop = "10px";
  const runBtn = el("button", "ff-btn primary");
  runBtn.type = "button";
  runBtn.textContent = "▶ Run";
  controls.appendChild(runBtn);
  // Load timer: counts from ▶ Run until the example reports "loaded" — i.e. the
  // status pill first turns green (or red on failure). Ticks live in between, so
  // you can see how fast it boots. Hooks the existing good/bad status signal, so
  // it works for every example with no per-example wiring.
  const timer = el("span", "ff-timer");
  controls.appendChild(timer);

  // ── optional vCPU + RAM selectors (OS-engine examples) ───────────────────────
  // `mountShell({ vmConfig: true })` adds two dropdowns next to ▶ Run. There is NO
  // hidden default: the example reads `ui.vmConfig.vcpus()` / `.memMiB()` and passes
  // them explicitly to `FoundryOsEngine.boot(...)`. Disabled while a VM is running
  // (vCPU/RAM are fixed at boot). Defaults to the first option (1 vCPU · 256 MiB).
  let vmConfig = null;
  if (opts.vmConfig) {
    const cpuOpts = (opts.vmConfig && opts.vmConfig.cpu) || [1, 2, 3, 4];
    const ramOpts = (opts.vmConfig && opts.vmConfig.ram) || [256, 512, 1024, 2048, 4096];
    const selCss =
      "background:#0a0f1a;color:#e9eef7;border:1px solid rgba(94,234,212,0.25);border-radius:6px;padding:3px 7px;font-size:11.5px;font-family:inherit;cursor:pointer;";
    const mk = (id, label, vals, fmt) => {
      const wrap = el("label");
      wrap.style.cssText = "display:inline-flex;align-items:center;gap:5px;font-size:11px;color:var(--ink-dim,#93a0b8);margin-left:6px;";
      wrap.innerHTML = `<span>${label}</span><select id="${id}" style="${selCss}">${vals.map((v) => `<option value="${v}">${fmt(v)}</option>`).join("")}</select>`;
      controls.appendChild(wrap);
      return wrap.querySelector("select");
    };
    const cpuSel = mk("cfg-vcpu", "vCPUs", cpuOpts, (v) => String(v));
    const ramSel = mk("cfg-ram", "RAM", ramOpts, (v) => (v >= 1024 ? `${v / 1024} GiB` : `${v} MiB`));
    vmConfig = {
      vcpus: () => +cpuSel.value,
      memMiB: () => +ramSel.value,
      setEnabled: (on) => { cpuSel.disabled = !on; ramSel.disabled = !on; },
    };
  }

  const now = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());
  const fmt = (ms) => (ms < 1000 ? Math.round(ms) + "ms" : (ms / 1000).toFixed(1) + "s");
  _runPromise = new Promise((res) => { _runResolve = res; });
  let running = false, curTick = null, curObs = null;

  const toIdle = (statusText) => {
    running = false;
    runBtn.disabled = false;
    runBtn.textContent = "▶ Run";
    runBtn.title = "";
    runBtn.classList.remove("ff-stop");
    runBtn.classList.add("primary");
    timer.textContent = "";
    timer.classList.remove("is-good", "is-bad");
    vmConfig?.setEnabled(true); // vCPU/RAM editable again once stopped
    if (previewEl) { try { previewEl.src = "about:blank"; } catch (e) { /* ignore */ } }
    statusEl.textContent = statusText;
    statusWrap.classList.remove("is-good", "is-bad");
  };

  const start = () => {
    running = true;
    vmConfig?.setEnabled(false); // vCPU/RAM are fixed at boot
    runBtn.textContent = "■ Stop";
    runBtn.title = "Stop the runtime";
    runBtn.classList.remove("primary");
    runBtn.classList.add("ff-stop");
    // Fresh slate for a (re)run — clear panels + stop handlers so re-running doesn't
    // stack duplicate DOM/buttons/listeners. (The panels start empty, so this is a
    // no-op on the first run.)
    _stopHandlers = [];
    if (toolbarEl) toolbarEl.replaceChildren();
    if (logEl) logEl.replaceChildren();
    if (outEl) outEl.replaceChildren();
    if (contentEl) contentEl.replaceChildren();
    if (previewEl) { try { previewEl.src = "about:blank"; } catch (e) { /* ignore */ } }
    statusEl.textContent = "running…";
    statusWrap.classList.remove("is-good", "is-bad");
    // Load timer: ▶ Run → first green status (loaded) / red (failed).
    const t0 = now();
    let stopped = false;
    timer.textContent = "⏱ 0.0s";
    timer.classList.remove("is-good", "is-bad");
    curTick = setInterval(() => { if (!stopped) timer.textContent = "⏱ " + fmt(now() - t0); }, 100);
    const stopTimer = (ok) => {
      if (stopped) return;
      stopped = true;
      if (curTick) { clearInterval(curTick); curTick = null; }
      timer.textContent = (ok ? "⏱ loaded in " : "⏱ ") + fmt(now() - t0) + (ok ? "" : " (failed)");
      timer.classList.add(ok ? "is-good" : "is-bad");
    };
    curObs = new MutationObserver(() => {
      if (statusWrap.classList.contains("is-bad")) { stopTimer(false); curObs.disconnect(); }
      else if (statusWrap.classList.contains("is-good")) { stopTimer(true); curObs.disconnect(); }
    });
    curObs.observe(statusWrap, { attributes: true, attributeFilter: ["class"] });
    // Resolve the one-shot `await ui.run()` gate (idempotent), and/or invoke the
    // re-runnable function registered via `ui.onRun(fn)`.
    if (_runResolve) _runResolve();
    if (_runFn) {
      Promise.resolve().then(_runFn).catch((e) => {
        try { statusEl.textContent = "ERROR: " + ((e && e.message) || e); statusWrap.classList.add("is-bad"); } catch (x) { /* ignore */ }
      });
    }
  };

  runBtn.onclick = () => {
    if (running) {
      // ■ Stop — tear the runtime down IN PLACE (no reload).
      if (curTick) { clearInterval(curTick); curTick = null; }
      if (curObs) { try { curObs.disconnect(); } catch (e) { /* ignore */ } curObs = null; }
      if (_stopHandlers.length) {
        runBtn.disabled = true;
        runBtn.textContent = "■ Stopping…";
        Promise.allSettled(_stopHandlers.map((h) => Promise.resolve().then(h)))
          .then(() => toIdle("stopped — press ▶ Run to start again"));
      } else {
        toIdle("stopped — press ▶ Run to start again");
      }
      return;
    }
    start(); // first run AND every restart — re-runs in place, never reloads
  };
  if (layout === "preview") {
    const logsBtn = el("button", "ff-btn");
    logsBtn.type = "button";
    logsBtn.textContent = "Console logs: Off";
    let on = false;
    logsBtn.onclick = () => {
      on = !on;
      setLogsEnabled(on);
      logsBtn.textContent = "Console logs: " + (on ? "On" : "Off");
      logsBtn.classList.toggle("primary", on);
    };
    controls.appendChild(logsBtn);
  }
  app.appendChild(controls);

  // ── content ─────────────────────────────────────────────────────────
  let outEl = null, logEl = null, previewEl = null, addrEl = null, contentEl = null, toolbarEl = null, toggleFullscreen = null;

  if (layout === "console") {
    outEl = el("div");
    outEl.id = "out";
    app.appendChild(outEl);
  } else if (layout === "preview") {
    toolbarEl = el("div", "ff-toolbar");
    toolbarEl.id = "ff-toolbar";
    app.appendChild(toolbarEl);

    const browser = el("div", "ff-browser" + (previewDark ? " is-dark" : ""));
    // The chrome bar carries the address pill + a fullscreen toggle. Two icons
    // (enter / exit corners) swap via the `.is-fullscreen` class on .ff-browser.
    const bar = el(
      "div",
      "ff-browser-bar",
      `<div class="ff-addr" id="ff-addr">${addr}</div>
       <button type="button" class="ff-fs-btn" id="ff-fs" title="Fullscreen preview" aria-label="Fullscreen preview">
         <svg class="ff-fs-ic ff-fs-enter" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
         <svg class="ff-fs-ic ff-fs-exit" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8h5V3M21 8h-5V3M3 16h5v5M21 16h-5v5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
         <span class="ff-fs-label">Fullscreen</span>
       </button>`,
    );
    browser.appendChild(bar);
    previewEl = el("iframe");
    previewEl.id = "preview";
    previewEl.title = "preview";
    previewEl.setAttribute("allow", "fullscreen");
    previewEl.setAttribute("allowfullscreen", ""); // let previewed apps go fullscreen too
    if (previewHeight) previewEl.style.height = previewHeight + "px";
    browser.appendChild(previewEl);
    app.appendChild(browser);
    addrEl = browser.querySelector("#ff-addr");

    // Fullscreen: maximize the preview to fill the viewport via a CSS class, with
    // a best-effort native Fullscreen API on top (falls back to the CSS maximize
    // if the API is unavailable/denied). Esc or the same button returns to size.
    const fsBtn = bar.querySelector("#ff-fs");
    const fsLabel = fsBtn.querySelector(".ff-fs-label");
    const isFs = () => browser.classList.contains("is-fullscreen");
    const enterFs = () => {
      browser.classList.add("is-fullscreen");
      document.body.classList.add("ff-fs-active");
      fsBtn.title = "Exit fullscreen (Esc)";
      if (fsLabel) fsLabel.textContent = "Exit";
      browser.requestFullscreen?.().catch(() => {}); // best-effort; CSS maximize already applied
    };
    const exitFs = () => {
      browser.classList.remove("is-fullscreen");
      document.body.classList.remove("ff-fs-active");
      fsBtn.title = "Fullscreen preview";
      if (fsLabel) fsLabel.textContent = "Fullscreen";
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    };
    toggleFullscreen = () => (isFs() ? exitFs() : enterFs());
    fsBtn.addEventListener("click", toggleFullscreen);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && isFs()) exitFs(); });
    // Native fullscreen exited (e.g. via the browser's own Esc) → drop the class.
    document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && isFs()) exitFs(); });

    const panel = el("div", "ff-panel");
    panel.style.marginTop = "14px";
    panel.appendChild(el("div", "ff-panel-head", `<span class="lbl">runtime console</span><span class="dim" style="font-size:10.5px;">disabled — enable with the <b>Console logs</b> button</span>`));
    logEl = el("div");
    logEl.id = "log";
    logEl.dataset.gated = "1"; // dropped by makeBatchedLog while logs are disabled
    panel.appendChild(logEl);
    app.appendChild(panel);
  } else {
    contentEl = el("div", "ff-panel");
    contentEl.id = "ff-content";
    app.appendChild(contentEl);
  }

  // ── footer ──────────────────────────────────────────────────────────
  app.appendChild(
    el(
      "footer",
      "ff-footer",
      `<div>${BRAND_TEXT.copyright}</div>
       <div class="powered"><span>${BRAND_TEXT.systemFull}</span> · powered by <b>${BRAND.engine}</b></div>`,
    ),
  );

  document.body.appendChild(app);

  // ── helpers ─────────────────────────────────────────────────────────
  const consoleEl = logEl || outEl;
  const batched = consoleEl ? makeBatchedLog(consoleEl) : null;
  const log = (text, cls = "info") => { if (batched) batched(String(text), cls); };
  const setStatus = (text, kind) => {
    statusEl.textContent = text;
    statusWrap.classList.toggle("is-good", kind === "good");
    statusWrap.classList.toggle("is-bad", kind === "bad");
  };
  const setAddr = (url) => { if (addrEl) addrEl.textContent = url; };

  // `ui.run()` resolves when ▶ Run is clicked — examples `await` it before working.
  // `ui.onStop(cb)` registers a teardown (e.g. `() => fp.dispose()`) so ■ Stop tears
  // the runtime down in place instead of reloading.
  return {
    app, log, setStatus, setAddr, statusEl, logEl, outEl, previewEl, contentEl, toolbarEl, toggleFullscreen,
    vmConfig, // { vcpus(), memMiB(), setEnabled(bool) } when mountShell({ vmConfig: true }); else null
    run: awaitRun,
    onStop: registerStop,
    // `ui.onRun(async () => { …body… })` — the re-runnable way: the body runs on each
    // ▶ Run and is torn down (via onStop handlers) on ■ Stop, with no page reload.
    onRun: (fn) => { _runFn = fn; },
  };
}
