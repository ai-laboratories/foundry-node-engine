/**
 * integrations/vite-plugin — wire FoundryNodeEngine into a Vite-hosted app.
 * ==================================================================
 *
 * Parity with the reference's Vite integration: a host app that uses Vite (not
 * Next) drops `foundryNodeEngineVite()` into its plugins to (1) serve the FoundryNodeEngine
 * service worker at `/__sw__.js` and (2) set the COEP/COOP isolation headers on
 * the dev server so `SharedArrayBuffer` is available. Vite isn't a dependency of
 * this service, so the plugin is typed against minimal structural interfaces
 * (it's a plain plugin object — Vite consumes it by shape).
 */

import { buildServiceWorker } from "../service-worker";
import { ISOLATION_HEADERS, SERVICE_WORKER_HEADERS, SW_PATH } from "./headers";

// Minimal shapes of the Vite/connect objects we touch (avoids a Vite dep).
interface ServerResponseLike {
  setHeader(name: string, value: string): void;
  end(body?: string): void;
}
interface ServerRequestLike {
  url?: string;
}
type NextFn = () => void;
interface ViteDevServerLike {
  middlewares: { use(handler: (req: ServerRequestLike, res: ServerResponseLike, next: NextFn) => void): void };
}
export interface VitePluginLike {
  name: string;
  configureServer(server: ViteDevServerLike): void;
}

/** The FoundryNodeEngine Vite plugin. */
export function foundryNodeEngineVite(): VitePluginLike {
  return {
    name: "foundry-node-engine",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        // Every dev response gets the isolation headers (SAB needs them).
        for (const [k, v] of Object.entries(ISOLATION_HEADERS)) res.setHeader(k, v);
        if ((req.url ?? "").split("?")[0] === SW_PATH) {
          for (const [k, v] of Object.entries(SERVICE_WORKER_HEADERS)) res.setHeader(k, v);
          res.end(buildServiceWorker());
          return;
        }
        next();
      });
    },
  };
}
