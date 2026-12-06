# Agent notes (working file: deleted before each push to main)

Branch: `cursor/podium-simplify-cloud-race-23c2` (descendant of `cloud-host`, which descends from `main`).
Node 24 via nvm; Chrome at /usr/bin/google-chrome-stable (browser tests run).

## Done
- Fixture `tests/fixtures/save-before-simplification.json`: written by the unmodified server (two teams,
  briefs read, one approved table, one locked and queued, one part-way, one rejected and adjusting, timer
  started, race run, readouts shown). Holds no PIN.
- Alternative port suggestion 8090 → 8181.

## In progress
- Milestone 1: the tables (hub, one-screen table, verdict, SA upgrade, progress grid, ticker).

## Next
- Milestone 2: Cloudflare Worker + Durable Object, store seam, adapter, workflow, HOSTING.md.
- Milestone 3: drivable race.

## Design decisions
- Team keys: choices, touched, finished, upgrades. State drops tables, queues, architects, pitches.
- A table is finished when its three dials hold a choice; `team.finished[station] = { at, fit, seconds, status, inZone }`.
- `POST /api/architect/upgrade { station, team, upgrade }`; upgrade of g% adds g × 0.02 s.
- `state.recent`: 12 newest `{ at, team, station, kind, text }`.
- `tablePoints(fit) = round(fit × 0.275)`.
- Removed with the SA queue: check-in/check-out, presence, sim, the live feed.
