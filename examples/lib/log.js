// Batched on-page logger for high-volume narration (e.g. FP_WORKER_TRACE, which
// emits one line per VFS op during a dev-server boot).
//
// Each line is its OWN <div>, full fidelity, never compacted, but all the lines
// that arrive within one animation frame are built into a single DocumentFragment
// and inserted in ONE DOM operation. That's one reflow per frame instead of one
// per line, so thousands of trace lines don't thrash layout or starve the main
// thread (which also brokers the preview proxy / install). The DOM is capped to
// `max` lines so memory can't run away. (Set the log element's CSS to
// `white-space: pre-wrap` so long lines wrap.)
//
//   import { makeBatchedLog } from "../lib/log.js";
//   const log = makeBatchedLog(document.getElementById("log"));
//   log("hello", "info");
//
// A global on/off gate: any log whose element is marked `data-gated="1"` (the
// preview "runtime console") is DROPPED while logs are disabled. The shell wires a
// toggle button to `setLogsEnabled`; the runtime console starts OFF so the heavy
// FP_WORKER_TRACE flood doesn't render until you ask for it.
let LOGS_ENABLED = false;
export function setLogsEnabled(on) { LOGS_ENABLED = !!on; }
export function getLogsEnabled() { return LOGS_ENABLED; }

export function makeBatchedLog(el, max = 4000) {
  const pending = [];
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    if (pending.length === 0) return;
    const frag = document.createDocumentFragment();
    for (const { text, cls } of pending) {
      const row = document.createElement("div");
      row.className = cls;
      row.textContent = text;
      frag.appendChild(row);
    }
    pending.length = 0;
    el.appendChild(frag);
    while (el.childElementCount > max) el.removeChild(el.firstChild);
    el.scrollTop = el.scrollHeight;
  };
  return (text, cls = "info") => {
    // Gated runtime console + logs disabled → drop the line entirely.
    if (!LOGS_ENABLED && el && el.dataset && el.dataset.gated === "1") return;
    pending.push({ text, cls });
    if (!scheduled) {
      scheduled = true;
      (typeof requestAnimationFrame === "function" ? requestAnimationFrame : (f) => setTimeout(f, 16))(flush);
    }
  };
}
