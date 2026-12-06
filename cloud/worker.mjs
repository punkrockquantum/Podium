/**
 * Podium on Cloudflare: a Worker in front of one Durable Object.
 *
 * Pages, scripts and styles are Workers Static Assets (the `public/` folder): they never reach this
 * code. Every `/api/*` request is forwarded to the one Durable Object named "podium", which runs
 * the same game server as the laptop does (`createApp` in server.mjs) and keeps the game in its own
 * storage. One object, one game, one address.
 *
 * PINs: `HOST_PIN`, `LEADER_PIN` and `RACE_PIN` are read from the Worker's secrets when they are
 * set (`wrangler secret put HOST_PIN`); otherwise the server's built-in default applies. No PIN is
 * written in this file or in the Worker's configuration.
 */
import { DurableObject } from "cloudflare:workers"
import { createApp, PIN_NAMES } from "../server.mjs"
import { respond } from "./adapter.mjs"
import { durableStore } from "./store.mjs"

/** The one game. Every request for the API goes to the Durable Object with this name. */
const GAME_NAME = "podium"
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" }

/** What the game server reads from its environment: the PINs that are set, and whose word to take for a visitor's address. */
function appEnv(env) {
  const out = { TRUST_PROXY: "cloudflare" }
  for (const name of Object.values(PIN_NAMES)) if (typeof env[name] === "string" && env[name]) out[name] = env[name]
  return out
}

export class PodiumGame extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    /* Built once per wake-up: the game is read from storage here, so it survives an eviction. */
    this.app = createApp({ env: appEnv(env), store: durableStore(ctx.storage.kv) })
  }

  fetch(request) {
    /* Cloudflare sets CF-Connecting-IP itself on every request, so it can be trusted for the PIN rate limit. */
    return respond(this.app.handle, request, { remoteAddress: request.headers.get("cf-connecting-ip") || "unknown" })
  }
}

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url)
    if (pathname.startsWith("/api/")) return env.GAME.get(env.GAME.idFromName(GAME_NAME)).fetch(request)
    /* Anything else that reached the Worker matched no static asset. */
    return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers: JSON_HEADERS })
  },
}
