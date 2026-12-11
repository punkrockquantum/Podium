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
import { timelineFor, teamsOnly, computerCars, COMPUTER_CARS, START_LEAD_MS, FINISH_GRACE_S } from "../public/js/raceday.js"
import { distanceAt } from "../public/js/physics.js"
import { respond } from "../cloud/adapter.mjs"
import { pick } from "./routes.js"

const json = async (response) => ({ status: response.status, json: await response.json() })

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
    assert.deepEqual(Object.keys(s).sort(), ["clock", "id", "race", "readout", "recent", "seats", "settings", "sync", "teamSeq", "teams", "version"], "the state holds no queues, pitches or table check-ins")
    assert.deepEqual(s.sync, { host: "", via: "", game: null, full: true, queue: [], moved: {}, notes: [], refs: {}, gone: [] }, "and the bookkeeping for linked games is empty")
    assert.equal(s.clock.status, "open")
    assert.equal(s.clock.endsAt, null, "nothing expires")
    assert.equal(s.settings.budget, "standard", "the budget level is Standard with no action needed")
    const made = await post("/api/teams", { name: "  Walk Ins  " })
    assert.equal(made.status, 201)
    assert.equal(made.json.team.name, "Walk Ins", "the name is trimmed")
    assert.equal(made.json.team.id, "t1")
    assert.equal(made.json.team.color, TEAM_COLORS[0])
    assert.deepEqual(Object.keys(made.json.team).sort(), ["choices", "color", "entered", "finished", "id", "name", "touched", "upgrades"], "a team is its identity, choices, finished tables, upgrades and whether it has entered the race")
    assert.equal(made.json.team.entered, null)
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
    ["/api/host/seat", { team: a.id }],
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

  /* Team actions carry no PIN at all: choices, entering the race, the driving seat. */
  assert.equal((await lockAll(a.id, "oem")).status, 200)
  const seat = await call(`/api/teams/${a.id}/seat`, { action: "claim" })
  assert.equal(seat.status, 200)
  assert.equal((await call(`/api/teams/${a.id}/seat`, { action: "release", token: seat.json.token })).status, 200)
  assert.equal((await call(`/api/teams/${a.id}/enter`, {})).status, 200)
  assert.equal((await call("/api/race/live")).status, 200)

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
  await host("/api/host/race", {})
  const late = await upgradeAs("compute", a.id, UPGRADES.compute[0].id)
  assert.equal(late.status, 409)
  assert.match(late.json.error, /race has started/)
  await host("/api/host/unrace", {})
})

test("entering the race: a team with a finished table locks its car when it chooses; the host's start enters everyone else", async () => {
  const [a, b, c] = await newGame("Ready", "Not Yet", "Never")
  const enter = (id) => call(`/api/teams/${id}/enter`, {})
  const early = await enter(a.id)
  assert.equal(early.status, 409)
  assert.match(early.json.error, /Finish at least one table before entering the race/)
  await lockAll(a.id, "compute")
  await tap(a.id, "dc", { location: "colo" })
  await tap(b.id, "dc", { location: "colo" })
  const entered = await enter(a.id)
  assert.equal(entered.status, 200, "no PIN: the team decides for itself")
  assert.equal(entered.json.team.entered.by, "team")
  assert.ok(entered.json.team.entered.at > 0)
  assert.equal((await enter(a.id)).json.team.entered.at, entered.json.team.entered.at, "entering twice changes nothing")
  assert.equal((await enter("t99")).status, 404)
  const locked = await tap(a.id, "dc", { cooling: "liquid" })
  assert.equal(locked.status, 409, "after entering, the server refuses further choices for that team")
  assert.match(locked.json.error, /Your car is on the grid: it is locked/)
  assert.equal((await tap(b.id, "dc", { cooling: "liquid" })).status, 200, "other teams play on")
  assert.equal((await upgradeAs("compute", a.id, UPGRADES.compute[0].id)).status, 200, "a car on the grid can still earn an upgrade until the race starts")
  assert.equal(teamOf(await stateNow(), b.id).entered, null)

  const started = await host("/api/host/race", {})
  assert.equal(started.status, 200)
  assert.deepEqual(started.json.teams.map((t) => t.entered?.by), ["team", "host", "host"], "at the start, any team that has not entered is entered with the car it has")
  assert.deepEqual(teamsOnly(started.json.race.grid).map((g) => g.id), [a.id, c.id, b.id], "the grid is the ladder (level teams in name order)")
  assert.deepEqual(started.json.race.grid.map((g) => Boolean(g.npc)), [false, false, false, ...Array(9).fill(true)], "and nine computer cars fill it to twelve, behind the three teams")
  assert.equal((await enter(b.id)).status, 409)
  assert.match((await tap(c.id, "oem", { vendor: "tier1" })).json.error, /The race has started/)
  assert.equal((await upgradeAs("compute", a.id, UPGRADES.compute[1].id)).status, 409)

  /* Clear the race: the grid is released and play reopens. */
  const cleared = await host("/api/host/unrace", {})
  assert.equal(cleared.json.race, null)
  assert.deepEqual(cleared.json.teams.map((t) => t.entered), [null, null, null], "clearing the race releases the grid")
  assert.deepEqual(cleared.json.seats, {})
  assert.equal(cleared.json.clock.status, "open")
  assert.equal((await tap(a.id, "dc", { cooling: "liquid" })).status, 200, "and the tables are open again")
  assert.ok(teamOf(await stateNow(), a.id).finished.compute && teamOf(await stateNow(), a.id).upgrades.compute, "finished tables and upgrades survive clearing the race")
})

test("the driving seat: the first device to claim it holds it with a token only it knows; others watch; the holder or the host can free it before the start", async () => {
  const [a, b] = await newGame("Seated", "Other")
  const seat = (id, body, ip) => call(`/api/teams/${id}/seat`, body, null, null, ip)
  const first = await seat(a.id, { action: "claim" })
  assert.equal(first.status, 200, "no PIN")
  assert.match(first.json.token, /^[0-9a-f]{32}$/, "a random token")
  const s = await stateNow()
  assert.deepEqual(Object.keys(s.seats), [a.id])
  assert.match(s.seats[a.id].hash, /^[0-9a-f]{64}$/)
  assert.ok(!JSON.stringify(s).includes(first.json.token), "the token is never in the shared state: only its hash is")
  const second = await seat(a.id, { action: "claim" })
  assert.equal(second.status, 409, "one driver per team")
  assert.match(second.json.error, /Another device is already driving/)
  assert.equal((await seat(a.id, { action: "claim", token: "f".repeat(32) })).status, 409, "a guessed token is not the seat")
  assert.deepEqual((await seat(a.id, { action: "claim", token: first.json.token })).json, { ok: true, seat: true, token: first.json.token }, "the holder claiming again keeps its seat")
  assert.equal((await seat(a.id, { action: "release" })).status, 403, "only the holder can release it")
  assert.equal((await seat(a.id, { action: "release", token: "wrong" })).status, 403)
  assert.equal((await seat("t99", { action: "claim" })).status, 404)
  assert.deepEqual((await seat(a.id, { action: "release", token: first.json.token })).json, { ok: true, seat: false })
  assert.deepEqual((await stateNow()).seats, {})
  assert.equal((await seat(a.id, { action: "explode" })).status, 400)
  const again = await seat(a.id, { action: "claim" })
  assert.notEqual(again.json.token, first.json.token, "a released seat can be claimed again, with a new token")

  /* The host frees a seat (a phone that died); the old token is then worth nothing. */
  assert.equal((await call("/api/host/seat", { team: a.id })).status, 403, "freeing a seat needs the host PIN")
  assert.equal((await host("/api/host/seat", { team: "t99" })).status, 404)
  assert.deepEqual((await host("/api/host/seat", { team: a.id })).json.seats, {})
  const other = await seat(a.id, { action: "claim" })
  assert.equal(other.status, 200)
  assert.equal((await seat(a.id, { action: "release", token: again.json.token })).status, 403)

  /* Seats can still change during the lights; from lights out they are fixed. */
  await host("/api/host/race", {})
  assert.equal((await seat(b.id, { action: "claim" })).status, 200, "a driver can still take a seat while the lights come on")
  app.getState().race.startsAt = Date.now() - 1000
  assert.match((await seat(b.id, { action: "release" })).json.error, /The race has started: the seats are fixed/)
  assert.equal((await seat(a.id, { action: "claim" })).status, 409)
  assert.equal((await host("/api/host/seat", { team: a.id })).status, 409)

  /* Team-side race actions are rate limited per address: enough for a room, not for a flood. */
  await host("/api/host/unrace", {})
  const ip = "198.51.100.44"
  let limited = 0
  for (let i = 0; i < 70; i++) {
    const claim = await seat(a.id, { action: "claim" }, ip)
    if (claim.status === 429) limited += 1
    else await seat(a.id, { action: "release", token: claim.json.token }, ip)
  }
  assert.ok(limited >= 5 && limited <= 15, `the limit bites after about sixty seat changes from one address (${limited} refused)`)
  assert.equal((await seat(b.id, { action: "claim" }, "198.51.100.45")).status, 200, "another address is unaffected")
})

/** Move the race's lights-out `seconds` into the past: the clock is all the race needs to move on. */
const fastForward = (game, seconds) => { game.getState().race.startsAt -= Math.round(seconds * 1000) }

test("the race: started by the host, five lights, every car live from the clock, a driver's reports checked, and a classification that is saved once", async () => {
  const [a, b, c] = await newGame("Driven", "Auto", "Breach")
  await lockAll(a.id, "compute")
  await lockAll(a.id, "dc")
  await lockAll(b.id, "network")
  await lockAll(c.id, "oem", OVER_CAP)
  const seatA = (await call(`/api/teams/${a.id}/seat`, { action: "claim" })).json.token
  assert.equal((await call("/api/race/live")).json.on, false, "no race yet")
  assert.equal((await host("/api/host/readout", {})).status, 409, "no readouts before the race")
  assert.equal((await call("/api/race/report", { team: a.id, token: seatA, d: 0, v: 0 })).status, 409, "nothing to report before the start")

  const before = Date.now()
  const started = await host("/api/host/race", {})
  assert.equal(started.status, 200)
  const race = started.json.race
  assert.deepEqual(Object.keys(race).sort(), ["format", "grid", "result", "startedBy", "startsAt"])
  assert.deepEqual([race.format, race.startedBy, race.result], [RACE_FORMAT, "host", null])
  assert.ok(race.startsAt >= before + START_LEAD_MS && race.startsAt <= Date.now() + START_LEAD_MS, "lights out is eight seconds after the host's start")
  assert.deepEqual(teamsOnly(race.grid).map((g) => [g.id, g.slot]), [[a.id, 1], [b.id, 2], [c.id, 3]], "the grid order is the ladder order: most seconds found starts on pole")
  /* Computer cars fill the grid to twelve: invented, numbered, on autopilot, and chosen by the start time alone. */
  const computers = race.grid.filter((g) => g.npc)
  assert.deepEqual([race.grid.length, computers.length], [12, 9])
  assert.deepEqual(computers.map((g) => [g.id, g.slot]), computers.map((_, i) => [`n${i + 1}`, i + 4]))
  assert.deepEqual(computers.map(({ slot, hold, bias, ...g }) => g), computerCars(9, race.startsAt).map(({ hold, bias, ...g }) => g), "the start time chooses them, and they are saved with the grid")
  assert.ok(computers.every((g) => g.hold > 0 && g.hold < 1.5 && Math.sign(g.bias) === (g.slot % 2 ? 1 : -1)), "each on its own side of the grid, away a moment after the slot ahead")
  assert.ok(computers.every((g) => COMPUTER_CARS.some((c) => c.name === g.name && c.number === g.number && c.color === g.color)))
  assert.ok(race.grid[0].car.aero > 1.03 && race.grid[0].car.power > 1.03 && race.grid[0].car.pitwall === 1, "each car carries the attributes its tables built")
  assert.deepEqual([race.grid[2].car.consistency, race.grid[2].hold], [0.97, 1.5], "a breach costs the attribute and holds the car at the start")
  assert.equal(started.json.clock.status, "ended", "starting the race ends play")
  assert.equal(phaseOf(started.json), "race")
  assert.equal((await call("/api/health")).json.phase, "race")
  assert.equal((await host("/api/host/race", {})).status, 409, "the race starts once")
  assert.equal((await call("/api/race/run", { password: PINS.race })).status, 409)
  assert.equal((await host("/api/host/readout", {})).status, 409, "no readouts while it runs")
  assert.equal((await addTeam("After The Lights")).status, 409)
  assert.equal((await timer({ action: "start" })).status, 409, "no timer once the race has started")
  assert.equal((await host("/api/host/team", { team: b.id, action: "remove" })).status, 409, "the grid names the teams")
  const savedVersion = (await stateNow()).version

  /* The lights are on: every car on its slot. */
  const grid = (await call("/api/race/live")).json
  assert.deepEqual(Object.keys(grid).sort(), ["cars", "done", "now", "on", "startsAt"])
  assert.deepEqual(grid.cars.slice(0, 3).map((x) => [x.id, x.d, x.v, x.f, x.m]), [[a.id, -8, 0, null, "d"], [b.id, -16, 0, null, "a"], [c.id, -24, 0, null, "a"]], "a seated driver's car is the driver's from the grid")
  assert.deepEqual(grid.cars.slice(3).map((x) => [x.id, x.d, x.v, x.f, x.m]), computers.map((g) => [g.id, -8 * g.slot, 0, null, "a"]), "the computer cars are on their slots, on autopilot")
  /* Nobody drives a computer car: it has no seat to take and no reports to make. */
  assert.equal((await call("/api/teams/n1/seat", { action: "claim" })).status, 404)
  assert.equal((await call("/api/race/report", { team: "n1", token: seatA, d: -32, v: 0 })).status, 404)
  assert.equal((await call("/api/race/report", { team: "n1", d: -32, v: 0 })).status, 404)
  assert.equal((await call("/api/race/report", { team: a.id, token: seatA, d: 30, v: 20 })).status, 422, "no jump starts")

  /* Twenty seconds in: the autopilot cars are where the clock puts them; the driver's car is where the driver says, if that is possible. */
  const lines = Object.fromEntries(race.grid.map((g) => [g.id, timelineFor(g)]))
  fastForward(app, 20 + START_LEAD_MS / 1000)
  const moved = Date.now()
  const live = (await call("/api/race/live")).json
  const t = (live.now - live.startsAt) / 1000
  assert.ok(t > 19.9 && t < 20.1 + (Date.now() - moved) / 1000, `twenty seconds in, and however long the answer took (${t} s)`)
  assert.ok(Math.abs(live.cars[1].d - distanceAt(lines[b.id], t)) < 3 && live.cars[1].m === "a" && live.cars[1].v > 5, "an undriven car runs on autopilot at the pace its attributes set")
  assert.ok(live.cars[2].d < live.cars[1].d, "the held, weaker car is behind")
  assert.ok(Math.abs(live.cars[0].d - distanceAt(lines[a.id], t)) < 3, "a seated car whose driver has said nothing yet is on autopilot too")
  assert.equal(live.cars.length, 12)
  for (const x of live.cars.slice(3)) assert.ok(Math.abs(x.d - distanceAt(lines[x.id], t)) < 3 && x.m === "a" && x.l === undefined, `${x.id} is where its own run puts it`)
  const report = (body, token = seatA) => call("/api/race/report", { team: a.id, token, ...body })
  assert.equal((await report({ d: 700, v: 60 }, "nope")).status, 403, "a report needs the seat's token")
  assert.equal((await call("/api/race/report", { team: b.id, token: seatA, d: 700, v: 60 })).status, 403, "and it is that car's seat only")
  assert.equal((await call("/api/race/report", { team: "t99", token: seatA, d: 1, v: 1 })).status, 404)
  const tooFar = await report({ d: 3000, v: 60 })
  assert.equal(tooFar.status, 422)
  assert.match(tooFar.json.error, /No driver could have got that far/)
  assert.equal((await report({ d: "far", v: 60 })).status, 422)
  assert.equal((await report({ d: 700, v: 999 })).status, 422)
  const good = distanceAt(lines[a.id], t) + 30
  /* Two reports, one straight after the other. (On a busy machine "straight after" can be longer than the sixteenth of a second this is about: the pair is then sent again.) */
  let accepted, hasty, apart
  for (let tries = 0; tries < 100 && !(apart < 50); tries++) {
    if (tries) await new Promise((resolve) => setTimeout(resolve, 80))
    const sent = Date.now()
    accepted = await report({ d: good, v: 61.5 })
    hasty = await report({ d: good + 400, v: 61.5 })
    apart = Date.now() - sent
  }
  assert.ok(apart < 50, `two reports reached the server within a sixteenth of a second of each other (${apart} ms)`)
  assert.equal(accepted.status, 200)
  assert.deepEqual(accepted.json.cars[0].id === a.id && [accepted.json.cars[0].d, accepted.json.cars[0].v, accepted.json.cars[0].m], [Math.round(good * 10) / 10, 61.5, "d"], "the answer to a report is the live race, with the report in it")
  assert.deepEqual(Object.keys(accepted.json.cars[0]).sort(), ["at", "d", "f", "id", "m", "v"], "a report from a page that sends only distance and speed still works, and shows as before")
  assert.equal(hasty.status, 200, "reports closer together than a sixteenth of a second are not looked at")
  assert.equal((await call("/api/race/live")).json.cars[0].d, Math.round(good * 10) / 10)
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.match((await report({ d: good - 50, v: 61.5 })).json.error, /cannot go backwards/)
  /* Where the car is across the road, and a crash: optional, bounded, and shown to every screen. Hostile ones are refused and change nothing. */
  for (const bad of [{ l: 40 }, { l: -1e6 }, { l: "left" }, { l: {} }, { x: 7 }, { x: "crash" }, { l: 2, x: -1 }]) {
    const refused = await report({ d: good + 1, v: 60, ...bad })
    assert.equal(refused.status, 422, JSON.stringify(bad))
    assert.match(refused.json.error, /not on the circuit|A crash is 0 or 1/)
  }
  assert.equal((await call("/api/race/live")).json.cars[0].d, Math.round(good * 10) / 10, "a refused report moves nothing")
  const across = await report({ d: good + 2, v: 12, l: 8.94, x: 1 })
  assert.equal(across.status, 200)
  assert.deepEqual([across.json.cars[0].l, across.json.cars[0].x, across.json.cars[0].m], [8.9, 1, "d"], "the car is at the barrier, crashed, and still its driver's")
  assert.deepEqual([across.json.cars[1].l, across.json.cars[1].x], [undefined, undefined], "a car on autopilot has neither")
  await new Promise((resolve) => setTimeout(resolve, 80))
  const recovered = await report({ d: good + 2, v: 0, l: 3.9, x: false })
  assert.deepEqual([recovered.status, recovered.json.cars[0].l, recovered.json.cars[0].x], [200, 3.9, undefined], "three seconds later it is back on the tarmac")
  assert.ok(JSON.stringify(recovered.json).length < 800, "the live race stays small, with twelve cars in it")
  assert.equal((await stateNow()).version, savedVersion, "nothing about the live race touches the saved game or its version")
  assert.equal((await stateNow()).race.result, null)

  /* The driver goes quiet: after three seconds the autopilot carries the car on from where it was. */
  fastForward(app, 5)
  const t2 = (Date.now() - app.getState().race.startsAt) / 1000
  const here = distanceAt(lines[a.id], t2) + 20
  await new Promise((resolve) => setTimeout(resolve, 80))
  const resumed = await report({ d: here, v: 60 })
  assert.equal(resumed.status, 200, resumed.json.error)
  assert.equal((await call("/api/race/live")).json.cars[0].m, "d")
  fastForward(app, 4)
  const quiet = (await call("/api/race/live")).json.cars[0]
  assert.equal(quiet.m, "a", "no report for three seconds: the autopilot has the car")
  assert.ok(quiet.d > here + 100 && quiet.d > distanceAt(lines[a.id], t2 + 4) + 10, "and it carries on from where the driver was, still ahead of its own run")

  /* The whole race from the clock: far enough on, every car has finished and the race classifies itself, once. */
  fastForward(app, 200)
  const done = await stateNow()
  assert.equal(done.version, savedVersion + 1, "the classification is the one thing saved")
  assert.equal(phaseOf(done), "finish")
  const everyone = done.race.result.classification
  assert.equal(everyone.length, 12, "every car is classified")
  assert.deepEqual(everyone.map((r) => r.position), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  assert.deepEqual(everyone.filter((r) => r.npc).map((r) => r.id).sort(), computers.map((g) => g.id).sort(), "computer cars are marked")
  assert.ok(everyone.filter((r) => r.npc).every((r) => r.racePoints === 0 && r.driver === false && r.time === Math.round(lines[r.id].finishT * 1000) / 1000), "a computer car finishes exactly when its run says, and scores nothing")
  const rows = teamsOnly(everyone)
  assert.equal(rows.length, 3)
  assert.deepEqual(rows.map((r) => r.teamPosition), [1, 2, 3], "the teams are ranked among themselves")
  assert.equal(rows[0].id, a.id, "the best team car is the first team home on autopilot")
  assert.ok(rows.every((r) => r.time > 90 && r.time < 130 && r.laps === 3 && r.driver === false), "nobody was driving at the end: the autopilot finished every car")
  assert.ok(rows[2].id === c.id && rows[2].time > rows[1].time, "the breach car is last")
  assert.deepEqual(rows.map((r) => r.racePoints), [25, 18, 15], "the race points are the teams', by their order among themselves")
  for (const r of rows) assert.deepEqual([r.beat, r.npcs], [everyone.filter((x) => x.npc && x.position > r.position).length, 9], "each team is told how many computer cars it beat")
  assert.deepEqual(rows.slice(1).map((r) => r.time), rows.slice(1).map((r) => Math.round(lines[r.id].finishT * 1000) / 1000), "a car on autopilot all race finishes exactly when its run says: the same grid always gives the same result")
  assert.ok(rows[0].time < lines[a.id].finishT && rows[0].time > lines[a.id].finishT - 2, "the car a driver left finishes a little sooner: it was handed over ahead of its run")
  assert.ok(done.race.result.finishedAt > done.race.startsAt)
  assert.deepEqual((await call("/api/race/live")).json.done, true)
  assert.equal((await stateNow()).version, done.version, "and it is not classified twice")
  assert.equal((await report({ d: 4800, v: 0, ft: 100 })).status, 409, "no reports after the flag")
  const readout = await host("/api/host/readout", {})
  assert.ok(readout.json.readout.startedAt > 0)
  assert.equal((await call("/api/health")).json.phase, "readout")
  await host("/api/host/unrace", {})
})

test("a driver who finishes: the finishing time stands, the others get a short time to finish, and a lost live snapshot changes nothing for the cars on autopilot", async () => {
  const other = await mkdtemp(join(tmpdir(), "podium-race-"))
  const game = createApp({ dataDir: other, env: ENV })
  const post = async (path, body, pin) => json(await respond(game.handle, new Request(`http://podium.test${path}`, { method: "POST", headers: { "content-type": "application/json", ...(pin ? { "x-pin": pin } : {}) }, body: JSON.stringify(body) })))
  const get = async (target, path) => json(await respond(target.handle, new Request(`http://podium.test${path}`)))
  try {
    for (const name of ["Hero", "Robot", "Slow"]) await post("/api/teams", { name })
    for (const [key, value] of Object.entries(pick("dc"))) await post("/api/teams/t2/choices", { station: "dc", choices: { [key]: value } })
    const token = (await post("/api/teams/t1/seat", { action: "claim" })).json.token
    await post("/api/teams/t3/seat", { action: "claim" })
    const started = (await post("/api/host/race", {}, PINS.host)).json
    assert.deepEqual(started.race.grid.map((g) => g.id), ["t2", "t1", "t3", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9"])
    const lines = Object.fromEntries(started.race.grid.map((g) => [g.id, timelineFor(g)]))
    /* The eight seconds before lights out are more than enough for every car's run to be worked out, two a request. */
    for (let i = 0; i < 6; i++) await get(game, "/api/race/live")

    /* A hundred and two seconds in, the driver of the standard car crosses the line: ahead of every autopilot, the better car's included. */
    fastForward(game, 102 + START_LEAD_MS / 1000)
    game.save()
    assert.ok(lines.t2.finishT > 103 && lines.t1.finishT > lines.t2.finishT, "on autopilot the better car would have won")
    const tooEarly = await post("/api/race/report", { team: "t1", token, d: 4800, v: 50, ft: 60 })
    assert.equal(tooEarly.status, 422, "nobody could have finished in a minute")
    const finish = await post("/api/race/report", { team: "t1", token, d: 4800, v: 50, ft: 101.75 })
    assert.equal(finish.status, 200)
    assert.deepEqual(finish.json.cars.find((x) => x.id === "t1"), { id: "t1", d: 4800, v: 0, f: 101.75, m: "d" })
    const before = Object.fromEntries(finish.json.cars.filter((x) => x.id.startsWith("n")).map((x) => [x.id, x.d]))
    assert.equal(finish.json.done, false, "the first car is home: the others get a short time to finish their lap")
    assert.equal((await get(game, "/api/state")).json.race.result, null)

    /* The live snapshot is lost (a restart, or a cloud host putting the game to sleep): the race carries on from the saved grid and the clock. */
    const woken = createApp({ dataDir: other, env: ENV })
    assert.deepEqual(woken.getState().race.grid, started.race.grid, "the computer cars are part of the saved grid")
    const live = (await get(woken, "/api/race/live")).json
    assert.equal(live.done, false)
    assert.ok(live.cars.every((x) => x.m === "a"), "with the reports gone, every car is where its autopilot run puts it")
    const robot = live.cars.find((x) => x.id === "t2")
    assert.ok(Math.abs(robot.d - distanceAt(lines.t2, (live.now - live.startsAt) / 1000)) < 3, "which is exactly where it was before")
    assert.equal(live.cars.find((x) => x.id === "t3").d, -24, "each request does a bounded amount of work: two cars' runs at a time, the rest wait on their slot")
    assert.ok((await get(woken, "/api/race/live")).json.cars.find((x) => x.id === "t3").d > 3000, "the next request has the third")
    /* The computer cars' runs are worked out again as they are needed, two a request, and put them exactly where they were. */
    for (let i = 0; i < 4; i++) await get(woken, "/api/race/live")
    const again = (await get(woken, "/api/race/live")).json
    for (const x of again.cars.filter((c) => c.id.startsWith("n"))) {
      assert.ok(Math.abs(x.d - distanceAt(lines[x.id], (again.now - again.startsAt) / 1000)) < 3, `${x.id} is where its run puts it after the restart`)
      assert.ok(x.d >= before[x.id] - 3 && x.d < before[x.id] + 400, `${x.id} carried on from where it was`)
    }
    fastForward(woken, 200)
    const result = (await get(woken, "/api/state")).json.race.result
    const byRun = Object.keys(lines).sort((x, y) => lines[x].finishT - lines[y].finishT)
    assert.deepEqual(result.classification.map((r) => [r.id, r.time]), byRun.map((id) => [id, Math.round(lines[id].finishT * 1000) / 1000]), "and it still classifies: every car, computer cars included, at its autopilot time")
    assert.deepEqual(teamsOnly(result.classification).map((r) => r.id), ["t2", "t1", "t3"])

    /* The same race without the interruption: the driver's finish stands, and the race is over when the grace runs out. */
    fastForward(game, FINISH_GRACE_S + 1)
    const kept = (await get(game, "/api/state")).json.race.result
    const teams = teamsOnly(kept.classification)
    const ahead = Object.keys(lines).filter((id) => id.startsWith("n") && lines[id].finishT < 101.75).length
    assert.deepEqual(teams[0], { id: "t1", position: 1 + ahead, grid: 2, time: 101.75, gap: teams[0].gap, laps: 3, dist: 4800, driver: true, teamPosition: 1, racePoints: 25, beat: 9 - ahead, npcs: 9 })
    assert.deepEqual(teams.map((r) => r.id), ["t1", "t2", "t3"], "the driver beat the better car's autopilot")
    assert.equal(teams[1].time, Math.round(lines.t2.finishT * 1000) / 1000)
    assert.equal(teams[2].driver, false, "a seated driver who never reported was driven by the autopilot")
    assert.equal(kept.classification.length, 12)
    assert.ok(kept.finishedAt - (await get(game, "/api/state")).json.race.startsAt <= (101.75 + FINISH_GRACE_S) * 1000 + 5, "classified when the grace ran out, or when the last car finished")
  } finally {
    await rm(other, { recursive: true, force: true })
  }
})

test("the projector starts the race with the race password, during a running timer, and an empty game has nothing to race", async () => {
  await newGame()
  const empty = await call("/api/race/run", { password: PINS.race })
  assert.equal(empty.status, 400)
  assert.match(empty.json.error, /No teams yet/)
  assert.equal((await host("/api/host/race", {})).status, 400)
  assert.equal((await addTeam("Solo")).status, 201)
  await timer({ action: "start", minutes: 15 })
  assert.equal((await call("/api/race/run", { password: "wrong" }, null, null, "192.0.2.201")).status, 403)
  const race = await call("/api/race/run", { password: PINS.race })
  assert.equal(race.status, 200)
  assert.equal(race.json.race.startedBy, "race screen")
  assert.equal(race.json.clock.status, "ended")
  assert.deepEqual(teamsOnly(race.json.race.grid).map((g) => [g.id, g.slot, g.hold]), [["t1", 1, 0]], "a team with nothing finished races the standard car")
  assert.deepEqual([race.json.race.grid.length, race.json.race.grid.filter((g) => g.npc).length], [12, 11], "one team races eleven computer cars")
  assert.deepEqual(race.json.race.grid[0].car, { aero: 1, power: 1, consistency: 1, pitwall: 1 })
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
  assert.equal((await call(`/api/teams/${a.id}/enter`, {})).status, 200, "and the team can still enter the race")
  const race = await host("/api/host/race", {})
  const g = race.json.race.grid[0]
  assert.equal(g.seconds, teamSeconds(teamOf(race.json, a.id)), "the grid carries the seconds the ladder showed, upgrade included")
  assert.deepEqual([g.done, g.car.consistency, g.car.aero, g.car.pitwall], [1, 1, 1, 1], "tables not finished stay on the standard setup")
  assert.ok(g.car.power > 1.05, "the finished table and its upgrade are in the car")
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
  const { sync, ...game } = app.getState()
  assert.deepEqual({ ...next.json, now: 0 }, { ...game, now: 0 }, "the poll carries the whole game and nothing else: not the bookkeeping for linked games, and no link on a game that is not linked")
  assert.ok(sync && !("sync" in next.json) && !("link" in next.json))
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
    assert.deepEqual(Object.keys(s).sort(), ["clock", "id", "race", "readout", "recent", "seats", "settings", "sync", "teamSeq", "teams", "version"], "queues, pitches, availability and table check-ins are dropped")
    assert.deepEqual(s.sync, { host: "", via: "", game: null, full: true, queue: [], moved: {}, notes: [], refs: {}, gone: [] }, "an old save has never been linked")
    assert.deepEqual([s.id, s.version, s.teamSeq], [saved.id, saved.version, 2])
    assert.deepEqual(s.settings, { budget: "standard", stations: ["network", "oem", "dc", "compute"] })
    assert.deepEqual(s.teams.map((t) => [t.id, t.name, t.color]), saved.teams.map((t) => [t.id, t.name, t.color]), "the teams are kept")
    for (const t of s.teams) assert.deepEqual(Object.keys(t).sort(), ["choices", "color", "entered", "finished", "id", "name", "touched", "upgrades"], "reviews, attempts, ghosts, plans and read briefs are dropped")
    assert.deepEqual(s.teams.map((t) => t.entered), [null, null], "nobody is on the grid: the old race is gone")
    const [one, two] = s.teams
    assert.deepEqual(one.choices, saved.teams[0].choices, "every choice is kept")
    assert.deepEqual(one.finished.network, { at: saved.teams[0].submitted.network, fit: 95, seconds: 0.32, status: "zone", inZone: true }, "the approved table is finished")
    assert.equal(one.finished.oem.status, "over", "a table with three locks is finished whatever its old review status: this one was locked and queued, never approved")
    assert.equal(one.finished.oem.at, saved.teams[0].submitted.oem)
    assert.deepEqual(one.touched, saved.teams[0].touched)
    assert.deepEqual(two.choices, { location: "colo", cooling: "liquid", size: "medium" }, "a rejected table keeps only what was locked again, as the old game left it")
    assert.deepEqual(two.finished, {}, "part-way tables are not finished")
    assert.equal(s.race, null, "the old 56-lap race result cannot be shown by this version: it is cleared")
    assert.deepEqual(s.seats, {})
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
    assert.equal((await post("/api/teams/t1/enter", {})).status, 200)
    assert.equal((await post("/api/teams/t1/seat", { action: "claim" })).status, 200)
    assert.equal((await post("/api/host/race", {}, PINS.host)).status, 200)

    /* What it saved is in today's format and reloads as it is. */
    const again = createApp({ dataDir: other, env: ENV })
    assert.deepEqual(again.getState(), JSON.parse(JSON.stringify(loaded.getState())))
    assert.equal(again.getState().race.format, RACE_FORMAT)
    assert.deepEqual(teamsOnly(again.getState().race.grid).map((g) => g.id), ["t1", "t2", "t3"], "the grid and the start are saved, so a race in progress survives a restart")
    assert.equal(again.getState().race.grid.filter((g) => g.npc).length, 9, "with its computer cars")
    assert.ok(again.getState().seats.t1.hash, "and so is who holds each seat")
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
  assert.deepEqual(Object.keys(s).sort(), ["clock", "id", "race", "readout", "recent", "seats", "settings", "sync", "teamSeq", "teams", "version"])
  assert.deepEqual(s.settings, { budget: "standard", stations: ["compute", "network", "oem"] }, "retired tables and the old session plan's minutes are gone")
  assert.equal(s.clock.status, "running", "a running timer carries on")
  assert.equal(s.clock.endsAt, endsAt)
  assert.equal(s.teamSeq, 2)
  const [t1, t2] = s.teams
  assert.equal(s.teams.length, 2, "entries that are not teams are dropped")
  assert.deepEqual(t1, { id: "t1", name: "Old", color: TEAM_COLORS[0], choices: { link: "redundant" }, touched: {}, finished: {}, upgrades: {}, entered: null }, "invalid choices, tiers and ranks go; an upgrade on a table that is not finished goes too")
  assert.deepEqual(t2.choices, { ...pick("oem"), ...pick("network") }, "the old plan's choices count as locks")
  assert.equal(t2.finished.network.at, 1000)
  assert.equal(t2.finished.network.inZone, true)
  assert.ok(t2.finished.oem, "three choices are a finished table, sent back or not")
  assert.deepEqual(Object.keys(t2).sort(), ["choices", "color", "entered", "finished", "id", "name", "touched", "upgrades"])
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

  /* A race in today's format: a race still running keeps its grid and start; a finished one keeps its classification and the readout. */
  const teamGrid = [{ id: "t1", name: "Scuderia Silicon", color: "#e10600", slot: 1, seconds: 0.3, points: 25, done: 1, car: { aero: 1, power: 1, consistency: 1, pitwall: 1.04 }, hold: 0 }, { id: "t2", name: "Photon Racing", color: "#00a3ff", slot: 2, seconds: 0, points: 0, done: 0, car: { aero: 1, power: 1, consistency: 1, pitwall: 1 }, hold: 0 }]
  const grid = [...teamGrid, ...computerCars(2, 5000).map((g, i) => ({ ...g, slot: 3 + i }))]
  const teamResult = { finishedAt: 120_000, classification: [{ id: "t1", position: 1, grid: 1, time: 101.2, gap: 0, laps: 3, dist: 4800, driver: true, racePoints: 25 }, { id: "t2", position: 2, grid: 2, time: 109.4, gap: 8.2, laps: 3, dist: 4800, driver: false, racePoints: 18 }] }
  const result = { finishedAt: 120_000, classification: [
    { id: "t1", position: 1, grid: 1, time: 101.2, gap: 0, laps: 3, dist: 4800, driver: true, teamPosition: 1, racePoints: 25, beat: 2, npcs: 2 },
    { id: "n1", position: 2, grid: 3, time: 103.9, gap: 2.7, laps: 3, dist: 4800, driver: false, npc: true, racePoints: 0 },
    { id: "t2", position: 3, grid: 2, time: 109.4, gap: 8.2, laps: 3, dist: 4800, driver: false, teamPosition: 2, racePoints: 18, beat: 1, npcs: 2 },
    { id: "n2", position: 4, grid: 4, time: 110.1, gap: 8.9, laps: 3, dist: 4800, driver: false, npc: true, racePoints: 0 }] }
  const ended = { ...lobbyClock, status: "ended", remainingMs: 0, endedAt: 4000, endedBy: "host" }
  const seats = { t1: { hash: "a".repeat(64), at: 4500, token: "never saved" }, t9: { hash: "b".repeat(64), at: 1 }, t2: { hash: "short", at: 1 } }
  const entered = (saved) => { const loaded = load(saved); return loaded }
  const running = entered({ clock: ended, race: { format: RACE_FORMAT, startedBy: "host", startsAt: 5000, grid, result: null }, readout: { startedAt: 6000 }, seats })
  assert.deepEqual(running.race, { format: RACE_FORMAT, startedBy: "host", startsAt: 5000, grid, result: null }, "a race in progress is kept: its grid and its start are all it needs")
  assert.equal(running.readout, null, "there are no readouts before the classification")
  assert.equal(phaseOf(running), "race")
  assert.deepEqual(running.seats, { t1: { hash: "a".repeat(64), at: 4500 } }, "seats are kept for teams in the game, as a hash and a time only")
  const raced = load({ clock: ended, race: { format: RACE_FORMAT, startedBy: "race screen", startsAt: 5000, grid, result }, readout: { startedAt: 6000, endsAt: 6000 + 9 * 60_000 } })
  assert.deepEqual(raced.race, { format: RACE_FORMAT, startedBy: "race screen", startsAt: 5000, grid, result }, "the finished race is kept as it was")
  assert.deepEqual(raced.readout, { startedAt: 6000 }, "the readout carries on")
  assert.equal(phaseOf(raced), "readout")
  assert.equal(raced.clock.endedAt, 4000)

  /* A race saved before there were computer cars (format 3) is brought up to today's: a running one carries on with the grid it started with, a finished one keeps its result, every row a team's. */
  assert.equal(RACE_FORMAT, 4)
  const before = load({ clock: ended, race: { format: 3, startedBy: "host", startsAt: 5000, grid: teamGrid, result: null }, seats })
  assert.deepEqual(before.race, { format: RACE_FORMAT, startedBy: "host", startsAt: 5000, grid: teamGrid, result: null }, "a race under way when the laptop was updated carries on, teams only")
  assert.equal(phaseOf(before), "race")
  const old3 = load({ clock: ended, race: { format: 3, startedBy: "host", startsAt: 5000, grid: teamGrid, result: teamResult }, readout: { startedAt: 6000 } })
  assert.equal(old3.race.format, RACE_FORMAT)
  assert.deepEqual(old3.race.grid, teamGrid)
  assert.deepEqual(old3.race.result.classification, teamResult.classification.map((row) => ({ ...row, teamPosition: row.position, beat: 0, npcs: 0 })), "an older result is the teams' own order, with no computer cars to beat")
  assert.equal(old3.race.result.finishedAt, 120_000)
  assert.equal(phaseOf(old3), "readout")

  /* A race from an older version still, or one that is not a race, cannot be shown: it is cleared as "Clear the race" would, so play reopens untimed. */
  const oldResult = { results: [{ id: "t1", position: 1 }], standings: [{ id: "t1" }], events: [] }
  const [computer] = computerCars(1, 5000).map((g) => ({ ...g, slot: 3 }))
  const withCar = (car) => ({ format: RACE_FORMAT, startsAt: 5000, grid: [...teamGrid, car] })
  const hostile = [
    withCar({ ...computer, id: "t9" }), withCar({ ...computer, id: "n1<script>" }), withCar({ ...computer, id: "n100" }), withCar({ ...computer, color: "red;background:url(x)" }), withCar({ ...computer, name: "x".repeat(41) }),
    withCar({ ...computer, name: 7 }), withCar({ ...computer, number: "7" }), withCar({ ...computer, share: "wide" }), withCar({ ...computer, bias: null }), withCar({ ...computer, car: "fast" }), withCar({ ...computer, slot: "3" }), withCar({ ...computer, npc: "yes", id: "zz" }),
    { format: 3, startsAt: 5000, grid: [...teamGrid, computer] },
    { format: RACE_FORMAT, startsAt: 5000, grid: [...teamGrid, computer, { ...computer }] },
    { format: RACE_FORMAT, startsAt: 5000, grid: [computer] },
    { format: RACE_FORMAT, startsAt: 5000, grid: [...teamGrid, ...Array.from({ length: 30 }, (_, i) => ({ ...computer, id: `n${i + 1}`, slot: 3 + i }))] },
  ]
  for (const old of [{ seed: "56 laps", ranAt: 5000, result: oldResult }, { format: 2, seed: "seconds found", ranAt: 5000, result: oldResult }, { format: 5, startsAt: 5000, grid: teamGrid }, { format: RACE_FORMAT, startsAt: 5000, grid: [] }, { format: RACE_FORMAT, startsAt: 5000, grid: [{ id: "gone", slot: 1, car: {}, hold: 0 }] }, ...hostile]) {
    const stale = load({ clock: ended, race: old, readout: { startedAt: 6000 } })
    assert.equal(stale.race, null, `a saved race like ${JSON.stringify(old).slice(0, 40)}… is cleared`)
    assert.equal(stale.readout, null)
    assert.equal(phaseOf(stale), "open")
  }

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
