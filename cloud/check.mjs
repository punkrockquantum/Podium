/**
 * Real HTTP checks against a running Podium, local (`npm run dev:cloud`) or hosted:
 *
 *   node cloud/check.mjs http://127.0.0.1:8787            the checks, leaving the game as it was found
 *   node cloud/check.mjs <address> --keep                 leave the test team in (to check it survives a restart)
 *   node cloud/check.mjs <address> --expect-team          expect that team to be there still, then remove it
 *
 * It adds one team, finishes one table, signs the host in and removes the team again. The host PIN
 * is read from HOST_PIN when it is set, otherwise from the server's default: it is never printed.
 */
import { DEFAULT_PINS } from "../server.mjs"
import { REFERENCE_BUILD, decisionsFor } from "../public/js/catalog.js"

const base = String(process.argv[2] || "").replace(/\/+$/, "")
const flags = new Set(process.argv.slice(3))
const pin = process.env.HOST_PIN || DEFAULT_PINS.host
const TEAM = "Cloud Check"
if (!/^https?:\/\//.test(base)) {
  console.error("Usage: node cloud/check.mjs <address> [--keep | --expect-team]")
  process.exit(2)
}

let failed = 0
const check = (ok, label) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`)
  if (!ok) failed += 1
}
async function call(path, body, headers = {}) {
  const res = await fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, json, text, headers: res.headers }
}
const host = (path, body) => call(path, body, { "x-pin": pin })

const health = await call("/api/health")
check(health.status === 200 && health.json?.app === "podium", `GET /api/health answers (phase ${health.json?.phase})`)
for (const page of ["/", "/station.html", "/host.html", "/race.html", "/drive.html"]) {
  const res = await call(page)
  check(res.status === 200 && /<title>Podium/.test(res.text), `GET ${page} is a Podium page`)
}
const script = await call("/js/catalog.js")
check(script.status === 200 && /javascript/.test(script.headers.get("content-type") || ""), "GET /js/catalog.js is served as JavaScript")
check((await call("/server.mjs")).status === 404 && (await call("/data/state.json")).status === 404, "nothing outside public/ is served")
check((await call("/api/nope")).status === 404, "an unknown API route answers 404")

const wrong = await call("/api/login", { pin: "definitely-not-the-pin" })
check(wrong.status === 403, "a wrong PIN is refused (403)")
const login = await call("/api/login", { pin })
check(login.status === 200 && login.json?.role === "host", "the host PIN signs the host in")
check(!login.text.includes(pin) && !wrong.text.includes(pin), "no response carries the PIN")

let state = (await call("/api/state")).json
let team = state.teams.find((t) => t.name === TEAM)
if (flags.has("--expect-team")) {
  check(Boolean(team), "the test team survived the restart")
  check(Boolean(team?.finished?.dc), "and so did its finished table")
} else {
  if (team) await host("/api/host/team", { team: team.id, action: "remove" })
  const made = await call("/api/teams", { name: TEAM })
  check(made.status === 201, "a team adds itself with no PIN")
  team = made.json?.team
  let last
  for (const d of decisionsFor("dc")) last = await call(`/api/teams/${team.id}/choices`, { station: "dc", choices: { [d.id]: REFERENCE_BUILD[d.id] } })
  check(last.status === 200 && last.json?.finished?.inZone === true, "three choices finish a table, in the zone")
  check((await call(`/api/teams/${team.id}/choices`, { station: "dc", choices: { location: "factory" } })).status === 409, "a finished table refuses a change")
  state = (await call("/api/state")).json
  check(state.recent[0]?.text.startsWith(`${TEAM} found `), "the result is in the ticker")
  const same = await call(`/api/state?since=${state.version}&game=${state.id}`)
  check(same.json?.unchanged === true, "an unchanged poll is answered without the state")
}
const live = await call("/api/race/live")
check(live.status === 200 && typeof live.json?.on === "boolean", "the live race endpoint answers")
/* A main host for linked computers: an empty batch is answered with the whole game; one stamped with another game is not applied. */
const linked = Boolean((await call("/api/state")).json?.link?.host)
if (linked) {
  console.log("this game is itself linked to a main host, so it cannot be one: the main-host checks are skipped")
} else {
  const game = (await call("/api/state")).json.id
  const sync = await call("/api/sync", { game, ops: [] })
  check(sync.status === 200 && sync.json?.known === true && sync.json?.state?.id === game, "it can be a main host: POST /api/sync answers with the game")
  const stale = await call("/api/sync", { game: "another-game", ops: [{ op: "team", ref: "xcheck01", name: "Stale Laptop" }] })
  check(stale.status === 200 && stale.json?.known === false && !stale.json.state.teams.some((t) => t.name === "Stale Laptop"), "a computer holding another game cannot add to this one")
  check((await call("/api/sync", { game, ops: [{ op: "reset" }] })).status === 400, "a change it does not know is refused")
}
if (flags.has("--keep")) {
  console.log(`left the team "${TEAM}" in the game`)
} else if (team) {
  check((await call("/api/host/team", { team: team.id, action: "remove" })).status === 403, "removing a team needs the PIN")
  const removed = await host("/api/host/team", { team: team.id, action: "remove" })
  check(removed.status === 200 && !removed.json.teams.some((t) => t.id === team.id), "the host removes the test team")
}
console.log(failed ? `${failed} check(s) failed` : "all checks passed")
process.exit(failed ? 1 : 0)
