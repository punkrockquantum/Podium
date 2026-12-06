/**
 * The game as a cloud host runs it: the same server as the laptop (`createApp` in server.mjs), kept
 * in the host's own storage and spoken to with Fetch requests. Everything here runs in plain Node
 * too, which is how it is tested; cloud/worker.mjs only wraps it in a Durable Object.
 */
import { createApp, PIN_NAMES } from "../server.mjs"
import { respond } from "./adapter.mjs"
import { durableStore } from "./store.mjs"

/**
 * What the game server reads from its environment: the PINs that are set as secrets (the built-in
 * default applies to the rest), and whose word to take for a visitor's address. Nothing else in
 * the host's environment reaches the game.
 */
export function gameEnv(env = {}) {
  const out = { TRUST_PROXY: "cloudflare" }
  for (const name of Object.values(PIN_NAMES)) if (typeof env[name] === "string" && env[name]) out[name] = env[name]
  return out
}

/**
 * Build the game on `kv` (a Durable Object's synchronous key-value storage). It is read from
 * storage here, once per wake-up, so it comes back as it was after an eviction; every change is
 * written back inside the request that made it.
 */
export function createCloudGame(kv, env = {}) {
  const app = createApp({ env: gameEnv(env), store: durableStore(kv) })
  return {
    app,
    /* Cloudflare sets CF-Connecting-IP itself on every request, so it can be trusted for the PIN rate limit. */
    fetch: (request) => respond(app.handle, request, { remoteAddress: request.headers.get("cf-connecting-ip") || "unknown" }),
  }
}
