# Agent notes (working file: deleted before each push to main)

Branch: `cursor/podium-simplify-cloud-race-23c2`. Node 24 via nvm; Chrome at /usr/bin/google-chrome-stable.

## Done
- Milestone 1 (the tables) is on `main` at 8d28532. 65 tests green, browser tests ran.

## In progress
- Milestone 2: Cloudflare Worker + one SQLite Durable Object.

## Next
- Milestone 3: drivable race.

## Design decisions (Milestone 2)
- `createApp({ store })`: `load()` / `save(state)`; default `fileStore(dataDir)` (already in server.mjs).
- Worker: `cloud/worker.mjs` forwards /api/* to the DO `PodiumGame` (fixed name "podium"); static assets from `public/`.
- Adapter: `cloud/adapter.mjs` turns a Fetch Request into the req/res `handle` uses; unit-tested in plain Node.
- DO storage: synchronous SQL (`ctx.storage.sql`), one row holding the JSON; written inside the request that changed the state.
