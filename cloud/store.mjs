/**
 * Where a Podium game is kept on Cloudflare: one key in the Durable Object's own storage. The same
 * `load()` / `save(state)` seam as the file store in server.mjs. `kv` is the object's synchronous
 * key-value storage (`ctx.storage.kv` on a SQLite-backed Durable Object): a `save` is written inside
 * the request that changed the game, and the platform holds that request's response until the
 * write is durable. Nothing is saved on a timer, so an eviction at any moment loses nothing.
 */
export const STATE_KEY = "state"

export function durableStore(kv) {
  return {
    load() {
      const saved = kv.get(STATE_KEY)
      return saved === undefined || saved === null ? null : JSON.parse(saved)
    },
    save(state) {
      kv.put(STATE_KEY, JSON.stringify(state))
    },
    /** A save that cannot be read is kept under another key, never overwritten, and a blank game starts. */
    setAside(reason) {
      const saved = kv.get(STATE_KEY)
      if (saved !== undefined) kv.put(`damaged-${Date.now()}`, saved)
      kv.delete(STATE_KEY)
      console.error(`[podium] could not read the saved game (${reason}); kept it aside and started a blank game`)
    },
  }
}
