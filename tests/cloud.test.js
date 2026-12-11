/**
 * The Cloudflare host (HOSTING.md), tested in plain Node with no Workers runtime: the adapter that
 * turns a Fetch Request into the req/res `handle` uses, the store seam (the file on the laptop, a
 * Durable Object's storage in the cloud), the game surviving an eviction, PINs and the rate limit
 * through the adapter, and the Worker's configuration.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { mkdtemp, rm, readdir, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { createApp, fileStore, blankState, DEFAULT_PINS } from "../server.mjs"
import { nodeRequest, respond } from "../cloud/adapter.mjs"
import { durableStore, STATE_KEY } from "../cloud/store.mjs"
import { createCloudGame, gameEnv } from "../cloud/game.mjs"
import { timelineFor, teamsOnly, computerCars } from "../public/js/raceday.js"
import { carSetup, createCar, step, perfect, RACE_M } from "../public/js/physics.js"
import { pick } from "./routes.js"

const root = new URL("../", import.meta.url)
const read = (path) => readFileSync(new URL(path, root), "utf8")
const PINS = { HOST_PIN: "host-cloud", LEADER_PIN: "sa-cloud", RACE_PIN: "race-cloud" }
const ORIGIN = "https://podium.example.workers.dev"

/** An in-memory stand-in for a Durable Object's synchronous key-value storage, counting its writes. */
function fakeKv() {
  const map = new Map()
  const kv = { writes: 0, map, get: (key) => map.get(key), put: (key, value) => { kv.writes += 1; map.set(key, structuredClone(value)) }, delete: (key) => map.delete(key) }
  return kv
}

/** A Fetch request as a browser behind Cloudflare sends it. */
function request(path, { body, pin, station, ip = "198.51.100.1", headers = {}, method } = {}) {
  return new Request(ORIGIN + path, {
    method: method || (body === undefined ? "GET" : "POST"),
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), "cf-connecting-ip": ip, ...(pin ? { "x-pin": pin } : {}), ...(station ? { "x-station": station } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  })
}
const json = async (response) => ({ status: response.status, headers: response.headers, json: await response.json() })
/** Lock one table's three dials (the reference build) through `game`, one request each. */
async function finishTable(game, teamId, station) {
  let last
  for (const [key, value] of Object.entries(pick(station))) last = await json(await game.fetch(request(`/api/teams/${teamId}/choices`, { body: { station, choices: { [key]: value } } })))
  return last
}

test("the adapter gives handle the request it expects: method, path and query, lower-case headers, the visitor's address and the body as a stream", async () => {
  const seen = {}
  const handle = async (req, res) => {
    Object.assign(seen, { method: req.method, url: req.url, headers: req.headers, address: req.socket.remoteAddress })
    const chunks = []
    await new Promise((resolve, reject) => {
      req.on("data", (chunk) => chunks.push(chunk))
      req.on("end", resolve)
      req.on("error", reject)
    })
    seen.body = Buffer.concat(chunks).toString("utf8")
    res.setHeader("retry-after", 300)
    res.writeHead(207, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" })
    res.end(JSON.stringify({ ok: true }))
  }
  const response = await respond(handle, new Request(`${ORIGIN}/api/teams/t1/choices?since=4&game=a%20b`, { method: "POST", headers: { "Content-Type": "application/json", "X-Pin": "p", "X-Station": "dc" }, body: '{"hello":"wörld"}' }), { remoteAddress: "203.0.113.5" })
  assert.deepEqual([seen.method, seen.url, seen.address, seen.body], ["POST", "/api/teams/t1/choices?since=4&game=a%20b", "203.0.113.5", '{"hello":"wörld"}'])
  assert.equal(seen.headers["x-pin"], "p", "header names are lower-case, as Node's are")
  assert.equal(seen.headers["x-station"], "dc")
  assert.equal(seen.headers["content-type"], "application/json")
  assert.equal(response.status, 207)
  assert.equal(response.headers.get("retry-after"), "300", "setHeader and writeHead both reach the response")
  assert.equal(response.headers.get("cache-control"), "no-store")
  assert.deepEqual(await response.json(), { ok: true })

  const bare = nodeRequest(new Request(`${ORIGIN}/api/health`))
  assert.deepEqual([bare.method, bare.url, bare.socket.remoteAddress], ["GET", "/api/health", "unknown"])
  assert.deepEqual(Object.keys(bare).sort(), ["destroy", "headers", "method", "on", "socket", "url"], "the request has what handle touches and nothing else")

  /* A handler that throws, or returns without answering, is a plain 500: never a hung request. */
  for (const broken of [async () => { throw new Error("boom") }, async () => {}, () => { throw new Error("sync") }]) {
    const failed = await respond(broken, new Request(`${ORIGIN}/api/health`))
    assert.equal(failed.status, 500)
    assert.deepEqual(await failed.json(), { error: "Server error" })
  }
})

test("through the adapter the game answers exactly as the Node server does: GET, POST with a JSON body, a 404, a malformed body and an oversized one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "podium-parity-"))
  const node = createApp({ dataDir: dir, env: PINS })
  const server = createServer(node.handle)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const cloud = createCloudGame(fakeKv(), PINS)
  const big = JSON.stringify({ name: "x".repeat(70_000) })
  const cases = [
    ["/api/health"],
    ["/api/state"],
    ["/api/nope"],
    ["/api/teams/t9/choices", { body: { station: "dc", choices: {} } }],
    ["/api/teams", { body: { name: "  Parity  " } }],
    ["/api/teams", { body: { name: "parity" } }],
    ["/api/teams", { body: "" , method: "POST" }],
    ["/api/teams", { body: "{ not json" }],
    ["/api/teams/t1/choices", { body: { station: "dc", choices: { location: "colo" } } }],
    ["/api/teams/t1/choices", { body: { station: "dc", choices: { location: "factory" } } }],
    ["/api/login", { body: { pin: "wrong" } }],
    ["/api/login", { body: { pin: PINS.HOST_PIN } }],
    ["/api/login", { body: { pin: PINS.LEADER_PIN, station: "dc" } }],
    ["/api/host/timer", { body: { action: "start", minutes: 5 } }],
    ["/api/host/timer", { body: { action: "start", minutes: 5 }, pin: PINS.HOST_PIN }],
    ["/api/host/reset", { body: {}, pin: PINS.HOST_PIN }],
  ]
  /* What differs between two games by nature: ids, clocks and the process id. */
  const scrub = (value) => JSON.parse(JSON.stringify(value, (key, v) => (["id", "now", "at", "endsAt", "pid"].includes(key) || (key === "touched" && v) ? "*" : v)))
  try {
    for (const [path, options = {}] of cases) {
      const viaAdapter = await cloud.fetch(request(path, options))
      const viaNode = await fetch(base + path, { method: options.method || (options.body === undefined ? "GET" : "POST"), headers: { "content-type": "application/json", ...(options.pin ? { "x-pin": options.pin } : {}) }, body: options.body === undefined ? undefined : typeof options.body === "string" ? options.body : JSON.stringify(options.body) })
      const label = `${options.body === undefined ? "GET" : "POST"} ${path} ${String(typeof options.body === "string" ? options.body.slice(0, 20) : JSON.stringify(options.body) || "")}`
      assert.equal(viaAdapter.status, viaNode.status, `${label}: the same status`)
      assert.deepEqual(scrub(await viaAdapter.json()), scrub(await viaNode.json()), `${label}: the same answer`)
      for (const name of ["content-type", "cache-control", "x-content-type-options", "referrer-policy"]) assert.equal(viaAdapter.headers.get(name), viaNode.headers.get(name), `${label}: the same ${name}`)
    }
    const statuses = async (path, options) => (await cloud.fetch(request(path, options))).status
    assert.equal(await statuses("/api/nope"), 404)
    assert.equal(await statuses("/api/teams", { body: "{ not json" }), 400, "a malformed body")
    /* The Node server answers 413 and drops the connection; through the adapter the visitor always gets the 413 itself. */
    assert.equal(await statuses("/api/teams", { body: big }), 413, "an oversized body")
    assert.equal(cloud.app.getState().teams.some((t) => t.name.length > 100), false)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})

test("an oversized body is cut off, not read to the end", async () => {
  let pulled = 0
  let cancelled = false
  const chunk = new TextEncoder().encode("x".repeat(16 * 1024))
  const endless = new ReadableStream({ pull(controller) { pulled += 1; controller.enqueue(chunk) }, cancel() { cancelled = true } }, { highWaterMark: 0 })
  const cloud = createCloudGame(fakeKv(), PINS)
  const response = await cloud.fetch(new Request(`${ORIGIN}/api/teams`, { method: "POST", headers: { "content-type": "application/json" }, body: endless, duplex: "half" }))
  assert.equal(response.status, 413)
  assert.deepEqual(await response.json(), { error: "Request too large" })
  assert.ok(cancelled, "the adapter stops reading when the server gives up on the body")
  assert.ok(pulled <= 8, `only the first 64 KB or so were read (${pulled} chunks of 16 KB)`)
})

test("the store seam: the laptop still keeps one atomic state.json, and a damaged one is set aside", async () => {
  const dir = await mkdtemp(join(tmpdir(), "podium-store-"))
  try {
    const store = fileStore(dir)
    assert.deepEqual(Object.keys(store).sort(), ["load", "save", "setAside"])
    assert.equal(store.load(), null, "nothing saved yet")
    const app = createApp({ dataDir: dir, env: PINS })
    assert.deepEqual(await readdir(dir), [], "building the game writes nothing")
    const made = await json(await respond(app.handle, request("/api/teams", { body: { name: "Laptop" } })))
    assert.equal(made.status, 201)
    assert.deepEqual(await readdir(dir), ["state.json"], "one file, and no temporary file left behind")
    assert.deepEqual(JSON.parse(await readFile(join(dir, "state.json"), "utf8")), app.getState(), "the file is the whole game")
    assert.deepEqual(store.load(), app.getState())
    assert.deepEqual(createApp({ dataDir: dir, env: PINS }).getState(), app.getState(), "the default store reloads it")

    /* A store of the caller's own replaces the file entirely. */
    const calls = []
    const custom = { load: () => { calls.push("load"); return null }, save: (state) => calls.push(`save v${state.version}`) }
    const other = createApp({ dataDir: join(dir, "unused"), env: PINS, store: custom })
    await respond(other.handle, request("/api/teams", { body: { name: "Custom" } }))
    await respond(other.handle, request("/api/state"))
    assert.deepEqual(calls, ["load", "save v2"], "loaded once, saved once per change, never on a read")
    assert.equal(existsSync(join(dir, "unused")), false, "and the file store is never touched")

    await writeFile(join(dir, "state.json"), "{ not json")
    const fresh = createApp({ dataDir: dir, env: PINS })
    assert.equal(fresh.getState().teams.length, 0, "a damaged save starts a blank game")
    assert.ok((await readdir(dir)).some((name) => name.startsWith("state.json.damaged-")), "and is kept aside")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("in the cloud the game is written inside the request that changed it, and comes back after an eviction", async () => {
  const kv = fakeKv()
  const game = createCloudGame(kv, PINS)
  assert.equal(kv.writes, 0, "waking up writes nothing")
  assert.equal(kv.get(STATE_KEY), undefined)

  const made = await json(await game.fetch(request("/api/teams", { body: { name: "Cloud Nine" } })))
  assert.equal(made.status, 201)
  assert.equal(kv.writes, 1, "the change is in storage by the time the request is answered: no timer, no shutdown hook")
  assert.equal(typeof kv.get(STATE_KEY), "string", "one key holds the game as JSON")
  assert.equal(JSON.parse(kv.get(STATE_KEY)).teams[0].name, "Cloud Nine")

  const finished = await finishTable(game, "t1", "dc")
  assert.equal(finished.json.finished.inZone, true)
  assert.equal(kv.writes, 4, "one write per change")
  await game.fetch(request("/api/host/timer", { body: { action: "start", minutes: 30 }, pin: PINS.HOST_PIN }))
  const before = (await json(await game.fetch(request("/api/state")))).json
  for (let i = 0; i < 5; i++) await game.fetch(request(`/api/state?since=${before.version}&game=${before.id}`))
  await game.fetch(request("/api/health"))
  await game.fetch(request("/api/login", { body: { pin: "wrong" } }))
  assert.equal(kv.writes, 5, "polls, health checks and failed logins write nothing")

  /* Eviction: the object is gone from memory; the next request builds a new one on the same storage. */
  const woken = createCloudGame(kv, PINS)
  const after = (await json(await woken.fetch(request("/api/state")))).json
  assert.deepEqual({ ...after, now: 0 }, { ...before, now: 0 }, "the game is exactly as it was: teams, choices, the finished table, the ticker and the running timer")
  assert.equal(after.clock.status, "running")
  assert.equal((await json(await woken.fetch(request("/api/teams/t1/choices", { body: { station: "dc", choices: { location: "factory" } } })))).status, 409, "a finished table is still final")
  assert.equal((await finishTable(woken, "t1", "network")).json.finished.inZone, true, "and play carries on")

  /* A timer that ran out while the object was asleep is noticed by the first request after it wakes. */
  const asleep = JSON.parse(kv.get(STATE_KEY))
  asleep.clock.endsAt = Date.now() - 1000
  kv.put(STATE_KEY, JSON.stringify(asleep))
  const late = createCloudGame(kv, PINS)
  const writes = kv.writes
  const expired = (await json(await late.fetch(request("/api/state")))).json
  assert.equal(expired.clock.status, "ended", "time is kept from the clock, not from a background loop")
  assert.equal(kv.writes, writes + 1, "and that change is saved too")

  /* A saved game that cannot be read is kept under another key and a blank game starts. */
  kv.put(STATE_KEY, "{ not json")
  const blank = createCloudGame(kv, PINS)
  assert.equal(blank.app.getState().teams.length, 0)
  assert.equal(kv.get(STATE_KEY), undefined)
  assert.ok([...kv.map.keys()].some((key) => key.startsWith("damaged-")), "the unreadable save is kept aside")
  const store = durableStore(fakeKv())
  assert.equal(store.load(), null)
  store.save(blankState())
  assert.equal(store.load().teams.length, 0)
})

test("PINs in the cloud: the default with no secrets set, the secrets when they are, a wrong PIN refused, and the limit keyed on CF-Connecting-IP", async () => {
  assert.deepEqual(gameEnv({}), { TRUST_PROXY: "cloudflare" }, "no secrets: the built-in default PIN applies")
  assert.deepEqual(gameEnv({ HOST_PIN: "h", LEADER_PIN: "", RACE_PIN: 7, GAME: {}, ASSETS: {}, OTHER: "x" }), { TRUST_PROXY: "cloudflare", HOST_PIN: "h" }, "only PIN secrets that are set reach the game")
  const byDefault = createCloudGame(fakeKv(), {})
  assert.equal((await json(await byDefault.fetch(request("/api/login", { body: { pin: DEFAULT_PINS.host } })))).json.role, "host")

  const game = createCloudGame(fakeKv(), PINS)
  const login = async (pin, options = {}) => (await game.fetch(request("/api/login", { body: { pin }, ...options }))).status
  assert.equal(await login(DEFAULT_PINS.host), 403, "with secrets set the default no longer works")
  assert.equal(await login(PINS.HOST_PIN), 200)
  const started = await json(await game.fetch(request("/api/host/timer", { body: { action: "start", minutes: 12 }, pin: PINS.HOST_PIN })))
  assert.equal(started.status, 200, "a PIN-protected route works through the adapter")
  assert.equal(started.json.clock.totalMs, 12 * 60_000)
  const refused = await game.fetch(request("/api/host/timer", { body: { action: "reset" }, pin: "wrong", ip: "198.51.100.77" }))
  assert.equal(refused.status, 403)
  const text = await refused.text()
  for (const pin of [...Object.values(PINS), DEFAULT_PINS.host]) assert.ok(!text.includes(pin), "a refusal never carries a PIN")

  /* Ten wrong PINs from one visitor lock that visitor out, whatever other address headers they forge. */
  const visitor = "203.0.113.50"
  for (let i = 0; i < 10; i++) assert.equal(await login(`wrong-${i}`, { ip: visitor, headers: { "x-forwarded-for": `10.0.0.${i}`, "fly-client-ip": `10.0.1.${i}` } }), 403)
  const locked = await game.fetch(request("/api/login", { body: { pin: PINS.HOST_PIN }, ip: visitor, headers: { "x-forwarded-for": "10.9.9.9" } }))
  assert.equal(locked.status, 429, "the limit keys on the address Cloudflare reports")
  assert.equal(locked.headers.get("retry-after"), "300")
  assert.equal(await login(PINS.HOST_PIN, { ip: "203.0.113.51" }), 200, "another visitor is unaffected")
  assert.equal((await game.fetch(request("/api/state", { ip: visitor }))).status, 200, "and the locked-out visitor can still watch the game")
})

test("a short autopilot race through the adapter: started with the PIN, read live, classified from the clock, saved twice, and the same after an eviction mid-race", async () => {
  const kv = fakeKv()
  const game = createCloudGame(kv, PINS)
  const get = async (target, path) => json(await target.fetch(request(path)))
  for (const name of ["Alpha", "Beta", "Gamma"]) await game.fetch(request("/api/teams", { body: { name } }))
  await finishTable(game, "t1", "compute")
  await finishTable(game, "t2", "network")
  assert.equal((await game.fetch(request("/api/host/race", { body: {} }))).status, 403, "the start needs the host PIN")
  const writes = kv.writes
  const started = await json(await game.fetch(request("/api/host/race", { body: {}, pin: PINS.HOST_PIN })))
  assert.equal(started.status, 200)
  assert.equal(kv.writes, writes + 1, "the grid and the start are saved, in that request")
  const saved = JSON.parse(kv.get(STATE_KEY)).race
  assert.deepEqual(teamsOnly(saved.grid).map((g) => g.id), ["t2", "t1", "t3"], "the ladder is the grid")
  assert.deepEqual(saved.grid.slice(3).map(({ slot, hold, bias, ...g }) => g), computerCars(9, saved.startsAt).map(({ hold, bias, ...g }) => g), "nine computer cars fill it, chosen by the start time and saved with it")
  assert.equal(saved.result, null)
  const finish = Object.fromEntries(saved.grid.map((g) => [g.id, Math.round(timelineFor(g).finishT * 1000) / 1000]))
  const expected = Object.keys(finish).sort((a, b) => finish[a] - finish[b])
  assert.equal(expected.filter((id) => id.startsWith("t")).at(-1), "t3", "the standard car is the slowest of the teams'")

  /* The lights, then the race: read a few times a second, never saved. */
  const lights = (await get(game, "/api/race/live")).json
  assert.deepEqual(lights.cars.map((c) => [c.d, c.v, c.m]), saved.grid.map((g) => [-8 * g.slot, 0, "a"]), "twelve cars on their slots")
  /* Every car's run is worked out during the lights, two a request. */
  for (let i = 0; i < 6; i++) await get(game, "/api/race/live")
  const move = (target, seconds) => { target.app.getState().race.startsAt -= Math.round(seconds * 1000) }
  move(game, 8 + 45)
  const mid = (await get(game, "/api/race/live")).json
  assert.ok(mid.cars.every((c) => c.m === "a" && c.d > 1500 && c.d < 2600 && c.f === null), "45 seconds in, every car is on its second lap, on autopilot")
  assert.ok(mid.cars[0].d > mid.cars[2].d && mid.cars[1].d > mid.cars[2].d, "and both cars with a finished table are ahead of the standard car")
  for (let i = 0; i < 20; i++) await get(game, "/api/race/live")
  assert.equal(kv.writes, writes + 1, "reading the live race writes nothing")
  assert.equal((await get(game, `/api/state?since=${started.json.version}&game=${started.json.id}`)).json.unchanged, true, "and does not move the game's version")

  /* Eviction mid-race: a new object on the same storage, with no memory of the race so far. */
  game.app.save()
  const woken = createCloudGame(kv, PINS)
  const after = (await get(woken, "/api/race/live")).json
  assert.equal(after.done, false)
  for (const c of after.cars.slice(0, 2)) assert.ok(Math.abs(c.d - mid.cars.find((x) => x.id === c.id).d - c.v * ((after.now - mid.now) / 1000)) < 25, "the cars are where they would have been")
  /* The computer cars' runs are worked out again from the saved grid, two a request: the same race, to the metre. */
  for (let i = 0; i < 6; i++) await get(woken, "/api/race/live")
  const settled = (await get(woken, "/api/race/live")).json
  for (const c of settled.cars) assert.ok(Math.abs(c.d - mid.cars.find((x) => x.id === c.id).d - c.v * ((settled.now - mid.now) / 1000)) < 25, `${c.id} is where it would have been`)
  move(woken, 120)
  for (let i = 0; i < 3; i++) await get(woken, "/api/state")
  const done = (await get(woken, "/api/state")).json
  assert.ok(done.race.result, "the race classifies after the eviction")
  assert.deepEqual(done.race.result.classification.map((r) => [r.id, r.position, r.laps, r.driver, r.time]), expected.map((id, i) => [id, i + 1, 3, false, finish[id]]), "every car, computer cars included, at its autopilot time, in that order")
  assert.deepEqual(teamsOnly(done.race.result.classification).map((r) => [r.teamPosition, r.racePoints]), [[1, 25], [2, 18], [3, 15]], "the teams are ranked among themselves")
  assert.ok(done.race.result.classification.every((r) => r.time > 95 && r.time < 125))
  assert.equal(done.race.result.classification.length, 12)
  assert.deepEqual(JSON.parse(kv.get(STATE_KEY)).race.result, done.race.result, "and the classification is in storage")

  /* The race that was never interrupted reaches the same classification. */
  move(game, 120)
  for (let i = 0; i < 3; i++) await get(game, "/api/state")
  assert.deepEqual((await get(game, "/api/state")).json.race.result.classification, done.race.result.classification, "an eviction changes nothing about the result")
  assert.equal((await get(woken, "/api/race/live")).json.done, true)
})

test("ten drivers through the adapter, all behind one address: every seat taken, every report accepted, every car classified at the time its driver set", async () => {
  const kv = fakeKv()
  const game = createCloudGame(kv, PINS)
  /* A room on one Wi-Fi reaches Cloudflare from one public address: nothing team-side may count that against it. */
  const send = async (path, body, pin) => json(await game.fetch(request(path, { body, pin, ip: "203.0.113.80" })))
  const names = ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"]
  for (const name of names) assert.equal((await send("/api/teams", { name })).status, 201)
  await finishTable(game, "t3", "compute")
  await finishTable(game, "t7", "dc")
  const tokens = {}
  for (let i = 1; i <= 10; i++) {
    const seat = await send(`/api/teams/t${i}/seat`, { action: "claim" })
    assert.equal(seat.status, 200, `seat ${i} of ten from one address`)
    tokens[`t${i}`] = seat.json.token
  }
  const started = await send("/api/host/race", {}, PINS.HOST_PIN)
  assert.deepEqual([started.json.race.grid.length, teamsOnly(started.json.race.grid).length], [12, 10], "ten teams and two computer cars")
  const writes = kv.writes
  const version = started.json.version

  /* Each driver's browser runs its own car with the shared physics (here: the perfect driver) and reports where it is. */
  const cars = teamsOnly(started.json.race.grid).map((g) => ({ g, setup: carSetup(g.car), car: createCar({ slot: g.slot, hold: g.hold }) }))
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  let reports = 0
  let last
  for (let t = 2.5; !last?.json.done && t < 140; t += 2.5) {
    game.app.getState().race.startsAt = Date.now() - Math.round(t * 1000)
    for (const { g, setup, car } of cars) {
      if (car.reported) continue
      while (!car.finished && car.t < t) step(car, setup, perfect(car, setup))
      last = await send("/api/race/report", { team: g.id, token: tokens[g.id], d: Math.min(car.dist, RACE_M), v: car.finished ? 0 : car.v, ...(car.finished ? { ft: car.finishT } : {}) })
      assert.equal(last.status, 200, `${g.id} at ${t} s: ${last.json.error || ""}`)
      car.reported = car.finished
      reports += 1
    }
    if (!last.json.done) assert.ok(last.json.cars.every((c) => c.m === (c.id.startsWith("n") ? "a" : "d")), "every team's car is its driver's, and the computer cars drive themselves")
    assert.ok(JSON.stringify(last.json).length < 1100, "the live race for a full grid is under a kilobyte")
    await pause(65)
  }
  assert.ok(reports > 350, `${reports} reports`)
  const done = (await send("/api/state")).json
  assert.equal(done.race.result.classification.length, 12)
  const rows = teamsOnly(done.race.result.classification)
  const expected = cars.map(({ g, car }) => [g.id, Math.round(car.finishT * 1000) / 1000]).sort((a, b) => a[1] - b[1])
  assert.deepEqual(rows.map((r) => [r.id, r.time]), expected, "ten cars, each at its driver's finishing time, fastest first")
  assert.ok(rows.every((r) => r.driver === true && r.laps === 3), "all ten were driven to the flag")
  assert.ok(rows[0].time > 90 && rows[9].time < 115, "a driven race is still about a minute and three quarters")
  assert.deepEqual([rows[0].id, rows[1].id].sort(), ["t3", "t7"], "the two cars their tables improved are the front two")
  assert.equal(kv.writes, writes + 1, "four hundred reports, one write: the classification")
  assert.equal(done.version, version + 1)
})

/** wrangler.jsonc as an object: JSON with comments. */
function wranglerConfig() {
  const text = read("wrangler.jsonc")
  return { text, config: JSON.parse(text.replace(/^\s*\/\/.*$/gm, "")) }
}

test("the Worker's configuration: one Worker called podium, static assets from public/ only, one SQLite Durable Object, no PIN and no account", () => {
  const { text, config } = wranglerConfig()
  assert.equal(config.name, "podium")
  assert.equal(config.main, "cloud/worker.mjs")
  assert.match(config.compatibility_date, /^20\d\d-\d\d-\d\d$/)
  assert.ok(config.compatibility_date >= "2025-09-01", "a current compatibility date")
  assert.deepEqual(config.compatibility_flags, ["nodejs_compat"])
  assert.deepEqual(config.assets, { directory: "./public" }, "only public/ is uploaded, and pages never invoke the Worker")
  assert.deepEqual(config.durable_objects, { bindings: [{ name: "GAME", class_name: "PodiumGame" }] }, "one Durable Object class")
  assert.deepEqual(config.migrations, [{ tag: "v1", new_sqlite_classes: ["PodiumGame"] }], "SQLite-backed: what the free plan supports")
  for (const key of ["account_id", "vars", "routes", "route", "triggers", "kv_namespaces", "d1_databases", "r2_buckets"]) assert.equal(config[key], undefined, `no ${key} in the configuration`)
  assert.ok(!text.toLowerCase().includes(DEFAULT_PINS.host.toLowerCase()), "the configuration holds no PIN value")
  assert.ok(!/(HOST|LEADER|RACE)_PIN"?\s*[:=]/.test(text), "nor a PIN variable")
  assert.ok(!/[0-9a-f]{32}/i.test(text), "nor an account id or a token")

  const worker = read("cloud/worker.mjs")
  assert.match(worker, /export class PodiumGame extends DurableObject/)
  assert.match(worker, /const GAME_NAME = "podium"/, "one fixed name: exactly one game")
  assert.match(worker, /pathname\.startsWith\("\/api\/"\)\) return env\.GAME\.get\(env\.GAME\.idFromName\(GAME_NAME\)\)\.fetch\(request\)/, "every /api/ request goes to that object")
  assert.match(worker, /createCloudGame\(ctx\.storage\.kv, env\)/)
  for (const file of readdirSync(new URL("cloud/", root))) {
    const source = read(`cloud/${file}`)
    assert.ok(!source.toLowerCase().includes(DEFAULT_PINS.host.toLowerCase()), `cloud/${file} holds no PIN value`)
    assert.ok(!/setInterval|setAlarm|\balarm\s*\(|WebSocket/.test(source), `cloud/${file} has no background loop, alarm or WebSocket`)
    assert.ok(!/NODE_TLS_REJECT_UNAUTHORIZED|--insecure|rejectUnauthorized/.test(source), `cloud/${file} never turns certificate checks off`)
  }
  assert.ok(!/setInterval|setTimeout/.test(read("server.mjs")), "the game server has no timers: it moves when a request arrives")

  /* Only what a browser needs is under public/, so only that is uploaded. */
  const uploaded = readdirSync(new URL("public/", root), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name)
  for (const name of uploaded) assert.match(name, /\.(html|js|css)$|^_headers$/, `public/ holds ${name}`)
  assert.match(read("public/_headers"), /X-Content-Type-Options: nosniff[\s\S]*Referrer-Policy: no-referrer/)
})

test("the deploy scripts: a pinned Wrangler through npx, system certificates trusted, a plain message when not logged in, and nothing installed", () => {
  const pkg = JSON.parse(read("package.json"))
  assert.equal(pkg.scripts["dev:cloud"], "NODE_USE_SYSTEM_CA=1 npx --yes wrangler@4 dev")
  assert.equal(pkg.scripts["deploy:cloud"], "NODE_USE_SYSTEM_CA=1 sh cloud/deploy.sh")
  assert.deepEqual(Object.keys(pkg).filter((key) => /dependencies/i.test(key)), [], "package.json gains no dependencies")
  assert.ok(!existsSync(new URL("package-lock.json", root)), "no package-lock.json")
  assert.ok(read(".gitignore").split("\n").includes(".wrangler/"), ".wrangler/ is git-ignored")
  const deploy = read("cloud/deploy.sh")
  assert.match(deploy, /^WRANGLER="npx --yes wrangler@4"$/m, "Wrangler is pinned to version 4 and never installed into the folder")
  assert.match(deploy, /^export NODE_USE_SYSTEM_CA=1$/m)
  assert.match(deploy, /^set -eu$/m)
  assert.match(deploy, /\$WRANGLER deploy >"\$log" 2>&1 <\/dev\/null \|\| status=\$\?/, "no prompt can wait for input, and a failure is noticed")
  assert.match(deploy, /exit "\$status"/)
  assert.match(deploy, /not authenticated/)
  assert.match(deploy, /npx wrangler login/)
  assert.match(deploy, /Podium is live at: \$address/)
  assert.ok(!/--temporary|secret put|CLOUDFLARE_API_TOKEN=|CLOUDFLARE_ACCOUNT_ID=/.test(deploy), "it creates no temporary account and sets no credential")
})

test("importing the server starts nothing: no listener, no file, no output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "podium-import-"))
  try {
    const server = fileURLToPath(new URL("server.mjs", root))
    const script = `const m = await import(${JSON.stringify(server)}); const app = m.createApp({ store: { load: () => null, save() {} } }); console.log(typeof app.handle, process.listenerCount("SIGTERM"), process._getActiveHandles().filter((h) => h.constructor.name === "Server").length)`
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: dir, encoding: "utf8", timeout: 60_000, env: { PATH: process.env.PATH, PORT: "0" } })
    assert.equal(run.status, 0, run.stderr)
    assert.equal(run.stdout.trim(), "function 0 0", "handle is there; no signal handler and no listening server")
    assert.equal(run.stderr, "")
    assert.deepEqual(await readdir(dir), [], "and nothing was written")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
