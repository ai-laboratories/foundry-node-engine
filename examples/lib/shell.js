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
import { makeBatchedLog } from "./log.js";

function el(tag, cls, html) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html != null) n.innerHTML = html;
  return n;
}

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
  const statusWrap = el("div", "ff-status", `<span class="dot"></span><span class="txt" id="status">starting…</span>`);
  app.appendChild(statusWrap);
  const statusEl = statusWrap.querySelector("#status");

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
    panel.appendChild(el("div", "ff-panel-head", `<span class="lbl">runtime console</span>`));
    logEl = el("div");
    logEl.id = "log";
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

  return { app, log, setStatus, setAddr, statusEl, logEl, outEl, previewEl, contentEl, toolbarEl, toggleFullscreen };
}
