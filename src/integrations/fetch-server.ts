/**
 * integrations/fetch-server — framework-agnostic FoundryNodeEngine request handler.
 * ==========================================================================
 *
 * The Web-standard (`Request` → `Response`) core that every host integration
 * reuses so there's one implementation of "serve the service worker." The Next
 * `/__sw__.js` route and the Vite plugin both delegate here. Returns `null` for
 * any path FoundryNodeEngine doesn't own, so the host can fall through to its own
 * routing.
 */

import { buildServiceWorker } from "../service-worker";
import { SW_PATH, SERVICE_WORKER_HEADERS } from "./headers";

/**
 * Serve a FoundryNodeEngine-owned request (currently just the service-worker script).
 * @returns a `Response` if FoundryNodeEngine owns the path, else `null`.
 */
export function serveFoundryNodeEngine(request: Request): Response | null {
  const { pathname } = new URL(request.url);
  if (pathname === SW_PATH) {
    return new Response(buildServiceWorker(), { status: 200, headers: { ...SERVICE_WORKER_HEADERS } });
  }
  return null;
}
