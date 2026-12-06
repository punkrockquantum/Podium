# Agent notes (working file: deleted before each push to main)

Branch: `cursor/podium-simplify-cloud-race-23c2`. Node 24 via nvm; Chrome at /usr/bin/google-chrome-stable.

## Done
- Milestone 1 (the tables) on `main` at 8d28532.
- Milestone 2 (Cloudflare) on `main` at 3e3ac5a, workflow file included (GitHub accepted it; its first run
  on main succeeded with the "secrets are not set" notice). Verified with `wrangler dev` (HTTP checks,
  restart with persisted storage, real pages in Chrome) and `wrangler deploy --dry-run`.

## In progress
- Milestone 3: the drivable race.

## Design decisions (Milestone 3)
- `public/js/car.js`: four attributes from the four tables (aero, power, consistency, pitwall).
- `public/js/physics.js`: one pure fixed-step simulation shared by the driver page, the autopilot,
  the server's checks and the tests. Circuit: COTA centreline simplified to corners with speeds.
- State: `team.entered`, `race = { format: 3, grid, startsAt, laps, classification?, finishedAt? }`.
  Live snapshot in memory only; `GET /api/race/live`, `POST /api/race/report`, seats by token.
- Autopilot is deterministic from the saved grid and start time, so a lost snapshot still classifies.
