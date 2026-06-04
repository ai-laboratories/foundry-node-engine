// Bind the runtime's request proxy to the preview service worker — the one
// piece of page↔SW wiring every preview example needs.
//
// Why a helper (and why the re-arming): the SW updates/restarts independently of
// the page (a new /__sw__.js, a devtools "Update on reload", an Unregister), and
// `navigator.serviceWorker.controller` can still be null the instant `ready`
// resolves. A one-shot `reg.active.postMessage(...)` bind silently drops preview
// routing when any of that happens. So we bind to the CONTROLLING worker and
// RE-ARM on `controllerchange` and on the SW's own `fp:need-bind` request.
//
//   import { bindRuntimeToServiceWorker } from "../lib/sw-bind.js";
//   await bindRuntimeToServiceWorker(fp);              // HTTP preview
//   await bindRuntimeToServiceWorker(fp, { ws: true }); // + WebSocket/HMR bridge
import { proxyForRegistry, createProxyBridge, createWsBridge } from "/dist/browser.js";

export async function bindRuntimeToServiceWorker(fp, { ws = false } = {}) {
  const httpBridge = createProxyBridge(proxyForRegistry(fp.getEngine().getServerRegistry()));
  const wsBridge = ws ? createWsBridge(fp.getEngine().getWsModule()) : null;

  await navigator.serviceWorker.ready;
  const bind = () => {
    const sw = navigator.serviceWorker.controller;
    if (!sw) return; // not controlled yet — controllerchange will fire and rebind
    const channel = new MessageChannel();
    const post = (msg) => channel.port1.postMessage(msg);
    channel.port1.onmessage = (e) => {
      const d = e.data || {};
      if (wsBridge && typeof d.type === "string" && d.type.indexOf("ws:") === 0) wsBridge(d, post);
      else httpBridge(d, post);
    };
    sw.postMessage({ type: "fp:bind" }, [channel.port2]);
  };
  bind();
  navigator.serviceWorker.addEventListener("controllerchange", bind);
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data && e.data.type === "fp:need-bind") bind();
  });
}
