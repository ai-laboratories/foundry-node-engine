// framework-harness, shared driver for the framework dev-server examples.
// ========================================================================
// react / vue / react-vite-tailwind-radix-shadcn (+ nuxt long-pole) all follow the same flow: boot FNE,
// npm-install the framework into the in-tab VFS, then SPAWN the dev server in a
// worker (`fp.spawn('node', [entry])`) so it runs on its own thread, never
// blocking the page.
// The worker announces its `listen(port)` across the thread boundary (P14d
// cross-thread server bridge); FNE mirrors it into the main registry, fires
// `server-ready`, and the SW proxy previews it. This helper centralises that flow
// and SURFACES THE STATUS at every step (install, boot output, the exact error).
//
// (The in-process `fp.run` path was the wrong topology for a live dev server: the
// optimizer + server contended with the page's single thread, causing the 504
// "Outdated Optimize Dep" churn. Spawning gives the dev server its own event loop.)
import {
  FoundryNodeEngine,
  proxyForRegistry,
  createProxyBridge,
  createWsBridge,
  previewUrl,
  configureBrowserTransform,
  createInlineWorker,
} from "/dist/browser.js";
import { makeBatchedLog } from "./log.js";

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
//   1. now, the initial bind;
//   2. `controllerchange`, the controlling worker was swapped;
//   3. `fp:need-bind`, the restarted SW asks for a port because it has none.
// `wire(port)` builds the page-side onmessage handler that demuxes ws:*/HTTP.
async function bindRuntimeToServiceWorker(wire) {
  await navigator.serviceWorker.ready; // a worker is activating/active by now
  const bind = () => {
    const sw = navigator.serviceWorker.controller;
    if (!sw) return; // not controlled yet, controllerchange will fire and rebind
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

// The on-page log uses the shared batched renderer (lib/log.js): one <div> per
// line (full, un-compacted narration) but coalesced into one DOM insert per
// frame, so FP_WORKER_TRACE's per-VFS-op volume doesn't thrash layout.
const makeLog = (el) => makeBatchedLog(el);

/**
 * @param {object} cfg
 * @param {string[]} cfg.install   npm packages to install (real install in-tab)
 * @param {Record<string,string>} cfg.files  initial VFS files ({ "/app/..": text })
 * @param {string} cfg.entry       VFS path of the dev-server boot script to spawn
 * @param {number} cfg.port        port the dev server is expected to listen on
 * @param {{ file: string, content: (rev: number) => string }} [cfg.hmr]
 *        optional: adds an "Edit source live" button that rewrites `file` in the
 *        VFS (host-side) to test HMR, the change should hot-swap into the iframe.
 */
export async function runFramework(cfg) {
  const logEl = document.getElementById("log");
  const preview = document.getElementById("preview");
  const log = makeLog(logEl);
  const setStatus = (t) => {
    const el = document.getElementById("status");
    el.textContent = t;
    const wrap = el.closest(".ff-status");
    if (wrap) {
      const bad = /ERROR|failed|didn't|did not/.test(t);
      const good = /✅|WORKING|LISTENING/.test(t) && !bad;
      wrap.classList.toggle("is-good", good);
      wrap.classList.toggle("is-bad", bad);
    }
  };

  try {
    if (!self.crossOriginIsolated) throw new Error("not cross-origin isolated, run via `node examples/serve.js`");
    if (!("serviceWorker" in navigator)) throw new Error("no service worker support");

    setStatus("booting FoundryNodeEngine…");
    // The dev server runs in a spawned worker; the factory builds that worker from
    // the self-contained engine-worker bundle (served same-origin by serve.js).
    const engineWorkerSrc = await fetch("/dist/engine-worker.js").then((r) => r.text());
    const fp = await FoundryNodeEngine.boot({
      swUrl: "/__sw__.js",
      files: cfg.files,
      engineWorkerFactory: () => createInlineWorker(engineWorkerSrc),
    });

    // Main-engine stdout/stderr (npm install etc.). MUST attach an 'error'
    // listener, the SDK maps stderr to 'error', which throws if unhandled.
    fp.on("output", (t) => log(String(t).replace(/\n$/, ""), "stdout"));
    fp.on("error", (t) => log(String(t).replace(/\n$/, ""), "stderr"));
    // P14d WebContainer-parity events, surfaced live so the examples actually
    // exercise the API: `port` (server open/close) + `preview-message` (the
    // previewed iframe's console/errors, posted by the injected preview client).
    fp.on("port", (port, type) => log(`[port] ${type} :${port}`, "info"));

    async function runSqliteRequest(req) {
      const action = req && req.action ? String(req.action) : "list";
      const name = req && typeof req.name === "string" ? req.name : "";
      const payload = JSON.stringify({ action, name });
      const nonce = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      const respFile = `/project/sqlite-response-${nonce}.json`;
      const script = `
        const fs = require('fs');
        const initSqlJs = require('sql.js');
        const req = ${payload};
        (async () => {
          const dbPath = '/project/app.db';
          const respPath = '${respFile}';
          fs.mkdirSync('/project', { recursive: true });
          if (fs.existsSync(respPath)) fs.unlinkSync(respPath);
          const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
          const SQL = await initSqlJs({ wasmBinary: fs.readFileSync(wasmPath) });
          let db;
          if (fs.existsSync(dbPath)) {
            db = new SQL.Database(fs.readFileSync(dbPath));
          } else {
            db = new SQL.Database();
          }
          db.run('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)');
          if (req.action === 'add' && req.name) {
            db.run('INSERT INTO items (name) VALUES (?)', [req.name]);
          }
          const rows = db.exec('SELECT id, name FROM items ORDER BY id');
          const bytes = db.export();
          fs.writeFileSync(dbPath, Buffer.from(bytes));
          const resp = { ok: true, action: req.action, name: req.name || '', rows, dbSize: fs.statSync(dbPath).size };
          fs.writeFileSync(respPath, JSON.stringify(resp));
          console.log('sqlite', req.action, JSON.stringify(resp));
        })().catch((err) => {
          const resp = { ok: false, action: req.action, name: req.name || '', error: String(err && (err.stack || err.message) || err) };
          fs.writeFileSync('${respFile}', JSON.stringify(resp));
          console.error(resp.error);
          process.exitCode = 1;
        });
      `;
      // Unique path per request: fp.run() goes through the CommonJS module
      // loader, which caches by filename and will NOT re-execute a path it has
      // already run. Reusing /app/sqlite-op.js makes every request after the
      // first a silent no-op (no response file → timeout). The nonce keeps it fresh.
      const scriptPath = `/app/sqlite-op-${nonce}.js`;
      fp.fs.writeFileSync(scriptPath, script);
      // kick the op off; it will write a per-request response file when done
      log(`sqlite:req -> ${respFile}`, "info");
      fp.run(scriptPath);
      for (let i = 0; i < 800; i++) {
        // wait up to ~40s for the sqlite worker script to write the response
        if (fp.fs.existsSync(respFile)) {
          const resp = JSON.parse(fp.fs.readFileSync(respFile, 'utf8'));
          preview?.contentWindow?.postMessage({ __fneSqlite: resp }, "*");
          return resp;
        }
        if (i % 200 === 0) {
          try {
            const files = fp.fs.existsSync('/project') ? fp.fs.readdirSync('/project') : [];
            log(`sqlite: waiting for ${respFile}; /project contains: ${files.join(', ')}`, "dim");
          } catch (e) {
            log(`sqlite: readdir /project failed: ${String(e && (e.stack || e.message) || e)}`, "stderr");
          }
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('timed out waiting for sqlite response');
    }

    fp.on("preview-message", (d) => {
      // The preview client tags messages with a boolean marker `__fp: true` and
      // puts the fields (type/url/level/…) on the object itself. Only unwrap when
      // `__fp` is an actual nested payload object; otherwise the message IS `d`.
      // (Treating the `true` marker as the payload made every message log as
      // `[preview undefined]` and silently broke the sqlite bridge.)
      const payload = d && typeof d === "object" && d.__fp && typeof d.__fp === "object" ? d.__fp : d;
      if (payload && payload.type === "sqlite") {
        void runSqliteRequest(payload).catch((err) => {
          log(`sqlite bridge error: ${err && (err.stack || err.message) || err}`, "stderr");
          preview?.contentWindow?.postMessage({ __fneSqlite: { ok: false, error: String(err && (err.stack || err.message) || err) } }, "*");
        });
        return;
      }
      const m = payload && payload.type === "console" ? `[preview console.${payload.level}] ${(payload.args || []).join(" ")}` : `[preview ${payload && payload.type}] ${(payload && (payload.message || payload.url)) || ""}`;
      log(m.slice(0, 300), payload && payload.type === "error" ? "stderr" : "stdout");
    });

    // Install on the main engine (writes node_modules into the shared VFS the
    // spawned worker reads over the SAB bridge).
    setStatus(`npm install ${cfg.install.join(" ")} … (real install, can take a while)`);
    log(`$ npm install ${cfg.install.join(" ")}`, "info");
    const inst = await fp.install(cfg.install);
    if (inst.exitCode !== 0) {
      log("✗ install failed:", "stderr");
      log(String(inst.stderr).slice(0, 1500), "stderr");
      setStatus("STATUS: install failed (see log), this framework's deps don't install yet");
      return;
    }
    log("✓ install complete", "stdout");

    // Wire BOTH transports on one MessagePort (HTTP proxy + WS/HMR bridge), bound
    // to the CONTROLLING service worker (rebinding a fresh port if it changes).
    // The proxy reads the MAIN registry, which is where P14d mirrors the
    // worker-hosted dev server, so previews resolve across the thread boundary.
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

    // server-ready fires when a worker `listen(port)` is mirrored into the main
    // registry (P14d). A dev server may open MORE than one http server (e.g. Vite's
    // HMR ws rides its own http+upgrade server), so wait for the APP's port (cfg.port)
    // specifically, previewing the HMR port would load a 426 "Upgrade Required".
    const serverReady = new Promise((resolve) => fp.on("server-ready", (port) => port === cfg.port && resolve(port)));

    // The spawned worker needs its own esbuild-wasm, a worker realm has no import
    // map, so pass ABSOLUTE asset URLs in the env; engine-worker points the
    // transformer at them (Vite's config bundle / dep optimize / JSX transform).
    const origin = location.origin;
    const env = {
      FP_ESBUILD_WASM_URL: origin + "/vendor/esbuild.wasm",
      FP_ESBUILD_MODULE_URL: origin + "/vendor/esbuild-wasm.js",
      // Narrate EVERY VFS op (batched + rAF-coalesced by makeLog) so the full boot
      // is visible — the same detailed runtime console every framework example
      // shows. `?quiet` turns the per-op narration off.
      ...(new URLSearchParams(location.search).has("quiet") ? {} : { FP_WORKER_TRACE: "1" }),
    };

    setStatus("spawning the dev server (own worker thread)…");
    log(`$ node ${cfg.entry}   (spawned in a worker, off the main thread)`, "info");
    const proc = fp.spawn("node", [cfg.entry], { env });
    proc.on("output", (t) => log(String(t).replace(/\n$/, ""), "stdout"));
    proc.on("error", (t) => log(String(t).replace(/\n$/, ""), "stderr"));

    // Preview once the server is announced; otherwise surface the boot failure.
    let timedOut = false;
    const timeout = new Promise((resolve) => setTimeout(() => { timedOut = true; resolve(undefined); }, 120000));
    const port = await Promise.race([serverReady, timeout]);

    if (!timedOut && port) {
      log(`✓ dev server LISTENING on :${port}, previewing`, "stdout");
      setStatus(`✅ WORKING, dev server on :${port} (in a worker thread)`);
      const pUrl = previewUrl(port, "/");
      document.getElementById("preview").src = pUrl;
      const addrEl = document.getElementById("ff-addr");
      if (addrEl) addrEl.textContent = pUrl;

      // HMR proof: a button that rewrites a source file IN THE VFS from the host.
      // The main-thread volume's change feed is forwarded to the worker (P14e), so
      // the dev server's watcher fires → HMR pushes the update over the bridged ws.
      // If the iframe hot-swaps WITHOUT a reload (and component state survives), it's
      // genuine HMR. `cfg.hmr.content(rev)` returns the new file text per click.
      // A small toolbar that EXERCISES the P14d WebContainer-parity API in-browser.
      // Use the shell's toolbar slot (#ff-toolbar) if present; else create one.
      const bar = document.getElementById("ff-toolbar") || (() => {
        const d = document.createElement("div");
        d.className = "ff-toolbar";
        document.getElementById("status").after(d);
        return d;
      })();
      const mkBtn = (label, primary) => {
        const b = document.createElement("button");
        b.textContent = label;
        b.className = "ff-btn" + (primary ? " primary" : "");
        bar.appendChild(b);
        return b;
      };

      // HMR proof: rewrite a source file IN THE VFS from the host. The change feed
      // is forwarded to the worker (P14e) → the dev server's watcher fires → HMR
      // pushes the update over the bridged ws → the iframe hot-swaps (no reload).
      if (cfg.hmr) {
        let rev = 0;
        mkBtn("✎ Edit source live (HMR)").onclick = () => {
          rev++;
          fp.fs.writeFileSync(cfg.hmr.file, cfg.hmr.content(rev));
          log(`✎ host wrote ${cfg.hmr.file} (edit #${rev}), watch the iframe hot-swap (no reload; any counter survives = HMR)`, "info");
        };
      }
      // P14d `reloadPreview`, re-navigate the iframe through the engine.
      mkBtn("⟳ Reload preview", true).onclick = () => {
        fp.reloadPreview(document.getElementById("preview"));
        log("↻ fp.reloadPreview(iframe)", "info");
      };
      // P14d `export({format:'zip'})`, download the workspace as a real .zip.
      mkBtn("⬇ Export workspace .zip").onclick = () => {
        const zip = fp.export({ format: "zip" });
        const url = URL.createObjectURL(new Blob([zip], { type: "application/zip" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = "workspace.zip";
        a.click();
        URL.revokeObjectURL(url);
        log(`⬇ fp.export({format:'zip'}) → ${zip.length} bytes downloaded`, "stdout");
      };
    } else {
      log(`✗ dev server did not reach server-ready within ~120s, see the boot output above`, "stderr");
      setStatus("STATUS: installed, but the dev server didn't boot (see log), current known edge");
    }
  } catch (e) {
    log("ERROR: " + (e && (e.stack || e.message) || e), "stderr");
    setStatus("ERROR: " + (e && e.message));
    // eslint-disable-next-line no-console
    console.error(e);
  }
}
