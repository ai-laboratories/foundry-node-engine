// framework-harness — shared driver for the framework dev-server examples.
// ========================================================================
// react / vue / next / nuxt all follow the same flow: boot FNE, npm-install the
// framework into the in-tab VFS, write a minimal app, run the dev server via
// `fp.run` (main engine — visible to the preview proxy + the HMR WS bridge), and
// preview it. This helper centralises that flow and — crucially — SURFACES THE
// CURRENT STATUS at every step (install progress, boot output, the exact error),
// so each page shows honestly what works today and what doesn't.
//
// These are real-browser harnesses: the dev-server boot + transforms are reached
// here, but the final preview serving rides the service worker (browser-only).
import {
  FoundryNodeEngine,
  proxyForRegistry,
  createProxyBridge,
  createWsBridge,
  previewUrl,
  configureBrowserTransform,
} from "/dist/browser.js";

// esbuild-wasm is external to the bundle, so tell the transformer where its wasm
// binary is served (same-origin, by serve.js). The `esbuild-wasm` JS module
// itself is resolved by the page's import map → `/vendor/esbuild-wasm.js`.
configureBrowserTransform({ wasmUrl: "/vendor/esbuild.wasm" });

// Bind the runtime to the service worker, and KEEP it bound across the SW's life.
// Service workers are ephemeral: the browser terminates an idle SW and restarts it
// for the next event, which nulls its `runtimePort` (the transferred MessagePort
// dies with the worker). A slow dev-server boot leaves a long idle gap, so by the
// time the iframe previews, a fresh SW answers 503 ("runtime not connected").
// We handle this on three triggers, each (re)posting a FRESH port to the current
// controller (the worker whose `fetch` handler actually serves the iframe):
//   1. now — the initial bind;
//   2. `controllerchange` — the controlling worker was swapped;
//   3. `fp:need-bind` — the restarted SW asks for a port because it has none.
// `wire(port)` builds the page-side onmessage handler that demuxes ws:*/HTTP.
async function bindRuntimeToServiceWorker(wire) {
  await navigator.serviceWorker.ready; // a worker is activating/active by now
  const bind = () => {
    const sw = navigator.serviceWorker.controller;
    if (!sw) return; // not controlled yet — controllerchange will fire and rebind
    const channel = new MessageChannel();
    channel.port1.onmessage = wire(channel.port1);
    sw.postMessage({ type: "fp:bind" }, [channel.port2]);
  };
  bind(); // bind the current controller (if any)
  navigator.serviceWorker.addEventListener("controllerchange", bind);
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data && e.data.type === "fp:need-bind") bind(); // SW restarted → re-arm it
  });
}

// Append a status line to the on-page log (and console).
function makeLog(el) {
  return (text, cls = "info") => {
    const row = document.createElement("div");
    row.className = cls;
    row.textContent = text;
    el.appendChild(row);
    el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line no-console
    console.log("[harness]", text);
  };
}

/**
 * @param {object} cfg
 * @param {string[]} cfg.install   npm packages to install (real install in-tab)
 * @param {Record<string,string>} cfg.files  initial VFS files ({ "/app/..": text })
 * @param {string} cfg.entry       VFS path of the dev-server boot script to run
 * @param {number} cfg.port        port the dev server is expected to listen on
 */
export async function runFramework(cfg) {
  const logEl = document.getElementById("log");
  const log = makeLog(logEl);
  const setStatus = (t) => (document.getElementById("status").textContent = t);

  try {
    if (!self.crossOriginIsolated) throw new Error("not cross-origin isolated — run via `node examples/serve.js`");
    if (!("serviceWorker" in navigator)) throw new Error("no service worker support");

    setStatus("booting FoundryNodeEngine…");
    const fp = await FoundryNodeEngine.boot({ swUrl: "/__sw__.js", files: cfg.files });

    // Surface the dev server's stdout/stderr live. (The SDK maps stderr to the
    // 'error' event, which throws if unhandled — so we MUST attach a listener;
    // a framework's warnings/errors then show in the log instead of crashing.)
    fp.on("output", (t) => log(String(t).replace(/\n$/, ""), "stdout"));
    fp.on("error", (t) => log(String(t).replace(/\n$/, ""), "stderr"));

    // Install FIRST (a real npm install — can take a while), THEN bind the
    // service worker right before previewing. Binding the MessagePort is done
    // late, like the express example: a long install between bind and use can
    // outlive the bound port if the SW re-activates meanwhile, leaving the SW
    // with no runtime → the iframe gets a non-happy-path (non-COEP) response.
    setStatus(`npm install ${cfg.install.join(" ")} … (real install — can take a while)`);
    log(`$ npm install ${cfg.install.join(" ")}`, "info");
    const inst = await fp.install(cfg.install);
    if (inst.exitCode !== 0) {
      log("✗ install failed:", "stderr");
      log(String(inst.stderr).slice(0, 1500), "stderr");
      setStatus("STATUS: install failed (see log) — this framework's deps don't install yet");
      return;
    }
    log("✓ install complete", "stdout");

    // Wire BOTH transports on one MessagePort (HTTP proxy + WS/HMR bridge) and
    // bind it to the CONTROLLING service worker — rebinding a fresh port if the
    // controller ever changes. `wire(port)` returns the onmessage handler that
    // demuxes ws:* frames to the WS bridge and everything else to the HTTP proxy.
    const proxyBridge = createProxyBridge(proxyForRegistry(fp.getEngine().getServerRegistry()));
    const wsBridge = createWsBridge(fp.getEngine().getWsModule());
    const wire = (port) => {
      const post = (msg) => port.postMessage(msg);
      return (e) => {
        const d = e.data || {};
        if (typeof d.type === "string" && d.type.indexOf("ws:") === 0) wsBridge(d, post);
        else proxyBridge(d, post);
      };
    };
    await bindRuntimeToServiceWorker(wire);

    setStatus("booting the dev server…");
    log(`$ node ${cfg.entry}`, "info");
    fp.run(cfg.entry);

    // Poll the expected port: if the dev server starts listening, preview it.
    let listening = false;
    for (let i = 0; i < 300; i++) {
      try {
        const res = await fp.request(cfg.port, { path: "/" });
        if (res && res.statusCode) {
          listening = true;
          break;
        }
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    if (listening) {
      log(`✓ dev server LISTENING on :${cfg.port} — previewing`, "stdout");
      setStatus(`✅ WORKING — dev server on :${cfg.port}`);
      document.getElementById("preview").src = previewUrl(cfg.port, "/");
    } else {
      log(`✗ dev server did not reach LISTENING on :${cfg.port} within ~60s — see the boot errors above`, "stderr");
      setStatus("STATUS: installed, but the dev server didn't boot (see log) — current known edge");
    }
  } catch (e) {
    log("ERROR: " + (e && (e.stack || e.message) || e), "stderr");
    setStatus("ERROR: " + (e && e.message));
    // eslint-disable-next-line no-console
    console.error(e);
  }
}
