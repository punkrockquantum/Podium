import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtemp, rm, writeFile, readFile, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp, migrateState, RACE_FORMAT, DEFAULT_PINS, PIN_NAMES, resolvePins, pinSummary } from "../server.mjs"
import { TEAM_COLORS, TEAM_NAME_MAX, RECENT_MAX, UPGRADES, STATIONS, tablePoints, upgradeSeconds } from "../public/js/catalog.js"
import { boardFor, teamSeconds, standings } from "../public/js/model.js"
import { tableStory } from "../public/js/report.js"
import { phaseOf } from "../public/js/session.js"
import { pick } from "./routes.js"

const PINS = { host: "host-test", leader: "arch-test", race: "race-test" }
const ENV = { HOST_PIN: PINS.host, LEADER_PIN: PINS.leader, RACE_PIN: PINS.race }
let server
let base
let dir
let app

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "podium-"))
  app = createApp({ dataDir: dir, env: ENV })
  server = createServer(app.handle)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  app.close()
  await new Promise((resolve) => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
})

async function call(path, body, pin, station, ip) {
  const res = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", ...(pin ? { "x-pin": pin } : {}), ...(station ? { "x-station": station } : {}), ...(ip ? { "cf-connecting-ip": ip } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.status, json, text }
}
const host = (path, body) => call(path, body, PINS.host)
const addTeam = (name, ip) => call("/api/teams", { name }, null, null, ip)
/** A brand-new empty game (the host's Restart), then teams adding themselves with no PIN. Returns the teams. */
async function newGame(...names) {
  const reset = await host("/api/host/reset", {})
  assert.equal(reset.status, 200)
  const teams = []
  for (const name of names) {
    const made = await addTeam(name)
    assert.equal(made.status, 201, JSON.stringify(made.json))
    teams.push(made.json.team)
  }
  return teams
}
const tap = (teamId, station, choices) => call(`/api/teams/${teamId}/choices`, { station, choices })
/** Lock all three dials of a table one tap at a time (the reference build unless `choices` says otherwise); returns the last response. */
async function lockAll(teamId, station, choices = pick(station)) {
  let last
  for (const [key, value] of Object.entries(choices)) last = await tap(teamId, station, { [key]: value })
  return last
}
const upgradeAs = (station, teamId, id, pin = PINS.leader, signedInAt = station) => call("/api/architect/upgrade", { station, team: teamId, upgrade: id }, pin, signedInAt)
const OVER_CAP = { vendor: "dgx", payment: "buy", support: "4h" }
const teamOf = (json, id) => json.teams.find((t) => t.id === id)
const stateNow = async () => (await call("/api/state")).json
const timer = (body) => host("/api/host/timer", body)

test("a fresh game is open at once: with no host action a team adds itself and locks a dial, and there is no brief step", async () => {
  const other = await mkdtemp(join(tmpdir(), "podium-fresh-"))
  const fresh = createApp({ dataDir: other, env: ENV })
  const srv = createServer(fresh.handle)
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${srv.address().port}`
  const post = async (path, body) => {
    const res = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    return { status: res.status, json: await res.json() }
  }
  try {
    const health = await (await fetch(`${url}/api/health`)).json()
    assert.equal(health.phase, "open", "a new game is open, untimed play")
    assert.equal(health.teams, 0)
    const s = fresh.getState()
    assert.deepEqual(Object.keys(s).sort(), ["clock", "id", "race", "readout", "recent", "settings", "teamSeq", "teams", "version"], "the state holds no queues, pitches or seats")
    assert.equal(s.clock.status, "open")
    assert.equal(s.clock.endsAt, null, "nothing expires")
    assert.equal(s.settings.budget, "standard", "the budget level is Standard with no action needed")
    const made = await post("/api/teams", { name: "  Walk Ins  " })
    assert.equal(made.status, 201)
    assert.equal(made.json.team.name, "Walk Ins", "the name is trimmed")
    assert.equal(made.json.team.id, "t1")
    assert.equal(made.json.team.color, TEAM_COLORS[0])
    assert.deepEqual(Object.keys(made.json.team).sort(), ["choices", "color", "finished", "id", "name", "touched", "upgrades"], "a team is its identity, choices, finished tables and upgrades")
    for (const key of ["choices", "touched", "finished", "upgrades"]) assert.deepEqual(made.json.team[key], {}, `a new team has an empty ${key}`)
    const first = await post("/api/teams/t1/choices", { station: "network", choices: { link: "redundant" } })
    assert.equal(first.status, 200, "the first tap is accepted at once: no brief to read, no gate")
    assert.equal(fresh.getState().teams[0].choices.link, "redundant")
  } finally {
    fresh.close()
    await new Promise((resolve) => srv.close(resolve))
    await rm(other, { recursive: true, force: true })
  }
})

test("self-registration: names are validated and trimmed, duplicates refused whatever the case, colours in order, ten teams at most", async () => {
  await newGame()
  for (const bad of ["", "   ", "\u0000\u0007", null, 7, { name: "x" }, ["x"]]) {
    const res = await addTeam(bad)
    assert.equal(res.status, 400, `${JSON.stringify(bad)} is refused`)
    assert.match(res.json.error, /Type a team name first/)
  }
  const long = await addTeam("x".repeat(TEAM_NAME_MAX + 1))
  assert.equal(long.status, 400)
  assert.match(long.json.error, /32 characters or fewer/)
  assert.equal((await addTeam("y".repeat(TEAM_NAME_MAX))).status, 201, "the limit itself is allowed")
  const odd = await addTeam("  <b>Rack</b>\u0000 &\tRoll\u200b ")
  assert.equal(odd.status, 201)
  assert.equal(odd.json.team.name, "<b>Rack</b> & Roll", "control and invisible characters are stripped, spaces collapsed")
  const first = await addTeam("Photon Racing")
  assert.equal(first.status, 201)
  for (const same of ["Photon Racing", "photon racing", "  PHOTON   RACING "]) {
    const dup = await addTeam(same)
    assert.equal(dup.status, 409, `"${same}" is a duplicate`)
    assert.match(dup.json.error, /already a team called .Photon Racing.\. Pick it from the list/)
  }
  for (let i = 4; i <= 10; i++) assert.equal((await addTeam(`Team ${i}`)).status, 201)
  const s = await stateNow()
  assert.equal(s.teams.length, 10)
  assert.deepEqual(s.teams.map((t) => t.color), TEAM_COLORS, "the ten colours, in order")
  assert.deepEqual(s.teams.map((t) => t.id), Array.from({ length: 10 }, (_, i) => `t${i + 1}`))
  assert.ok(s.teams.every((t) => t.tier === undefined), "no per-team tiers")
  const full = await addTeam("One Too Many")
  assert.equal(full.status, 409)
  assert.match(full.json.error, /All 10 team places are taken/)
  assert.equal((await stateNow()).teams.length, 10)

  /* The host can remove a team (PIN); the freed place and colour go to the next team, with a new id. */
  assert.equal((await call("/api/host/team", { team: "t3", action: "remove" })).status, 403, "removing a team needs the host PIN")
  assert.equal((await host("/api/host/team", { team: "t3", action: "remove" })).status, 200)
  const next = await addTeam("Late Brakers")
  assert.equal(next.status, 201)
  assert.equal(next.json.team.id, "t11", "ids are never reused")
  assert.equal(next.json.team.color, TEAM_COLORS[2], "the freed colour is reused")
})

test("team creation is capped per address, and a restart clears the count", async () => {
  await newGame()
  const ip = "198.51.100.9"
  for (let i = 0; i < 30; i++) {
    const made = await addTeam(`Churn ${i}`, ip)
    assert.equal(made.status, 201, `team ${i}`)
    assert.equal((await host("/api/host/team", { team: made.json.team.id, action: "remove" })).status, 200)
  }
  const capped = await addTeam("Churn 30", ip)
  assert.equal(capped.status, 429)
  assert.match(capped.json.error, /Too many new teams/)
  assert.equal((await addTeam("Elsewhere", "198.51.100.10")).status, 201, "other addresses are unaffected")
  await newGame()
  assert.equal((await addTeam("After restart", ip)).status, 201)
})

test("host team controls: rename (validated like a new name, and the ticker follows) and remove (results and ticker lines go too)", async () => {
  const [a, b] = await newGame("Alhpa", "Beta")
  assert.equal((await host("/api/host/team", { team: a.id, action: "rename", name: "beta" })).status, 409, "a rename cannot take another team's name")
  assert.equal((await host("/api/host/team", { team: a.id, action: "rename", name: " " })).status, 400)
  assert.equal((await host("/api/host/team", { team: "t99", action: "rename", name: "X" })).status, 404)
  assert.equal((await host("/api/host/team", { team: a.id, action: "explode" })).status, 400)
  await lockAll(a.id, "dc")
  await lockAll(b.id, "dc")
  const renamed = await host("/api/host/team", { team: a.id, action: "rename", name: "  Alpha " })
  assert.equal(teamOf(renamed.json, a.id).name, "Alpha")
  assert.ok(renamed.json.recent.some((e) => e.team === a.id && e.text.startsWith("Alpha found ")), "the ticker line follows the new name")
  assert.ok(!renamed.json.recent.some((e) => e.text.includes("Alhpa")))
  assert.equal((await host("/api/host/team", { team: a.id, action: "rename", name: "ALPHA" })).status, 200, "a team may change the case of its own name")
  const removed = await host("/api/host/team", { team: b.id, action: "remove" })
  assert.equal(removed.status, 200)
  assert.deepEqual(removed.json.teams.map((t) => t.id), [a.id])
  assert.ok(removed.json.recent.every((e) => e.team === a.id), "a removed team leaves the ticker")
  assert.equal((await tap(b.id, "dc", { location: "colo" })).status, 404, "a removed team is gone")
})

test("the budget level: Standard by default, the host can change it until the first dial is locked", async () => {
  const [a] = await newGame("Budget")
  assert.equal((await stateNow()).settings.budget, "standard")
  assert.equal((await call("/api/host/budget", { budget: "tight" })).status, 403)
  assert.equal((await host("/api/host/budget", { budget: "infinite" })).status, 400)
  assert.equal((await host("/api/host/budget", { budget: "generous" })).json.settings.budget, "generous")
  assert.equal((await host("/api/host/budget", { budget: "tight" })).json.settings.budget, "tight", "the level can change again before the first lock")
  await tap(a.id, "oem", { vendor: "tier1" })
  const late = await host("/api/host/budget", { budget: "standard" })
  assert.equal(late.status, 409)
  assert.match(late.json.error, /already locked choices on the Tight budget/)
  assert.equal((await host("/api/host/budget", { budget: "tight" })).status, 200, "setting the level it already has is fine")
})

test("the timer is optional: start, pause, resume, add and remove minutes, expiry locks the tables, reset reopens untimed play", async () => {
  const [a] = await newGame("Timed")
  assert.equal(phaseOf(await stateNow()), "open")
  assert.equal((await timer({ action: "pause" })).status, 409, "nothing to pause without a timer")
  assert.equal((await timer({ action: "add", minutes: 5 })).status, 409, "nothing to add to without a timer")
  for (const minutes of [0, -5, 1.5, 121, "soon", true, [35]]) assert.equal((await timer({ action: "start", minutes })).status, 400, `${JSON.stringify(minutes)} minutes is refused`)
  assert.equal((await timer({ action: "explode" })).status, 400)

  const started = await timer({ action: "start" })
  assert.equal(started.status, 200)
  assert.equal(started.json.clock.status, "running")
  assert.equal(started.json.clock.totalMs, 40 * 60_000, "40 minutes by default")
  assert.ok(Math.abs(started.json.clock.endsAt - started.json.now - 40 * 60_000) < 2000)
  assert.equal(phaseOf(started.json), "play")
  assert.equal((await call("/api/health")).json.phase, "play")
  assert.equal((await tap(a.id, "network", { link: "redundant" })).status, 200, "timed play accepts choices")

  const paused = await timer({ action: "pause" })
  assert.equal(paused.json.clock.status, "paused")
  assert.equal(paused.json.clock.endsAt, null)
  assert.ok(paused.json.clock.remainingMs > 34 * 60_000)
  assert.equal(phaseOf(paused.json), "paused")
  assert.equal((await timer({ action: "pause" })).status, 409)
  assert.equal((await tap(a.id, "network", { path: "crossconnect" })).status, 200, "tables stay open while the timer is paused")
  const more = await timer({ action: "add", minutes: 5 })
  assert.ok(Math.abs(more.json.clock.remainingMs - paused.json.clock.remainingMs - 5 * 60_000) < 5, "+5 min while paused")
  const resumed = await timer({ action: "resume" })
  assert.equal(resumed.json.clock.status, "running")
  assert.equal(resumed.json.clock.remainingMs, null)
  assert.equal((await timer({ action: "resume" })).status, 409)
  const less = await timer({ action: "add", minutes: -1 })
  assert.ok(Math.abs(resumed.json.clock.endsAt - less.json.clock.endsAt - 60_000) < 5, "−1 min while running")
  assert.equal((await timer({ action: "add", minutes: 0 })).status, 400)
  assert.equal((await timer({ action: "add", minutes: 2.5 })).status, 400)

  const restarted = await timer({ action: "start", minutes: 10 })
  assert.equal(restarted.json.clock.totalMs, 10 * 60_000, "Start timer again sets a new length")
  const cut = await timer({ action: "add", minutes: -30 })
  assert.equal(cut.json.clock.status, "ended", "removing more than is left ends play")
  assert.equal((await timer({ action: "start", minutes: 20 })).json.clock.status, "running", "Start timer reopens play")

  /* Expiry: the server ends play when the timer reaches zero. */
  app.getState().clock.endsAt = Date.now() - 1
  const expired = await stateNow()
  assert.equal(expired.clock.status, "ended")
  assert.equal(expired.clock.endedBy, "time")
  assert.equal(phaseOf(expired), "ended")
  const locked = await tap(a.id, "network", { garage: pick("network").garage })
  assert.equal(locked.status, 409)
  assert.match(locked.json.error, /Time is up/)
  const late = await addTeam("Too Late")
  assert.equal(late.status, 409, "no new teams once time is up")
  assert.match(late.json.error, /Time is up/)
  assert.equal((await timer({ action: "add", minutes: -1 })).status, 409)
  assert.equal((await timer({ action: "add", minutes: 2 })).json.clock.status, "running", "adding minutes reopens play")
  app.getState().clock.endsAt = Date.now() - 1
  assert.equal((await stateNow()).clock.status, "ended")

  const reset = await timer({ action: "reset" })
  assert.equal(reset.json.clock.status, "open")
  assert.equal(reset.json.clock.endsAt, null)
  assert.equal(reset.json.clock.endedAt, null)
  assert.equal(phaseOf(reset.json), "open")
  assert.equal((await tap(a.id, "network", { garage: pick("network").garage })).status, 200, "Reset timer reopens play, untimed")
  assert.equal((await addTeam("In Time")).status, 201)
  app.getState().clock.endsAt = Date.now() - 1
  assert.equal((await stateNow()).clock.status, "open", "an open session never expires")
})

test("every host and SA route needs its PIN; team routes do not; a PIN never appears in a response", async () => {
  const [a] = await newGame("Guarded")
  const hostRoutes = [
    ["/api/host/timer", { action: "start", minutes: 5 }],
    ["/api/host/timer", { action: "reset" }],
    ["/api/host/race", {}],
    ["/api/host/readout", {}],
    ["/api/host/unrace", {}],
    ["/api/host/reset", {}],
    ["/api/host/budget", { budget: "generous" }],
    ["/api/host/team", { team: a.id, action: "rename", name: "Hijacked" }],
    ["/api/host/team", { team: a.id, action: "remove" }],
  ]
  let n = 0
  for (const [path, body] of hostRoutes) {
    for (const pin of [null, "wrong", PINS.leader, PINS.race]) {
      const res = await call(path, body, pin, null, `192.0.2.${++n}`)
      assert.equal(res.status, 403, `${path} ${JSON.stringify(body)} with ${pin || "no PIN"}`)
      assert.match(res.json.error, /Host PIN required/)
    }
  }
  await lockAll(a.id, "dc")
  const upgradeBody = { station: "dc", team: a.id, upgrade: UPGRADES.dc[0].id }
  assert.equal((await call("/api/architect/upgrade", upgradeBody, null, "dc", `192.0.2.${++n}`)).status, 403, "an upgrade with no PIN")
  assert.equal((await call("/api/architect/upgrade", upgradeBody, PINS.race, "dc", `192.0.2.${++n}`)).status, 403, "an upgrade with the wrong PIN")
  assert.equal((await call("/api/architect/upgrade", upgradeBody, PINS.leader, "oem", `192.0.2.${++n}`)).status, 403, "an upgrade from another table's SA")
  assert.equal((await call("/api/architect/upgrade", upgradeBody, PINS.leader, null, `192.0.2.${++n}`)).status, 403, "an upgrade from an SA signed in at no table")
  assert.equal((await call("/api/race/run", { password: PINS.host }, null, null, `192.0.2.${++n}`)).status, 403, "the projector needs the race password")
  assert.equal((await call("/api/race/run", {}, null, null, `192.0.2.${++n}`)).status, 403)
  const after = await stateNow()
  assert.deepEqual(after.teams.map((t) => t.name), ["Guarded"], "nothing changed")
  assert.equal(after.clock.status, "open")
  assert.equal(after.settings.budget, "standard")
  assert.equal(after.race, null)

  assert.deepEqual(teamOf(after, a.id).upgrades, {}, "no upgrade was added")

  /* Team actions carry no PIN at all. */
  assert.equal((await lockAll(a.id, "oem")).status, 200)

  /* No response carries a PIN: the state, health, a good login, a bad login. */
  const login = await call("/api/login", { pin: PINS.host })
  const bad = await call("/api/login", { pin: "nope" }, null, null, `192.0.2.${++n}`)
  for (const res of [await call("/api/state"), await call("/api/health"), login, bad, await host("/api/host/timer", { action: "reset" })]) {
    for (const pin of [...Object.values(PINS), ...Object.values(DEFAULT_PINS)]) assert.ok(!res.text.includes(pin), "a response carries a PIN value")
  }
})

test("one-shot choices: no brief step, the first tap locks a dial, the third lock finishes and scores the table, and a finished table refuses every change", async () => {
  const [a] = await newGame("Alpha", "Beta")
  const first = await tap(a.id, "network", { link: "redundant" })
  assert.equal(first.status, 200, "accepted with no brief read: that step is gone")
  assert.deepEqual(first.json.locked, ["link"])
  assert.equal(first.json.finished, null)
  const again = await tap(a.id, "network", { link: "single" })
  assert.equal(again.status, 409, "a locked dial cannot change")
  assert.match(again.json.error, /That choice is locked/)
  assert.equal(teamOf(await stateNow(), a.id).choices.link, "redundant", "the first pick stands")
  const same = await tap(a.id, "network", { link: "redundant" })
  assert.equal(same.status, 409, "even tapping the same setting again is refused: one tap decides it")
  const mixed = await tap(a.id, "network", { path: "crossconnect", link: "single" })
  assert.equal(mixed.status, 207, "a batch with one accepted and one refused key answers 207")
  assert.deepEqual(mixed.json.rejected, ["link"])
  assert.deepEqual(mixed.json.locked.sort(), ["link", "path"])
  const bad = await tap(a.id, "network", { link: "bogus", size: "medium" })
  assert.equal(bad.status, 409, "a batch where nothing is accepted answers 409")
  assert.match(bad.json.error, /not a setting on this table|locked/)
  for (const junk of [null, "x", 7, ["link"]]) assert.equal((await call(`/api/teams/${a.id}/choices`, { station: "network", choices: junk })).status, 200, "choices that are not an object change nothing")
  const two = await stateNow()
  assert.deepEqual(teamOf(two, a.id).finished, {}, "two locks do not finish a table")
  assert.equal(teamSeconds(teamOf(two, a.id)), 0, "and score nothing")
  assert.deepEqual(two.recent, [])

  const third = await tap(a.id, "network", { garage: pick("network").garage })
  assert.equal(third.status, 200)
  assert.equal(third.json.locked.length, 3)
  const board = boardFor("network", pick("network"))
  assert.deepEqual({ ...third.json.finished, at: 0 }, { at: 0, fit: board.fit, seconds: board.seconds, status: "zone", inZone: true }, "the third lock finishes the table with the board the iPad shows")
  assert.ok(third.json.finished.at > 0)
  const s = await stateNow()
  const team = teamOf(s, a.id)
  assert.deepEqual(team.finished.network, third.json.finished)
  assert.equal(teamSeconds(team), board.seconds, "the table scores the moment it is finished: nobody approves it")
  const row = standings(s).find((r) => r.team.id === a.id)
  assert.deepEqual([row.position, row.done, row.points], [1, 1, tablePoints(board.fit)])
  assert.deepEqual({ ...s.recent[0], at: 0 }, { at: 0, team: a.id, station: "network", kind: "found", text: `Alpha found ${board.seconds.toFixed(2)} s at Connectivity` }, "the ticker records it")

  const frozen = await tap(a.id, "network", { link: "single" })
  assert.equal(frozen.status, 409)
  assert.match(frozen.json.error, /This table is finished: its three choices are final/)
  assert.equal((await tap(a.id, "network", { path: "public" })).status, 409, "nothing on a finished table changes")
  assert.deepEqual(teamOf(await stateNow(), a.id).choices, pick("network"))
  assert.equal((await tap(a.id, "dc", { location: "colo" })).status, 200, "another table opens with its first tap")
})

test("scoring: seconds add up over finished tables, an unfinished table is the standard setup, and a breach finds nothing", async () => {
  const [zone, over, part] = await newGame("Zone", "Over", "Part")
  await lockAll(zone.id, "oem")
  await lockAll(zone.id, "dc")
  await lockAll(over.id, "oem", OVER_CAP)
  await tap(part.id, "oem", { vendor: "tier1" })
  await tap(part.id, "oem", { payment: "lease" })
  const s = await stateNow()
  const rows = Object.fromEntries(standings(s).map((r) => [r.team.name, r]))
  const oem = boardFor("oem", pick("oem"))
  const dc = boardFor("dc", pick("dc"))
  assert.equal(rows.Zone.seconds, Math.round((oem.seconds + dc.seconds) * 100) / 100)
  assert.deepEqual([rows.Zone.position, rows.Zone.done, rows.Zone.points], [1, 2, tablePoints(oem.fit) + tablePoints(dc.fit)])
  assert.equal(tablePoints(100), 28, "about a quarter of FIT a table: four tables give about 100")
  assert.equal(tablePoints(80), 22)
  const overDone = teamOf(s, over.id).finished.oem
  assert.equal(overDone.status, "over")
  assert.equal(overDone.inZone, false)
  assert.ok(overDone.fit <= 40)
  assert.equal(rows.Over.seconds, 0, "over a cap is not allowed: it finds nothing")
  assert.equal(rows.Over.done, 1, "but the table is finished and cannot be played again")
  assert.ok(rows.Zone.tables.oem.points >= rows.Over.points * 2, `in zone ${rows.Zone.tables.oem.points} vs over the cap ${rows.Over.points}`)
  assert.deepEqual([rows.Part.seconds, rows.Part.done, rows.Part.points], [0, 0, 0], "two of three locks: still the standard setup")
  assert.deepEqual(teamOf(s, part.id).finished, {})
  assert.ok(s.recent.some((e) => e.kind === "blocked" && e.text === "Over: not allowed at OEMs, over the CapEx cap"), JSON.stringify(s.recent.map((e) => e.text)))
  assert.equal(tableStory(teamOf(s, zone.id), "oem").text, "Finished in the zone.")
  assert.match(tableStory(teamOf(s, over.id), "oem").text, /^Finished, but not allowed: over the capex cap\.$/)
  assert.match(tableStory(teamOf(s, part.id), "oem").text, /^Only 2 of 3 choices were locked, so this table stayed on the standard setup\.$/)
  assert.match(tableStory(teamOf(s, part.id), "dc").text, /^Not played/)
})

test("the Solutions Architect's upgrade: the table must be finished and in the zone, once only, worth 1–2%, and it shows in the seconds, the state and the ticker", async () => {
  for (const station of STATIONS) {
    const list = UPGRADES[station.id]
    assert.ok(list.length >= 2 && list.length <= 3, `${station.id}: two or three upgrades`)
    assert.equal(new Set(list.map((u) => u.id)).size, list.length)
    assert.ok(new Set(list.map((u) => u.gain)).size > 1, `${station.id}: the gains vary`)
    for (const u of list) {
      assert.ok(u.gain >= 1 && u.gain <= 2, `${u.id}: a gain of 1–2% (${u.gain})`)
      assert.ok(u.name.length > 5 && u.text.length > 20 && u.text.split(/\s+/).length <= 18, `${u.id}: a name and one plain sentence`)
      assert.ok(upgradeSeconds(u.gain) >= 0.02 && upgradeSeconds(u.gain) <= 0.04, `${u.id}: worth 0.02–0.04 s`)
    }
  }
  const [a, b, c] = await newGame("Argued", "OverCap", "Partway")
  await lockAll(a.id, "dc")
  await lockAll(b.id, "oem", OVER_CAP)
  await tap(c.id, "dc", { location: "colo" })
  await lockAll(c.id, "network", { link: "redundant", path: "public", garage: "umbilical" })
  const u = UPGRADES.dc[1]

  const early = await upgradeAs("dc", c.id, u.id)
  assert.equal(early.status, 409)
  assert.match(early.json.error, /has not finished this table/)
  const breach = await upgradeAs("oem", b.id, UPGRADES.oem[0].id)
  assert.equal(breach.status, 409)
  assert.match(breach.json.error, /not in the zone \(over the CapEx cap\)/)
  const off = await upgradeAs("network", c.id, UPGRADES.network[0].id)
  assert.equal(off.status, 409)
  assert.match(off.json.error, /not in the zone \(off target\)/)
  assert.equal((await upgradeAs("dc", a.id, "nitro")).status, 400, "an unknown upgrade")
  assert.equal((await upgradeAs("dc", a.id, UPGRADES.oem[0].id)).status, 400, "another table's upgrade")
  assert.equal((await upgradeAs("dc", "t99", u.id)).status, 404)
  assert.equal((await upgradeAs("ai", a.id, u.id)).status, 400, "a retired table")
  assert.equal((await upgradeAs("dc", a.id, u.id, "wrong")).status, 403)
  assert.equal((await upgradeAs("dc", a.id, u.id, PINS.leader, "network")).status, 403, "the Connectivity SA cannot upgrade Datacenter & Power")
  const untouched = await stateNow()
  assert.ok(untouched.teams.every((t) => Object.keys(t.upgrades).length === 0), "none of that added an upgrade")

  const before = teamSeconds(teamOf(untouched, a.id))
  const ok = await call("/api/architect/upgrade", { station: "dc", team: a.id, upgrade: u.id, by: "  Sam Carter\u0000 " }, PINS.leader, "dc")
  assert.equal(ok.status, 200)
  const team = teamOf(ok.json, a.id)
  assert.deepEqual({ ...team.upgrades.dc, at: 0 }, { id: u.id, gain: u.gain, at: 0, by: "Sam Carter" })
  assert.equal(teamSeconds(team), Math.round((before + upgradeSeconds(u.gain)) * 100) / 100, "the upgrade adds its seconds to the table")
  assert.ok(upgradeSeconds(u.gain) < 0.25 / 5, "and stays far smaller than getting a table right")
  assert.equal(standings(ok.json).find((r) => r.team.id === a.id).tables.dc.upgrade.name, u.name)
  assert.deepEqual({ ...ok.json.recent[0], at: 0 }, { at: 0, team: a.id, station: "dc", kind: "upgrade", text: "Argued earned an upgrade at Datacenter & Power" })
  const twice = await upgradeAs("dc", a.id, UPGRADES.dc[0].id)
  assert.equal(twice.status, 409, "one upgrade per team per table")
  assert.match(twice.json.error, /already has its upgrade/)
  assert.equal(teamOf(await stateNow(), a.id).upgrades.dc.id, u.id)

  /* The host can add one at any table; nobody can once the race has run. */
  await lockAll(a.id, "network")
  await lockAll(a.id, "compute")
  const byHost = await call("/api/architect/upgrade", { station: "network", team: a.id, upgrade: UPGRADES.network[0].id }, PINS.host)
  assert.equal(byHost.status, 200)
  assert.equal(teamOf(byHost.json, a.id).upgrades.network.by, "Connectivity Solutions Architect")
  await host("/api/host/race", { seed: "upgrades" })
  const late = await upgradeAs("compute", a.id, UPGRADES.compute[0].id)
  assert.equal(late.status, 409)
  assert.match(late.json.error, /race has run/)
  await host("/api/host/unrace", {})
})

test("the race runs at any time on the finished tables, upgrades included, and clearing it reopens play", async () => {
  const [a, b] = await newGame("Alpha", "Beta")
  await lockAll(a.id, "network")
  await lockAll(a.id, "oem", OVER_CAP)
  await tap(b.id, "network", { link: "redundant" })
  assert.equal((await upgradeAs("network", a.id, UPGRADES.network[0].id)).status, 200)
  assert.equal((await host("/api/host/readout", {})).status, 409, "no readouts before the race")
  assert.equal(phaseOf(await stateNow()), "open", "no timer has run")
  const race = await host("/api/host/race", { seed: "gate" })
  assert.equal(race.status, 200, "the host runs the race at any time, with no timer")
  assert.equal(race.json.clock.status, "ended", "running the race ends play")
  assert.equal(race.json.clock.endedBy, "host")
  assert.equal(race.json.race.format, RACE_FORMAT)
  const rows = Object.fromEntries(race.json.race.result.results.map((r) => [r.id, r]))
  const team = teamOf(race.json, a.id)
  assert.equal(rows[a.id].found, teamSeconds(team), "the race uses the seconds the ladder shows, upgrade included")
  assert.equal(rows[a.id].found, Math.round((boardFor("network", pick("network")).seconds + upgradeSeconds(UPGRADES.network[0].gain)) * 100) / 100)
  assert.equal(rows[a.id].pitch, tablePoints(team.finished.network.fit) + tablePoints(team.finished.oem.fit), "every finished table earns its table points")
  assert.deepEqual(rows[a.id].notPlayed.sort(), ["compute", "dc"], "tables not finished race on the standard setup")
  assert.deepEqual(rows[b.id].notPlayed.sort(), ["compute", "dc", "network", "oem"], "one lock of three is not a finished table")
  assert.equal(rows[b.id].found, 0)
  assert.equal(rows[b.id].pitch, 0)
  assert.equal((await host("/api/host/race", { seed: "again" })).status, 409, "the race runs once until it is cleared")
  assert.equal((await call("/api/race/run", { password: PINS.race })).status, 409)
  assert.equal((await tap(b.id, "network", { path: "crossconnect" })).status, 409, "the race locks every table")
  assert.equal((await addTeam("After The Flag")).status, 409)
  assert.equal((await timer({ action: "start" })).status, 409, "no timer once the race has run")
  assert.equal((await timer({ action: "reset" })).status, 409)
  assert.equal((await host("/api/host/team", { team: b.id, action: "remove" })).status, 409, "the result names the teams")
  assert.equal((await call("/api/health")).json.phase, "race")
  const readout = await host("/api/host/readout", {})
  assert.ok(readout.json.readout.startedAt > 0)
  assert.equal((await call("/api/health")).json.phase, "readout")

  const cleared = await host("/api/host/unrace", {})
  assert.equal(cleared.json.race, null)
  assert.equal(cleared.json.readout, null)
  assert.equal(cleared.json.clock.status, "open", "clearing the race reopens play, untimed")
  assert.equal((await tap(b.id, "network", { path: "crossconnect" })).status, 200)
  const kept = teamOf(await stateNow(), a.id)
  assert.ok(kept.finished.network && kept.upgrades.network, "finished tables and upgrades survive clearing the race")
  assert.equal((await tap(a.id, "network", { link: "single" })).status, 409, "and stay final")
})

test("the projector runs the race with the race password, during a running timer, and an empty game has nothing to race", async () => {
  await newGame()
  const empty = await call("/api/race/run", { password: PINS.race })
  assert.equal(empty.status, 400)
  assert.match(empty.json.error, /No teams yet/)
  assert.equal((await host("/api/host/race", {})).status, 400)
  assert.equal((await addTeam("Solo")).status, 201)
  await timer({ action: "start", minutes: 15 })
  const race = await call("/api/race/run", { password: PINS.race, seed: "projector" })
  assert.equal(race.status, 200)
  assert.equal(race.json.race.ranBy, "race screen")
  assert.equal(race.json.clock.status, "ended")
  assert.equal(race.json.race.result.results.length, 1)
  await host("/api/host/unrace", {})
})

test("time up: a finished table still counts and can still earn its upgrade; a table left part-way stays on the standard setup", async () => {
  const [a] = await newGame("Late")
  await lockAll(a.id, "dc")
  await tap(a.id, "oem", { vendor: "tier1" })
  await timer({ action: "start", minutes: 1 })
  app.getState().clock.endsAt = Date.now() - 1
  const refused = await tap(a.id, "oem", { payment: "lease" })
  assert.equal(refused.status, 409, "time is up")
  assert.match(refused.json.error, /Time is up/)
  const s = await stateNow()
  assert.equal(s.clock.status, "ended")
  assert.equal(teamSeconds(teamOf(s, a.id)), boardFor("dc", pick("dc")).seconds, "the finished table counts; the one left at 1 of 3 does not")
  assert.equal((await upgradeAs("dc", a.id, UPGRADES.dc[0].id)).status, 200, "the SA conversation may run past the timer")
  const race = await host("/api/host/race", { seed: "late" })
  const row = race.json.race.result.results.find((r) => r.id === a.id)
  assert.deepEqual(row.notPlayed.sort(), ["compute", "network", "oem"])
  assert.equal(row.found, teamSeconds(teamOf(race.json, a.id)))
  await host("/api/host/unrace", {})
})

test("the ticker keeps the latest results only, newest first", async () => {
  const teams = await newGame("One", "Two", "Three", "Four")
  for (const t of teams) for (const station of STATIONS) await lockAll(t.id, station.id)
  const s = await stateNow()
  assert.equal(RECENT_MAX, 12)
  assert.equal(s.recent.length, RECENT_MAX, "sixteen results, twelve kept")
  for (const e of s.recent) assert.deepEqual(Object.keys(e).sort(), ["at", "kind", "station", "team", "text"])
  assert.ok(s.recent.every((e, i) => i === 0 || e.at <= s.recent[i - 1].at), "newest first")
  assert.deepEqual([s.recent[0].team, s.recent[0].station], [teams[3].id, STATIONS[3].id])
  assert.ok(!s.recent.some((e) => e.team === teams[0].id), "the oldest results have dropped off")
  assert.ok(s.recent.every((e) => /^(One|Two|Three|Four) found 0\.\d\d s at /.test(e.text)))
})

test("the poll: an unchanged game is answered without the state, a changed one with it and the server's clock", async () => {
  const [a] = await newGame("Poll")
  const s = await stateNow()
  assert.ok(Math.abs(s.now - Date.now()) < 5000)
  const same = await call(`/api/state?since=${s.version}&game=${s.id}`)
  assert.deepEqual(Object.keys(same.json).sort(), ["id", "now", "unchanged", "version"])
  assert.equal(same.json.unchanged, true)
  assert.equal((await call(`/api/state?since=${s.version}&game=another-game`)).json.teams.length, 1, "another game's version is never 'unchanged'")
  await tap(a.id, "dc", { location: "colo" })
  const next = await call(`/api/state?since=${s.version}&game=${s.id}`)
  assert.equal(next.json.version, s.version + 1)
  assert.equal(next.json.teams[0].choices.location, "colo")
  assert.ok(next.json.now >= s.now)
  assert.deepEqual({ ...next.json, now: 0 }, { ...app.getState(), now: 0 }, "the poll carries the whole state and nothing else")
})

test("removed routes and retired tables are gone", async () => {
  const [a] = await newGame("A")
  await lockAll(a.id, "dc")
  const gone = ["/api/host/setup", "/api/host/phase", "/api/host/architect", "/api/leader/architect", "/api/host/clock", "/api/host/queue",
    "/api/architect/pitch", "/api/architect/decide", "/api/architect/availability",
    ...["architect", "submit", "call", "brief", "checkin", "checkout", "presence", "sim"].map((action) => `/api/teams/${a.id}/${action}`)]
  for (const path of gone) assert.equal((await call(path, { station: "dc", team: a.id, action: "start", decision: "approve" }, PINS.host, "dc")).status, 404, path)
  assert.equal((await call("/api/presence")).status, 404, "GET /api/presence")
  const s = await stateNow()
  for (const key of ["tables", "queues", "architects", "pitches"]) assert.equal(s[key], undefined, `the state has no ${key}`)
  for (const old of ["ai", "storage", "governance"]) assert.equal((await call(`/api/teams/${a.id}/choices`, { station: old, choices: {} })).status, 400, `${old} is not a table`)
  assert.equal((await call("/api/login", { pin: PINS.leader, station: "ai" })).status, 400)
})

test("PINs: one event PIN by default, the environment may override, and nothing in the saved game can set one", async () => {
  const eventPin = DEFAULT_PINS.host
  assert.match(eventPin, /^[A-Za-z0-9_-]{4,64}$/)
  assert.deepEqual(DEFAULT_PINS, { host: eventPin, leader: eventPin, race: eventPin }, "one PIN for every role by default")
  assert.deepEqual(PIN_NAMES, { host: "HOST_PIN", leader: "LEADER_PIN", race: "RACE_PIN" })
  assert.deepEqual(resolvePins({}), DEFAULT_PINS)
  assert.deepEqual(resolvePins({ HOST_PIN: "h1" }), { host: "h1", leader: eventPin, race: eventPin })
  const summary = pinSummary({ HOST_PIN: "secret-value" })
  assert.match(summary, /HOST_PIN \(from the environment\)/)
  assert.match(summary, /LEADER_PIN \(default\)/)
  assert.ok(!summary.includes("secret-value") && !summary.includes(eventPin), "the summary never carries a PIN value")

  const other = await mkdtemp(join(tmpdir(), "podium-pins-"))
  try {
    await writeFile(join(other, "state.json"), JSON.stringify({ id: "pinned", version: 3, settings: {}, clock: { status: "lobby" }, teams: [], pins: { host: "evil", leader: "evil", race: "evil" } }))
    const fresh = createApp({ dataDir: other, env: {} })
    const srv = createServer(fresh.handle)
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve))
    const url = `http://127.0.0.1:${srv.address().port}`
    const post = (body) => fetch(`${url}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    try {
      assert.equal(fresh.getState().pins, undefined, "a pins key in the file is dropped")
      assert.equal((await post({ pin: "evil" })).status, 403, "the saved file cannot set a PIN")
      assert.equal((await (await post({ pin: eventPin })).json()).role, "host", "the event PIN with no table signs the host in")
      assert.deepEqual(await (await post({ pin: eventPin, station: "dc" })).json(), { role: "architect", station: "dc" }, "the event PIN with a table signs the Solutions Architect in, scoped to that table")
      assert.equal((await post({ pin: eventPin, station: "ai" })).status, 400, "a retired table is refused")
      const sa = await fetch(`${url}/api/login`, { method: "POST", headers: { "content-type": "application/json", "x-pin": eventPin }, body: JSON.stringify({ pin: eventPin, station: "dc" }) })
      assert.equal((await sa.json()).role, "architect")
      const raced = await fetch(`${url}/api/race/run`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: eventPin }) })
      assert.equal(raced.status, 400, "the race password is accepted (no teams yet is the only complaint)")
      const text = await (await fetch(`${url}/api/state`)).text()
      assert.ok(!text.includes(eventPin) && !text.includes("evil"), "the state never carries a PIN")
    } finally {
      fresh.close()
      await new Promise((resolve) => srv.close(resolve))
    }
  } finally {
    await rm(other, { recursive: true, force: true })
  }
})

test("PIN-protected routes rate limit repeated failed attempts per client IP", async () => {
  const ip = "203.0.113.77"
  for (let i = 0; i < 10; i++) assert.equal((await call("/api/login", { pin: `bad-${i}` }, null, null, ip)).status, 403)
  const limited = await call("/api/login", { pin: PINS.host }, null, null, ip)
  assert.equal(limited.status, 429)
  assert.equal((await call("/api/host/timer", { action: "start" }, PINS.host, null, ip)).status, 429, "the timer is behind the same limit")
  assert.equal((await call("/api/login", { pin: PINS.host }, null, null, "203.0.113.78")).status, 200, "other clients are unaffected")
  assert.equal((await addTeam("Not Limited", ip)).status === 429, false, "joining as a team is not a PIN route")
})

test("state survives a server restart: choices, finished tables, upgrades, the ticker and the timer", async () => {
  const [a] = await newGame("Keep A", "Keep B")
  await timer({ action: "start", minutes: 20 })
  await tap(a.id, "dc", { location: "colo" })
  await tap(a.id, "dc", { cooling: "liquid" })
  await lockAll(a.id, "network")
  assert.equal((await upgradeAs("network", a.id, UPGRADES.network[1].id)).status, 200)
  const before = app.getState()
  const restarted = createApp({ dataDir: dir, env: ENV })
  try {
    const again = restarted.getState()
    assert.equal(again.id, before.id)
    assert.deepEqual(again.teams.map((t) => [t.id, t.name, t.color]), before.teams.map((t) => [t.id, t.name, t.color]))
    assert.equal(again.teamSeq, 2)
    assert.deepEqual(again.teams[0].choices, { location: "colo", cooling: "liquid", ...pick("network") })
    assert.equal(again.teams[0].finished.dc, undefined, "two locks do not finish a table")
    assert.deepEqual(again.teams[0].finished.network, before.teams[0].finished.network)
    assert.deepEqual(again.teams[0].upgrades, before.teams[0].upgrades)
    assert.deepEqual(again.recent, before.recent)
    assert.equal(again.clock.status, "running")
    assert.equal(again.clock.endsAt, before.clock.endsAt)
    assert.deepEqual(again, before, "nothing else changed either")
  } finally {
    restarted.close()
  }
})

test("a save written before the simplification loads cleanly: teams and choices kept, three locks count as finished, the old race cleared", async () => {
  const raw = await readFile(new URL("./fixtures/save-before-simplification.json", import.meta.url), "utf8")
  const saved = JSON.parse(raw)
  /* The fixture was written by the server as it was before this work: queues, reviews, attempts, read briefs and a 56-lap race. */
  assert.ok(saved.queues && saved.architects && saved.tables && saved.race && saved.race.format === undefined && saved.readout, "the fixture is in the old format")
  assert.ok(saved.teams.length === 2 && saved.teams.every((t) => t.briefRead && t.reviews && t.attempts && t.plans))
  assert.equal(saved.teams[0].reviews.network.status, "approved")
  assert.equal(saved.teams[1].reviews.compute.status, "rejected")
  for (const pin of Object.values(DEFAULT_PINS)) assert.ok(!raw.toLowerCase().includes(pin.toLowerCase()), "the fixture holds no PIN")

  const other = await mkdtemp(join(tmpdir(), "podium-fixture-"))
  await writeFile(join(other, "state.json"), raw)
  const loaded = createApp({ dataDir: other, env: ENV })
  const srv = createServer(loaded.handle)
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${srv.address().port}`
  const post = async (path, body, pin, station) => {
    const res = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json", ...(pin ? { "x-pin": pin } : {}), ...(station ? { "x-station": station } : {}) }, body: JSON.stringify(body) })
    return { status: res.status, json: await res.json() }
  }
  try {
    assert.deepEqual(await readdir(other), ["state.json"], "the save was read, not set aside as damaged")
    const s = structuredClone(loaded.getState())
    assert.deepEqual(Object.keys(s).sort(), ["clock", "id", "race", "readout", "recent", "settings", "teamSeq", "teams", "version"], "queues, pitches, availability and seats are dropped")
    assert.deepEqual([s.id, s.version, s.teamSeq], [saved.id, saved.version, 2])
    assert.deepEqual(s.settings, { budget: "standard", stations: ["network", "oem", "dc", "compute"] })
    assert.deepEqual(s.teams.map((t) => [t.id, t.name, t.color]), saved.teams.map((t) => [t.id, t.name, t.color]), "the teams are kept")
    for (const t of s.teams) assert.deepEqual(Object.keys(t).sort(), ["choices", "color", "finished", "id", "name", "touched", "upgrades"], "reviews, attempts, ghosts, plans and read briefs are dropped")
    const [one, two] = s.teams
    assert.deepEqual(one.choices, saved.teams[0].choices, "every choice is kept")
    assert.deepEqual(one.finished.network, { at: saved.teams[0].submitted.network, fit: 95, seconds: 0.32, status: "zone", inZone: true }, "the approved table is finished")
    assert.equal(one.finished.oem.status, "over", "a table with three locks is finished whatever its old review status: this one was locked and queued, never approved")
    assert.equal(one.finished.oem.at, saved.teams[0].submitted.oem)
    assert.deepEqual(one.touched, saved.teams[0].touched)
    assert.deepEqual(two.choices, { location: "colo", cooling: "liquid", size: "medium" }, "a rejected table keeps only what was locked again, as the old game left it")
    assert.deepEqual(two.finished, {}, "part-way tables are not finished")
    assert.equal(s.race, null, "the old 56-lap race result cannot be shown by this version: it is cleared")
    assert.equal(s.readout, null)
    assert.deepEqual(s.clock, { status: "open", totalMs: 0, endsAt: null, remainingMs: null, endedAt: null, endedBy: null, pausedAt: null }, "and play reopens untimed, as Clear the race would")
    assert.deepEqual(s.recent, [])
    assert.equal(teamSeconds(one), 0.32)
    assert.equal(teamSeconds(two), 0)

    /* The migrated game plays on: a team carries on where it left off, the SA upgrades a finished table, a new team joins, the race runs. */
    assert.equal((await post("/api/teams/t2/choices", { station: "dc", choices: { power: "cap85" } })).json.finished.inZone, true)
    assert.equal((await post("/api/teams/t1/choices", { station: "network", choices: { link: "single" } })).status, 409, "a finished table stays final")
    assert.equal((await post("/api/architect/upgrade", { station: "network", team: "t1", upgrade: UPGRADES.network[0].id }, PINS.leader, "network")).status, 200)
    assert.equal((await post("/api/teams", { name: "Walk Ins" })).json.team.id, "t3")
    assert.equal((await post("/api/host/race", { seed: "after" }, PINS.host)).status, 200)

    /* What it saved is in today's format and reloads as it is. */
    const again = createApp({ dataDir: other, env: ENV })
    assert.deepEqual(again.getState(), JSON.parse(JSON.stringify(loaded.getState())))
    assert.equal(again.getState().race.format, RACE_FORMAT)
  } finally {
    loaded.close()
    await new Promise((resolve) => srv.close(resolve))
    await rm(other, { recursive: true, force: true })
  }
})

test("older saves migrate too: retired tables and stray keys go, an old locked plan fills its dials, a sent-back table with three choices is finished", () => {
  const plan = { id: "OLD01", station: "network", at: 1000, budget: "standard", choices: pick("network"), fit: 90, status: "zone", inZone: true, decisions: [], board: { seconds: 0.3, values: {} } }
  const endsAt = Date.now() + 60_000
  const s = migrateState({
    id: "old", version: 9, settings: { stations: ["compute", "ai", "storage", "network", "oem"], gameMinutes: 90, briefMinutes: 5, playMinutes: 35 }, clock: { status: "running", endsAt }, pins: { host: "x" },
    tables: { network: { team: "t1" } }, queues: { network: [{ team: "t2" }] }, architects: { network: { available: true } }, pitches: {},
    teams: [
      { id: "t1", name: "Old", rank: 3, tier: "midfield", choices: { cpu: "grace", link: "redundant" }, architect: { enabled: true }, briefRead: { network: 5 }, upgrades: { network: { id: "steering", gain: 9 } } },
      { id: "t2", name: "Locked", choices: { ...pick("oem") }, plans: { network: plan }, submitted: { network: 1000 }, reviews: { network: { status: "approved", by: "A", at: 2000, points: 25 }, oem: { status: "sentBack", by: "B", at: 3000, reason: "Again" } }, pitch: { network: 25 }, attempts: { network: 1 }, previous: { oem: { vendor: "dgx" } } },
      null, "junk",
    ],
  })
  assert.equal(s.pins, undefined)
  assert.deepEqual(Object.keys(s).sort(), ["clock", "id", "race", "readout", "recent", "settings", "teamSeq", "teams", "version"])
  assert.deepEqual(s.settings, { budget: "standard", stations: ["compute", "network", "oem"] }, "retired tables and the old session plan's minutes are gone")
  assert.equal(s.clock.status, "running", "a running timer carries on")
  assert.equal(s.clock.endsAt, endsAt)
  assert.equal(s.teamSeq, 2)
  const [t1, t2] = s.teams
  assert.equal(s.teams.length, 2, "entries that are not teams are dropped")
  assert.deepEqual(t1, { id: "t1", name: "Old", color: TEAM_COLORS[0], choices: { link: "redundant" }, touched: {}, finished: {}, upgrades: {} }, "invalid choices, tiers and ranks go; an upgrade on a table that is not finished goes too")
  assert.deepEqual(t2.choices, { ...pick("oem"), ...pick("network") }, "the old plan's choices count as locks")
  assert.equal(t2.finished.network.at, 1000)
  assert.equal(t2.finished.network.inZone, true)
  assert.ok(t2.finished.oem, "three choices are a finished table, sent back or not")
  assert.deepEqual(Object.keys(t2).sort(), ["choices", "color", "finished", "id", "name", "touched", "upgrades"])
  for (const junk of [null, {}, { teams: "none" }, [], "state"]) assert.throws(() => migrateState(junk), /not a Podium state file/)
})

test("saved clocks, races and tickers: old phases become open play, a timer carries on, a race in today's format is kept and an older one is cleared", () => {
  const teams = () => [
    { id: "t1", name: "Scuderia Silicon", color: "#e10600", choices: { ...pick("network"), vendor: "tier1" }, touched: { network: 900, oem: 950 }, finished: { network: { at: 1000 } }, upgrades: { network: { id: UPGRADES.network[0].id, gain: 7, at: 1500, by: "Sam" } } },
    { id: "t2", name: "Photon Racing", color: "#00a3ff", choices: {} },
  ]
  const settings = { briefMinutes: 5, playMinutes: 35, budget: "tight", stations: ["network", "oem", "dc", "compute"] }
  const lobbyClock = { status: "lobby", totalMs: 35 * 60_000, endsAt: null, remainingMs: null, endedAt: null, endedBy: null }
  const load = (saved) => migrateState({ id: "host-run", version: 41, settings, readout: null, race: null, ...saved, teams: teams() })
  const old = { lobby: { status: "idle", endsAt: null }, brief: { status: "running", startedAt: Date.now(), endsAt: Date.now() + 240_000 }, briefDone: { status: "done", endsAt: Date.now() - 5 } }
  for (const [phase, brief] of Object.entries(old)) {
    const s = load({ brief, clock: lobbyClock })
    assert.equal(phaseOf(s), "open", `${phase} becomes open play`)
    assert.deepEqual(s.clock, { status: "open", totalMs: 0, endsAt: null, remainingMs: null, endedAt: null, endedBy: null, pausedAt: null }, `${phase}: no timer`)
    assert.equal(s.brief, undefined, "the host-run brief is dropped")
    assert.deepEqual(s.settings, { budget: "tight", stations: ["network", "oem", "dc", "compute"] }, "the budget level is kept")
    assert.deepEqual([s.id, s.version, s.teamSeq], ["host-run", 41, 2])
    const [t1] = s.teams
    assert.deepEqual(t1.choices, { ...pick("network"), vendor: "tier1" })
    const board = boardFor("network", pick("network"), "tight")
    assert.deepEqual(t1.finished, { network: { at: 1000, fit: board.fit, seconds: board.seconds, status: board.status, inZone: board.inZone } }, "a finished table is re-scored on the saved budget")
    assert.deepEqual(t1.upgrades, board.inZone ? { network: { id: UPGRADES.network[0].id, gain: UPGRADES.network[0].gain, at: 1500, by: "Sam" } } : {}, "an upgrade's gain always comes from the catalog")
  }

  /* A race in today's format, mid-readout: the result and the readout survive, and play stays closed until the race is cleared. */
  const race = { format: RACE_FORMAT, seed: "kept", ranAt: 5000, ranBy: "host", budget: "tight", result: { results: [{ id: "t1", position: 1 }, { id: "t2", position: 2 }], standings: [{ id: "t1" }, { id: "t2" }], events: [] } }
  const ended = { ...lobbyClock, status: "ended", remainingMs: 0, endedAt: 4000, endedBy: "host" }
  const raced = load({ clock: ended, race, readout: { startedAt: 6000, endsAt: 6000 + 9 * 60_000 } })
  assert.deepEqual(raced.race, race, "the finished race is kept as it was")
  assert.deepEqual(raced.readout, { startedAt: 6000 }, "the readout carries on")
  assert.equal(phaseOf(raced), "readout")
  assert.equal(raced.clock.endedAt, 4000)

  /* A race from an older version cannot be shown: it is cleared as "Clear the race" would, so play reopens untimed. */
  const stale = load({ clock: ended, race: { ...race, format: undefined }, readout: { startedAt: 6000 } })
  assert.equal(stale.race, null)
  assert.equal(stale.readout, null)
  assert.equal(phaseOf(stale), "open")

  /* Time was up but the race had not run: it stays "time is up". A paused timer stays paused with its time. */
  const timeUp = load({ clock: { ...ended, endedBy: "time" } })
  assert.equal(phaseOf(timeUp), "ended")
  assert.equal(timeUp.clock.endedAt, 4000)
  const paused = load({ clock: { ...lobbyClock, status: "paused", remainingMs: 61_000, pausedAt: 3000 } })
  assert.equal(phaseOf(paused), "paused")
  assert.equal(paused.clock.remainingMs, 61_000)

  /* The ticker: only well-formed lines about teams still in the game, capped. */
  const line = (i, extra = {}) => ({ at: 1000 - i, team: "t1", station: "network", kind: "found", text: `line ${i}`, ...extra })
  const recent = load({ clock: lobbyClock, recent: [line(0, { pin: "x" }), line(1, { team: "gone" }), line(2, { station: "ai" }), { text: "no time" }, null, ...Array.from({ length: 20 }, (_, i) => line(i + 3))] }).recent
  assert.equal(recent.length, RECENT_MAX)
  assert.deepEqual(recent[0], { at: 1000, team: "t1", station: "network", kind: "found", text: "line 0" })
  assert.equal(recent[1].text, "line 3")
  assert.deepEqual(load({ clock: lobbyClock, recent: "junk" }).recent, [])
})

test("a damaged state file is kept aside and a blank game starts", async () => {
  const other = await mkdtemp(join(tmpdir(), "podium-bad-"))
  try {
    await writeFile(join(other, "state.json"), "{ not json")
    const fresh = createApp({ dataDir: other, env: ENV })
    fresh.close()
    assert.equal(fresh.getState().teams.length, 0)
    assert.equal(fresh.getState().clock.status, "open")
    assert.ok((await readdir(other)).some((name) => name.startsWith("state.json.damaged-")))
  } finally {
    await rm(other, { recursive: true, force: true })
  }
})

test("reset returns to an empty, open game; static files are served; traversal is refused", async () => {
  const [a] = await newGame("Soon Gone")
  await host("/api/host/budget", { budget: "generous" })
  await timer({ action: "start", minutes: 5 })
  const beforeId = (await stateNow()).id
  assert.equal((await call("/api/host/reset", {}, "nope")).status, 403)
  const reset = await host("/api/host/reset", {})
  assert.equal(reset.json.teams.length, 0)
  assert.equal(reset.json.clock.status, "open", "a reset game is open for play, untimed")
  assert.equal(reset.json.settings.budget, "standard")
  assert.notEqual(reset.json.id, beforeId, "a new game id tells every iPad to forget its team")
  assert.equal((await call("/api/health")).json.phase, "open")
  assert.equal((await tap(a.id, "dc", { location: "colo" })).status, 404)
  const again = await addTeam("First Again")
  assert.equal(again.json.team.id, "t1")
  for (const page of ["/", "/station.html", "/host.html", "/race.html", "/js/station.js", "/css/app.css"]) {
    const res = await fetch(base + page)
    assert.equal(res.status, 200, page)
    assert.equal(res.headers.get("x-content-type-options"), "nosniff")
  }
  for (const bad of ["/..%2f..%2fserver.mjs", "/%E0%A4%A", "/../package.json"]) {
    const r = await fetch(base + bad)
    assert.ok([400, 403, 404].includes(r.status), `${bad} → ${r.status}`)
    assert.ok(!(await r.text()).includes("createApp"))
  }
})
