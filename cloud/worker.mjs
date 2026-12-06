/**
 * Podium on Cloudflare: a Worker in front of one Durable Object.
 *
 * Pages, scripts and styles are Workers Static Assets (the `public/` folder): they never reach this
 * code. Every `/api/*` request is forwarded to the one Durable Object named "podium", which runs
 * the same game server as the laptop does and keeps the game in its own storage (cloud/game.mjs).
 * One object, one game, one address. No alarms and no background loops: the game moves only when a
 * request arrives.
 *
 * PINs: `HOST_PIN`, `LEADER_PIN` and `RACE_PIN` are read from the Worker's secrets when they are
 * set (`wrangler secret put HOST_PIN`); otherwise the server's built-in default applies. No PIN is
 * written in this file or in the Worker's configuration.
 */
import { DurableObject } from "cloudflare:workers"
import { createCloudGame } from "./game.mjs"

/** The one game. Every request for the API goes to the Durable Object with this name. */
const GAME_NAME = "podium"
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" }

export class PodiumGame extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.game = createCloudGame(ctx.storage.kv, env)
  }

  fetch(request) {
    return this.game.fetch(request)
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
