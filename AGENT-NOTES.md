# Working notes (deleted before each push to main)

Tip before this run: `6d299c0`. Part A is on main at `6458735`.
Commits carry a Co-authored-by trailer and a signature added by the environment's hooks; Part C's rewrite drops both.

## In progress
- Part B: local games linked to a main host.

## Design (Part B)
- Every team-side change is a write-once fact: a team exists, a dial is locked, an upgrade was added, a team entered.
  A linked computer keeps the facts the main host has not confirmed in `state.sync.queue` (saved with the game).
- `POST /api/sync` on the main host takes a bounded batch of those, applies each through the same checks as the
  public routes, and always answers with its whole public state. Applying a fact twice changes nothing, so a
  resent batch is harmless: no sequence numbers.
- The linked computer rebuilds its game from the answer: the main host's state, then its own unconfirmed changes
  replayed on top with the same checks. A change that no longer applies is dropped with a note for the screen.
- Team ids made on a laptop are random (`x` + 7 characters) and keep that id on the main host, so nothing needs
  renaming. Two laptops adding the same name: the main host answers with the first team's id; the second laptop
  records `moved[its id] = that id` and browsers follow it.
- Restart: the main host's game id changes; a laptop holding another game drops its queue and adopts.
  Removal: the main host remembers removed ids (`sync.gone`); a resent creation is refused.
- The link loop (timers, fetch) is `link.mjs`, started only by `node server.mjs`. `createApp` has no timers and no fetch.
- The race runs on the main host: Drive, the QR code and Start race on a linked computer point there.

## Done in Part B so far
- server.mjs: /api/sync (main host), app.link (linked computer), /api/host/link, team ids, sync state and migration.
- link.mjs (the loop), public/js/linkwords.js, main-host.txt, the indicator and notes (ui.js), station/host/raceview/drive/index.
- tests/sync.test.js (22), tests/linked.browser.test.js (2), the anchor test in browser.test.js.
- README (quick start, Linked games, API, troubleshooting, tests), HOSTING.md (main host, cost, PINs).
- Verified against `wrangler dev` with two real laptops (135 ms up, 2.4 s to the other laptop), dry run: link loop not in the bundle.
- Found and fixed: a lock that adds a line above the dials shifted the tapped setting 20-63 px on an iPad in portrait (since Milestone 1).

## Next
- Ship Part B, then Part C.
