/**
 * Linked games (README, "Linked games"): several computers each run the game, and one main host holds
 * the event. Here a main host and its linked computers are wired together with a stand-in for
 * `fetch`: no network, no ports, no timers. The main host is the plain server, as a cloud host
 * runs it; the linked computers are built as `node server.mjs` builds them.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { mkdtemp, rm, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp, cleanMainHost, mainHostFrom, migrateState, SYNC_BATCH, SYNC_QUEUE_MAX, DEFAULT_PINS } from "../server.mjs"
import { startLink, POLL_MS } from "../link.mjs"
import { respond } from "../cloud/adapter.mjs"
import { createCloudGame } from "../cloud/game.mjs"
import { STATE_KEY } from "../cloud/store.mjs"
import { linkWords, hostLabel } from "../public/js/linkwords.js"
import { boardFor, teamSeconds } from "../public/js/model.js"
import { UPGRADES, MAX_TEAMS } from "../public/js/catalog.js"
import { phaseOf } from "../public/js/session.js"
import { pick } from "./routes.js"

const root = new URL("../", import.meta.url)
const read = (path) => readFileSync(new URL(path, root), "utf8")
const ENV = { HOST_PIN: "host-sync", LEADER_PIN: "sa-sync", RACE_PIN: "race-sync" }
const MAIN = "https://main.podium.test"
const OVER_CAP = { vendor: "dgx", payment: "buy", support: "4h" }
const dirs = []
const tempDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), "podium-sync-"))
  dirs.push(dir)
  return dir
}
test.after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

/** A room: hosts by address, some of them unreachable, and every request anyone made. */
function room() {
  const hosts = new Map()
  const down = new Set()
  const calls = []
  /** `fetch` as a computer at `address` has it. */
  const fetchFrom = (address) => async (url, init = {}) => {
    const origin = new URL(url).origin
    calls.push({ from: address, url: String(url), method: init.method || "GET", headers: { ...(init.headers || {}) }, body: init.body || "" })
    const serve = hosts.get(origin)
    if (!serve || down.has(origin)) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } })
    return serve(new Request(url, { method: init.method, headers: init.headers, body: init.body }), address)
  }
  return { hosts, down, calls, fetchFrom }
}

/** Ask an app directly, as a browser on that computer would. */
async function ask(app, path, body, { pin, station, ip = "127.0.0.1" } = {}) {
  const request = new Request(`http://local.test${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(pin ? { "x-pin": pin } : {}), ...(station ? { "x-station": station } : {}) }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) })
  const response = await respond(app.handle, request, { remoteAddress: ip })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: response.status, json, text }
}
const stateOf = async (app) => (await ask(app, "/api/state")).json
const teamNamed = (state, name) => state.teams.find((t) => t.name === name)
const lockTable = async (app, teamId, station, choices = pick(station)) => {
  let last
  for (const [key, value] of Object.entries(choices)) last = await ask(app, `/api/teams/${teamId}/choices`, { station, choices: { [key]: value } })
  return last
}
const hostDo = (app, path, body = {}) => ask(app, path, body, { pin: ENV.HOST_PIN })

/** The main host: the plain server (no `mainHost`), reachable at MAIN. */
async function mainHost(net, { env = ENV, address = MAIN } = {}) {
  const dir = await tempDir()
  const app = createApp({ dataDir: dir, env })
  net.hosts.set(address, (request, from) => respond(app.handle, request, { remoteAddress: from }))
  return { app, dir }
}
/** A linked computer, as `node server.mjs` builds it, with its link driven by hand: `sync()` is one exchange. */
async function laptop(net, { address = "10.0.0.11", dir, env = ENV, host = MAIN, pin = () => env.LEADER_PIN } = {}) {
  dir ||= await tempDir()
  const app = createApp({ dataDir: dir, env, mainHost: host })
  const lines = []
  const link = startLink(app, { fetch: net.fetchFrom(address), pin, log: (line) => lines.push(line), auto: false })
  const info = () => app.link.info()
  return { app, dir, link, lines, info, address, sync: link.cycle }
}
/** Let every computer talk to the main host until nothing is waiting anywhere. */
async function settle(...laptops) {
  for (let round = 0; round < 12; round++) {
    for (const one of laptops) await one.sync()
    if (round > 1 && laptops.every((one) => !one.info().pending)) break
  }
  for (const one of laptops) await one.sync()
}

test("the main host's address: MAIN_HOST, then main-host.txt, checked; nothing but an http or https origin with no credentials", () => {
  assert.deepEqual(cleanMainHost(""), { host: "" })
  assert.deepEqual(cleanMainHost("  https://podium.example.workers.dev/ "), { host: "https://podium.example.workers.dev" })
  assert.deepEqual(cleanMainHost("http://192.168.1.20:8080"), { host: "http://192.168.1.20:8080" })
  assert.deepEqual(cleanMainHost("https://podium.example.workers.dev/host.html?x=1#top"), { host: "https://podium.example.workers.dev" }, "a pasted page address is reduced to the host: only its /api/ paths are ever asked for")
  for (const bad of ["podium.example.workers.dev", "192.168.1.20:8080", "ftp://podium.example", "file:///etc/passwd", "javascript:alert(1)", "https://user:secret@podium.example", "https://user@podium.example", `https://${"a".repeat(220)}.example`, "https://", "not an address"]) {
    const cleaned = cleanMainHost(bad)
    assert.equal(cleaned.host, undefined, `${bad} is not accepted`)
    assert.match(cleaned.error, /address/)
    assert.ok(!cleaned.error.includes("secret"), "an error never repeats what was typed")
  }
  assert.deepEqual(mainHostFrom({ env: {}, file: "" }), { host: "", source: "", error: "" })
  assert.deepEqual(mainHostFrom({ env: {}, file: read("main-host.txt") }), { host: "", source: "", error: "" }, "the file in the repository names no main host yet: a downloaded copy plays on its own")
  assert.match(read("main-host.txt"), /^# /, "and says what it is for")
  assert.deepEqual(mainHostFrom({ env: {}, file: "# a comment\r\n\r\n  https://podium.example.workers.dev  \r\n# more\nhttps://second.example\n" }), { host: "https://podium.example.workers.dev", source: "main-host.txt", error: "" }, "the first line that is not a comment")
  assert.deepEqual(mainHostFrom({ env: { MAIN_HOST: "http://192.168.1.20:8080" }, file: "https://podium.example.workers.dev" }), { host: "http://192.168.1.20:8080", source: "MAIN_HOST", error: "" }, "the variable comes first")
  const wrong = mainHostFrom({ env: {}, file: "podium.example.workers.dev\n" })
  assert.deepEqual([wrong.host, wrong.source], ["", "main-host.txt"])
  assert.match(wrong.error, /starting with https:\/\//)
})

test("a team added and a table finished on one linked computer reach the main host, scored there, and then the other linked computer", async () => {
  const net = room()
  const main = await mainHost(net)
  const a = await laptop(net, { address: "10.0.0.11" })
  const b = await laptop(net, { address: "10.0.0.12" })
  assert.deepEqual([a.info().host, a.info().status, a.info().source, a.info().editable], [MAIN, "new", "MAIN_HOST", false])
  await settle(a, b)
  assert.deepEqual([a.info().status, a.info().pending], ["ok", 0])
  assert.notEqual(a.app.getState().id, main.app.getState().id, "each computer keeps its own game id; it remembers the main host's")
  assert.equal(a.app.getState().sync.game, main.app.getState().id)

  /* Local play never waits for the link: the tap is answered here, at once, and the change waits to be sent. */
  const made = await ask(a.app, "/api/teams", { name: "Apex" })
  assert.equal(made.status, 201)
  const id = made.json.team.id
  assert.match(id, /^x[a-z0-9]{7}$/, "a team made on a computer that can be linked has a random id: the same team on every computer")
  assert.equal(a.info().pending, 1)
  assert.equal((await stateOf(a.app)).link.pending, 1, "every screen is told how many changes are waiting")
  const last = await lockTable(a.app, id, "compute")
  assert.equal(last.status, 200)
  assert.ok(last.json.finished, "the table is finished here the moment its third choice locks")
  assert.equal(a.info().pending, 4)
  assert.deepEqual(a.app.getState().sync.queue.map((op) => op.op), ["team", "lock", "lock", "lock"])
  assert.equal(main.app.getState().teams.length, 0, "nothing has been sent yet")

  await a.sync()
  const there = main.app.getState()
  assert.deepEqual(there.teams.map((t) => [t.id, t.name]), [[id, "Apex"]], "the team is on the main host, under the same id")
  const board = boardFor("compute", pick("compute"), "standard")
  assert.deepEqual({ ...there.teams[0].finished.compute, at: 0 }, { at: 0, fit: board.fit, seconds: board.seconds, status: board.status, inZone: true }, "finished there, with the main host's own figures")
  assert.equal(teamSeconds(there.teams[0]), board.seconds)
  assert.match(there.recent[0].text, /^Apex found 0\.\d\d s at CFD Supercomputer$/, "and in its ticker, once")
  assert.equal(there.recent.length, 1)
  assert.deepEqual([a.info().status, a.info().pending], ["ok", 0], "linked and up to date")
  assert.deepEqual(a.app.getState().sync.queue, [])

  /* The other computer asks, finds something new and has the team: its hub, its ladder and Choose your team are right. */
  assert.equal((await stateOf(b.app)).teams.length, 0)
  await b.sync()
  const onB = await stateOf(b.app)
  assert.deepEqual(onB.teams.map((t) => [t.id, t.name, t.color]), [[id, "Apex", there.teams[0].color]])
  assert.equal(onB.teams[0].finished.compute.seconds, board.seconds)
  assert.equal(onB.recent[0].text, there.recent[0].text)

  /* The same team carries on at the next table, on the other computer. */
  await lockTable(b.app, id, "dc")
  await settle(b, a)
  const both = main.app.getState().teams[0]
  assert.deepEqual(Object.keys(both.finished).sort(), ["compute", "dc"])
  assert.deepEqual((await stateOf(a.app)).teams[0].choices, both.choices, "and the first computer has what the second did")
  assert.equal(main.app.getState().recent.length, 2)

  /* Idle: each computer asks the cheap question, and the main host answers without its state. */
  const before = net.calls.length
  await a.sync()
  const call = net.calls.at(-1)
  assert.equal(net.calls.length, before + 1)
  assert.deepEqual([call.method, call.url], ["GET", `${MAIN}/api/state?since=${main.app.getState().version}&game=${main.app.getState().id}`])
  for (const c of net.calls) assert.match(c.url, /^https:\/\/main\.podium\.test\/api\/(state|sync)(\?|$)/, "only the main host's /api/state and /api/sync are ever asked for")
  assert.ok(net.calls.filter((c) => c.method === "POST").every((c) => !("x-pin" in c.headers)), "no PIN travels with ordinary changes")
})

test("offline: changes made while the main host is unreachable are kept across a restart of the linked computer and delivered once, in order, when it answers again", async () => {
  const net = room()
  const main = await mainHost(net)
  const a = await laptop(net)
  await settle(a)
  net.down.add(MAIN)
  await a.sync()
  assert.deepEqual([a.info().status, a.info().detail], ["down", "ECONNREFUSED"])
  assert.match(a.lines.at(-1), /^Main host not reachable: playing on this computer, it will catch up\. /, "the launcher window says so")

  const first = (await ask(a.app, "/api/teams", { name: "Offline One" })).json.team
  await lockTable(a.app, first.id, "network")
  const second = (await ask(a.app, "/api/teams", { name: "Offline Two" })).json.team
  await ask(a.app, `/api/teams/${second.id}/choices`, { station: "oem", choices: { vendor: "tier1" } })
  assert.equal((await ask(a.app, `/api/teams/${first.id}/enter`, {})).status, 200)
  await a.sync()
  assert.deepEqual([a.info().status, a.info().pending], ["down", 7])
  assert.equal(linkWords(a.info()).text, "Main host not reachable: playing on this computer, 7 changes will catch up")
  const waiting = a.app.getState().sync.queue.map((op) => [op.op, op.team || op.ref, op.key || ""])
  assert.deepEqual(waiting.map((w) => w[0]), ["team", "lock", "lock", "lock", "team", "lock", "enter"], "in the order they were made")

  /* The linked computer is closed and started again, still offline: everything is still there, still waiting. */
  const saved = JSON.parse(await readFile(join(a.dir, "state.json"), "utf8"))
  assert.equal(saved.sync.queue.length, 7, "the waiting changes are in the saved game, through the same save path as everything else")
  const again = await laptop(net, { dir: a.dir })
  assert.equal(again.info().pending, 7)
  assert.deepEqual((await stateOf(again.app)).teams.map((t) => t.name), ["Offline One", "Offline Two"])
  await again.sync()
  assert.equal(again.info().status, "down")
  assert.equal(main.app.getState().teams.length, 0)

  /* The main host answers again: one request carries them, in order; a second changes nothing. */
  net.down.delete(MAIN)
  const before = net.calls.length
  await again.sync()
  const sent = net.calls.slice(before).filter((c) => c.method === "POST")
  assert.equal(sent.length, 1)
  assert.deepEqual(JSON.parse(sent[0].body).ops.map((op) => [op.op, op.team || op.ref, op.key || ""]), waiting)
  const there = main.app.getState()
  assert.deepEqual(there.teams.map((t) => [t.id, t.name]), [[first.id, "Offline One"], [second.id, "Offline Two"]])
  assert.ok(there.teams[0].finished.network && there.teams[0].entered, "the finished table and the entry arrived")
  assert.deepEqual(there.teams[1].choices, { vendor: "tier1" })
  assert.deepEqual([again.info().status, again.info().pending], ["ok", 0])
  const version = there.version
  await settle(again)
  assert.equal(main.app.getState().version, version, "nothing is delivered twice")
  assert.equal(main.app.getState().recent.length, 1)

  /* An answer that is lost: the same batch is sent again, and the main host is left exactly as it was. */
  const lost = await ask(again.app, `/api/teams/${second.id}/choices`, { station: "oem", choices: { payment: "aas" } })
  assert.equal(lost.status, 200)
  const batch = { game: there.id, ops: again.app.getState().sync.queue }
  const once = await ask(main.app, "/api/sync", batch)
  assert.deepEqual(once.json.results, [{ ok: true }])
  const after = main.app.getState().version
  await again.sync()
  assert.equal(main.app.getState().version, after, "applying a change a second time changes nothing")
  assert.equal(again.info().pending, 0)
})

test("the same dial locked differently on two computers while apart: the main host's choice stands, and the other computer adopts it and says so", async () => {
  const net = room()
  const main = await mainHost(net)
  const a = await laptop(net, { address: "10.0.0.11" })
  const b = await laptop(net, { address: "10.0.0.12" })
  const team = (await ask(a.app, "/api/teams", { name: "Split" })).json.team
  await settle(a, b)
  net.down.add(MAIN)
  await ask(a.app, `/api/teams/${team.id}/choices`, { station: "dc", choices: { cooling: "liquid" } })
  await ask(b.app, `/api/teams/${team.id}/choices`, { station: "dc", choices: { cooling: "air" } })
  await ask(b.app, `/api/teams/${team.id}/choices`, { station: "dc", choices: { location: "colo" } })
  net.down.delete(MAIN)
  await settle(a)
  assert.equal(main.app.getState().teams[0].choices.cooling, "liquid", "the first to arrive is the main host's")
  await settle(b)
  assert.deepEqual(main.app.getState().teams[0].choices, { cooling: "liquid", location: "colo" }, "the main host keeps its own value; the other computer's other choice is taken")
  const onB = await stateOf(b.app)
  assert.deepEqual(onB.teams[0].choices, { cooling: "liquid", location: "colo" }, "the second computer adopts the main host's choice")
  assert.equal(onB.link.pending, 0)
  assert.equal(onB.link.notes.length, 1)
  assert.deepEqual([onB.link.notes[0].team, onB.link.notes[0].name], [team.id, "Split"])
  assert.equal(onB.link.notes[0].text, "Cooling: another computer locked \u201cDirect-to-chip liquid\u201d first, so that choice stands.", "and its screen says which choice stands")
  await settle(a, b)
  assert.deepEqual((await stateOf(a.app)).link.notes, [], "the computer whose choice stood has nothing to say")
  assert.deepEqual((await stateOf(a.app)).teams[0].choices, { cooling: "liquid", location: "colo" })
})

test("two computers add a team with the same name while apart: one team, and the second computer's device follows it to that team's id", async () => {
  const net = room()
  const main = await mainHost(net)
  const a = await laptop(net, { address: "10.0.0.11" })
  const b = await laptop(net, { address: "10.0.0.12" })
  await settle(a, b)
  net.down.add(MAIN)
  const onA = (await ask(a.app, "/api/teams", { name: "Ru-La-La" })).json.team
  const onB = (await ask(b.app, "/api/teams", { name: "  ru-la-la " })).json.team
  assert.notEqual(onA.id, onB.id)
  await lockTable(a.app, onA.id, "network")
  await ask(b.app, `/api/teams/${onB.id}/choices`, { station: "compute", choices: { size: "medium" } })
  net.down.delete(MAIN)
  await settle(a, b)
  const there = main.app.getState()
  assert.deepEqual(there.teams.map((t) => [t.id, t.name]), [[onA.id, "Ru-La-La"]], "one team on the main host")
  assert.equal(there.teams[0].choices.size, "medium", "with what both computers did")
  assert.ok(there.teams[0].finished.network)
  assert.deepEqual(there.sync.refs, { [onB.id]: onA.id })

  /* The second computer's browser remembered its own id: the state tells it where the team went, and that id still works. */
  const second = await stateOf(b.app)
  assert.deepEqual(second.teams.map((t) => t.id), [onA.id])
  assert.deepEqual(second.link.moved, { [onB.id]: onA.id })
  const tap = await ask(b.app, `/api/teams/${onB.id}/choices`, { station: "compute", choices: { chips: "cpu" } })
  assert.equal(tap.status, 200, "a tap already on its way under the old id lands on the team")
  assert.equal(tap.json.team.id, onA.id)
  await settle(b, a)
  assert.deepEqual(main.app.getState().teams[0].choices.chips, "cpu")
  assert.deepEqual((await stateOf(a.app)).link.moved, {}, "the first computer never had to move")

  /* The answer to the creation is lost and the batch sent again: still one team, still the same id. */
  const twice = await ask(main.app, "/api/sync", { game: there.id, ops: [{ op: "team", ref: onB.id, name: "RU-LA-LA" }, { op: "lock", team: onB.id, station: "compute", key: "storage", value: "parallel" }] })
  assert.deepEqual(twice.json.results, [{ ok: true, team: onA.id }, { ok: true }], "the main host knows the second computer's id for it")
  assert.equal(main.app.getState().teams.length, 1)
})

test("an eleventh team is refused cleanly by the main host, and the computer it was typed on says why", async () => {
  const net = room()
  const main = await mainHost(net)
  const a = await laptop(net, { address: "10.0.0.11" })
  const b = await laptop(net, { address: "10.0.0.12" })
  await settle(a, b)
  for (let i = 1; i <= MAX_TEAMS - 1; i++) assert.equal((await ask(a.app, "/api/teams", { name: `Team ${i}` })).status, 201)
  await settle(a)
  /* Both computers see nine teams, and each adds a tenth while the link is down. */
  await b.sync()
  net.down.add(MAIN)
  const tenth = (await ask(a.app, "/api/teams", { name: "Tenth" })).json.team
  const eleventh = await ask(b.app, "/api/teams", { name: "Eleventh" })
  assert.equal(eleventh.status, 201, "locally there was room")
  await ask(b.app, `/api/teams/${eleventh.json.team.id}/choices`, { station: "dc", choices: { location: "colo" } })
  assert.equal((await ask(a.app, "/api/teams", { name: "No Room Here" })).status, 409, "a computer that already has ten refuses at once, as ever")
  net.down.delete(MAIN)
  await settle(a)
  await settle(b)
  const there = main.app.getState()
  assert.equal(there.teams.length, MAX_TEAMS)
  assert.ok(there.teams.some((t) => t.id === tenth.id) && !there.teams.some((t) => t.name === "Eleventh"))
  const onB = await stateOf(b.app)
  assert.equal(onB.teams.length, MAX_TEAMS, "the eleventh is gone from the computer it was typed on")
  assert.ok(!onB.teams.some((t) => t.name === "Eleventh"))
  assert.equal(onB.link.pending, 0, "and its choice with it: nothing is left waiting")
  assert.deepEqual(onB.link.notes.map((n) => [n.team, n.name, n.text]), [[eleventh.json.team.id, "Eleventh", "Eleventh was not added on the main host. All 10 team places are taken. Pick your team from the list, or ask the host to remove one."]], "its screen says why")
  assert.equal((await ask(b.app, `/api/teams/${eleventh.json.team.id}/choices`, { station: "dc", choices: { cooling: "liquid" } })).status, 404)
})

test("removing a team on the main host removes it everywhere, and a computer that was away cannot bring it back", async () => {
  const net = room()
  const main = await mainHost(net)
  const a = await laptop(net, { address: "10.0.0.11" })
  const b = await laptop(net, { address: "10.0.0.12" })
  const keep = (await ask(a.app, "/api/teams", { name: "Keep" })).json.team
  const drop = (await ask(a.app, "/api/teams", { name: "Typo Tema" })).json.team
  await lockTable(a.app, drop.id, "oem")
  await settle(a, b)
  assert.equal((await stateOf(b.app)).teams.length, 2)

  /* The second computer goes away with the team on it, and the team makes more choices there. */
  net.down.add(MAIN)
  await b.sync()
  await ask(b.app, `/api/teams/${drop.id}/choices`, { station: "dc", choices: { location: "colo" } })
  assert.equal(b.info().pending, 1)
  net.down.delete(MAIN)
  const removed = await hostDo(main.app, "/api/host/team", { team: drop.id, action: "remove" })
  assert.equal(removed.status, 200)
  assert.deepEqual(main.app.getState().sync.gone, [drop.id], "the main host remembers what it removed")
  await settle(a)
  assert.deepEqual((await stateOf(a.app)).teams.map((t) => t.id), [keep.id], "the computer that was there follows at once")

  /* Hours later the other computer is back: its stale choice is refused, the team is gone there too. */
  await settle(b)
  assert.deepEqual(main.app.getState().teams.map((t) => t.id), [keep.id], "the removed team is not back")
  const onB = await stateOf(b.app)
  assert.deepEqual(onB.teams.map((t) => t.id), [keep.id])
  assert.equal(onB.link.pending, 0)
  assert.deepEqual(onB.link.notes.map((n) => [n.team, n.text]), [[drop.id, "The host removed this team on the main host."]])
  assert.equal((await ask(b.app, `/api/teams/${drop.id}/choices`, { station: "dc", choices: { cooling: "air" } })).status, 404)

  /* Even its creation, sent again by a computer that never heard the answer, is refused: by id, and by an id it was merged under. */
  const game = main.app.getState().id
  const version = main.app.getState().version
  const again = await ask(main.app, "/api/sync", { game, ops: [{ op: "team", ref: drop.id, name: "Typo Tema" }, { op: "lock", team: drop.id, station: "dc", key: "cooling", value: "air" }, { op: "enter", team: drop.id }] })
  assert.deepEqual(again.json.results, [{ ok: false, error: "The host removed this team" }, { ok: false, error: "The host removed this team" }, { ok: false, error: "The host removed this team" }])
  assert.equal(main.app.getState().version, version, "and nothing changed")
  assert.deepEqual(again.json.state.teams.map((t) => t.id), [keep.id])

  /* A rename flows down too. */
  await hostDo(main.app, "/api/host/team", { team: keep.id, action: "rename", name: "Kept" })
  await settle(a, b)
  assert.deepEqual([(await stateOf(a.app)).teams[0].name, (await stateOf(b.app)).teams[0].name], ["Kept", "Kept"])
})

test("restarting the experience on the main host resets every linked computer, including one that was away through it, and none can bring the old game back", async () => {
  const net = room()
  const main = await mainHost(net)
  const a = await laptop(net, { address: "10.0.0.11" })
  const b = await laptop(net, { address: "10.0.0.12" })
  const team = (await ask(a.app, "/api/teams", { name: "Before" })).json.team
  await lockTable(a.app, team.id, "compute")
  await settle(a, b)
  const oldGame = main.app.getState().id
  const idOnB = b.app.getState().id

  /* The second computer goes away, and plays on. */
  net.down.add(MAIN)
  await b.sync()
  await lockTable(b.app, team.id, "dc")
  const more = (await ask(b.app, "/api/teams", { name: "Made Offline" })).json.team
  await ask(b.app, `/api/teams/${more.id}/choices`, { station: "oem", choices: { vendor: "tier1" } })
  assert.equal(b.info().pending, 5)
  net.down.delete(MAIN)

  assert.equal((await hostDo(main.app, "/api/host/reset")).status, 200)
  const fresh = main.app.getState()
  assert.notEqual(fresh.id, oldGame, "a restart is a new game, with a new id")
  assert.deepEqual([fresh.teams.length, fresh.sync.gone.length], [0, 0])
  const idOnA = a.app.getState().id
  await settle(a)
  const onA = await stateOf(a.app)
  assert.deepEqual([onA.teams.length, onA.recent.length, onA.link.pending], [0, 0, 0], "the computer that was there is empty at once")
  assert.notEqual(onA.id, idOnA, "and its own game id changed, so every browser on it starts again at Choose your team")

  /* Hours later the other computer is back, still holding the old game and five changes for it. */
  await settle(b)
  assert.deepEqual(main.app.getState().teams, [], "none of it reaches the new game")
  assert.equal(main.app.getState().version, fresh.version + 0, "the main host did not change at all")
  const onB = await stateOf(b.app)
  assert.deepEqual([onB.teams.length, onB.link.pending, onB.link.status], [0, 0, "ok"], "the old game is gone from it too")
  assert.notEqual(onB.id, idOnB)
  assert.equal(b.app.getState().sync.game, fresh.id)

  /* A batch stamped with the old game is refused whole, whatever is in it. */
  const stale = await ask(main.app, "/api/sync", { game: oldGame, ops: [{ op: "team", ref: "xstale001", name: "Old Game" }] })
  assert.equal(stale.status, 400, "an id that is not a team id is not a change at all")
  const stale2 = await ask(main.app, "/api/sync", { game: oldGame, ops: [{ op: "team", ref: "xstale01", name: "Old Game" }] })
  assert.deepEqual([stale2.status, stale2.json.known, stale2.json.results], [200, false, []])
  assert.equal(main.app.getState().teams.length, 0)

  /* And the new game works as before. */
  const next = (await ask(b.app, "/api/teams", { name: "After" })).json.team
  await settle(b, a)
  assert.deepEqual(main.app.getState().teams.map((t) => t.id), [next.id])
  assert.deepEqual((await stateOf(a.app)).teams.map((t) => t.name), ["After"])
})

test("the budget level, the timer and the phase come down from the main host, with its times told in each computer's own clock", async () => {
  const net = room()
  const main = await mainHost(net)
  const a = await laptop(net)
  await settle(a)
  await hostDo(main.app, "/api/host/budget", { budget: "tight" })
  await hostDo(main.app, "/api/host/timer", { action: "start", minutes: 30 })
  /* This computer's clock is two minutes ahead of the main host's. */
  const out = a.app.link.outbox()
  const answer = (await ask(main.app, "/api/state")).json
  const here = answer.now + 120_000
  assert.equal(a.app.link.absorb(out, answer, here), true)
  const onA = await stateOf(a.app)
  assert.equal(onA.settings.budget, "tight")
  assert.equal(phaseOf(onA), "play")
  assert.equal(onA.clock.endsAt - here, main.app.getState().clock.endsAt - answer.now, "the countdown has the same time left on both, whatever their clocks say")
  await hostDo(main.app, "/api/host/timer", { action: "pause" })
  await settle(a)
  assert.equal(phaseOf(await stateOf(a.app)), "paused")
  assert.equal((await stateOf(a.app)).clock.remainingMs, main.app.getState().clock.remainingMs)
  await hostDo(main.app, "/api/host/timer", { action: "resume" })
  await hostDo(main.app, "/api/host/timer", { action: "add", minutes: -120 })
  await settle(a)
  assert.equal(phaseOf(await stateOf(a.app)), "ended")
  const closed = await ask(a.app, "/api/teams", { name: "Too Late" })
  assert.equal(closed.status, 409, "time is up on the linked computer too")
  assert.match(closed.json.error, /Time is up/)
})

test("on a linked computer the event is run from the main host: its own timer, teams, budget, race and restart say so and change nothing; only linking stays", async () => {
  const net = room()
  const main = await mainHost(net)
  const a = await laptop(net, { host: "" })
  assert.deepEqual([a.info().status, a.info().host, a.info().editable], ["off", "", true])
  assert.equal(linkWords(a.info()).text, "Not linked: results stay on this computer")
  assert.equal(a.lines[0], "Not linked: results stay on this computer. This game is played on this computer only. To send its results to a main host, the organiser sets the main host's address in Host controls.")
  assert.equal(a.app.link.outbox(), null)
  const before = net.calls.length
  await a.sync()
  assert.equal(net.calls.length, before, "not linked: nothing is asked of anyone")

  /* Standalone, it is its own host, exactly as before. */
  const own = (await ask(a.app, "/api/teams", { name: "Own" })).json.team
  assert.equal((await hostDo(a.app, "/api/host/timer", { action: "start", minutes: 5 })).status, 200)
  assert.equal((await hostDo(a.app, "/api/host/timer", { action: "reset" })).status, 200)
  assert.deepEqual(a.app.getState().sync.queue, [], "and keeps no list of changes for anyone")

  /* Linking from Host controls: the host PIN, a checked address, saved with the game. */
  assert.equal((await ask(a.app, "/api/host/link", { host: MAIN })).status, 403)
  assert.equal((await hostDo(a.app, "/api/host/link", { host: "main.podium.test" })).status, 400)
  assert.equal((await hostDo(a.app, "/api/host/link", { host: "https://user:pw@main.podium.test" })).status, 400)
  const linked = await hostDo(a.app, "/api/host/link", { host: `${MAIN}/host.html` })
  assert.equal(linked.status, 200)
  assert.deepEqual([linked.json.link.host, linked.json.link.source, linked.json.link.status, linked.json.link.pending], [MAIN, "Host controls", "new", 1])
  assert.equal(JSON.parse(await readFile(join(a.dir, "state.json"), "utf8")).sync.host, MAIN)
  await settle(a)
  assert.deepEqual(main.app.getState().teams.map((t) => [t.id, t.name]), [[own.id, "Own"]], "what the computer already held went up when it was linked")

  for (const [path, body] of [["/api/host/team", { team: own.id, action: "remove" }], ["/api/host/team", { team: own.id, action: "rename", name: "Mine" }], ["/api/host/budget", { budget: "tight" }], ["/api/host/timer", { action: "start" }], ["/api/host/race", {}], ["/api/host/seat", { team: own.id }], ["/api/host/readout", {}], ["/api/host/unrace", {}], ["/api/host/reset", {}]]) {
    const refused = await hostDo(a.app, path, body)
    assert.equal(refused.status, 409, path)
    assert.match(refused.json.error, /^This computer is linked to a main host: the timer, the teams, the budget, the race and restart are run from there$/)
    assert.equal(refused.json.mainHost, MAIN, "and says where")
  }
  assert.equal((await ask(a.app, "/api/race/run", { password: ENV.RACE_PIN })).status, 409)
  assert.equal((await ask(a.app, `/api/teams/${own.id}/seat`, { action: "claim" })).status, 409, "driving happens on the main host")
  assert.equal((await ask(a.app, "/api/race/report", { team: own.id, token: "x", d: 1, v: 1 })).status, 409)
  assert.deepEqual({ ...(await ask(a.app, "/api/race/live")).json, now: 0 }, { now: 0, on: false, done: false, elsewhere: MAIN })
  assert.deepEqual((await stateOf(a.app)).teams.map((t) => t.name), ["Own"], "none of that changed anything here")
  assert.equal((await ask(a.app, "/api/login", { pin: ENV.HOST_PIN })).status, 200, "signing in still works")

  /* A linked computer is not a main host for anyone else, and a cloud host never links. */
  const chained = await ask(a.app, "/api/sync", { game: a.app.getState().id, ops: [] })
  assert.deepEqual([chained.status, chained.json.linked], [409, true])
  const cloud = await hostDo(main.app, "/api/host/link", { host: "https://elsewhere.example" })
  assert.equal(cloud.status, 409)
  assert.match(cloud.json.error, /A hosted game is a main host/)
  assert.equal(main.app.link, null)
  assert.ok(!("link" in (await stateOf(main.app))))

  /* Unlinking: the computer keeps what it has and is its own host again. */
  const unlinked = await hostDo(a.app, "/api/host/link", { host: "" })
  assert.deepEqual([unlinked.json.link.status, unlinked.json.link.host], ["off", ""])
  assert.equal((await hostDo(a.app, "/api/host/team", { team: own.id, action: "rename", name: "Mine" })).status, 200)
  assert.deepEqual((await stateOf(a.app)).teams.map((t) => t.name), ["Mine"])

  /* Where MAIN_HOST or main-host.txt names the main host, Host controls cannot change it. */
  const fixed = await laptop(net, { host: MAIN })
  const no = await hostDo(fixed.app, "/api/host/link", { host: "" })
  assert.equal(no.status, 409)
  assert.match(no.json.error, /The main host is set by MAIN_HOST on this computer/)
})

test("an upgrade added on a linked computer reaches the main host with that computer's Solutions Architect PIN; a forged one is refused; no PIN is ever saved or queued", async () => {
  const net = room()
  const main = await mainHost(net)
  const a = await laptop(net)
  const team = (await ask(a.app, "/api/teams", { name: "Upgraded" })).json.team
  await lockTable(a.app, team.id, "dc")
  await lockTable(a.app, team.id, "oem", OVER_CAP)
  await settle(a)
  const u = UPGRADES.dc[1]
  assert.equal((await ask(a.app, "/api/architect/upgrade", { station: "dc", team: team.id, upgrade: u.id }, { pin: "wrong", station: "dc" })).status, 403, "the Solutions Architect PIN is checked on the linked computer, as ever")
  const added = await ask(a.app, "/api/architect/upgrade", { station: "dc", team: team.id, upgrade: u.id, by: "Sam Carter" }, { pin: ENV.LEADER_PIN, station: "dc" })
  assert.equal(added.status, 200)
  assert.deepEqual(a.app.getState().sync.queue.map((op) => ({ ...op, at: 0 })), [{ op: "upgrade", team: team.id, station: "dc", upgrade: u.id, by: "Sam Carter", at: 0 }])
  const before = net.calls.length
  await a.sync()
  const sent = net.calls.slice(before).find((c) => c.method === "POST")
  assert.equal(sent.headers["x-pin"], ENV.LEADER_PIN, "the PIN travels in the request's header, read when it is sent")
  assert.ok(!sent.body.includes(ENV.LEADER_PIN) && !sent.url.includes(ENV.LEADER_PIN), "never in the body or the address")
  const there = main.app.getState().teams[0]
  assert.deepEqual({ ...there.upgrades.dc, at: 0 }, { id: u.id, gain: u.gain, at: 0, by: "Sam Carter" })
  assert.match(main.app.getState().recent[0].text, /^Upgraded earned an upgrade at Datacenter & Power$/)
  assert.equal(a.info().pending, 0)

  /* The main host enforces its own rules: finished, in the zone, once. */
  const game = main.app.getState().id
  const sync = (ops, pin) => ask(main.app, "/api/sync", { game, ops }, { pin, ip: "198.51.100.7" })
  const rules = await sync([
    { op: "upgrade", team: team.id, station: "dc", upgrade: UPGRADES.dc[0].id },
    { op: "upgrade", team: team.id, station: "dc", upgrade: u.id },
    { op: "upgrade", team: team.id, station: "oem", upgrade: UPGRADES.oem[0].id },
    { op: "upgrade", team: team.id, station: "compute", upgrade: UPGRADES.compute[0].id },
    { op: "upgrade", team: team.id, station: "network", upgrade: "made-up" },
  ], ENV.LEADER_PIN)
  assert.deepEqual(rules.json.results.map((r) => [r.ok, r.error || ""]), [
    [false, "This team already has its upgrade at this table"],
    [true, ""],
    [false, "This table is not in the zone (over the CapEx cap), so it cannot be upgraded"],
    [false, "This team has not finished this table"],
    [false, "Pick one of this table's upgrades"],
  ])
  assert.deepEqual(Object.keys(main.app.getState().teams[0].upgrades), ["dc"])

  /* A forged upgrade: no PIN, or a wrong one. Refused, counted as a failed PIN (once a request), and locked out like any other PIN route. */
  await lockTable(a.app, team.id, "compute")
  await settle(a)
  const forged = { op: "upgrade", team: team.id, station: "compute", upgrade: UPGRADES.compute[0].id }
  const version = main.app.getState().version
  const none = await sync([forged, forged])
  assert.deepEqual(none.json.results, [{ ok: false, error: "The main host did not accept this computer's Solutions Architect PIN", kind: "pin" }, { ok: false, error: "The main host did not accept this computer's Solutions Architect PIN", kind: "pin" }])
  for (let i = 0; i < 9; i++) assert.equal((await sync([forged], `guess-${i}`)).json.results[0].kind, "pin")
  const locked = await sync([{ op: "lock", team: team.id, station: "network", key: "link", value: "redundant" }, forged], ENV.LEADER_PIN)
  assert.deepEqual(locked.json.results, [{ ok: true }], "after ten failed attempts from one address upgrades wait, even with the right PIN; ordinary changes do not")
  assert.match(locked.json.later, /Too many failed PIN attempts/)
  assert.equal((await ask(main.app, "/api/login", { pin: ENV.HOST_PIN }, { ip: "198.51.100.7" })).status, 429, "the same lock-out as the PIN screens")
  assert.equal(main.app.getState().version, version + 1)
  assert.equal(main.app.getState().teams[0].upgrades.compute, undefined)

  /* No PIN anywhere it could be read back: the saved games, the queues, the state, the launcher's lines. */
  const everything = [await readFile(join(a.dir, "state.json"), "utf8"), await readFile(join(main.dir, "state.json"), "utf8"), JSON.stringify(await stateOf(a.app)), JSON.stringify(await stateOf(main.app)), a.lines.join("\n"), JSON.stringify(rules.json), JSON.stringify(none.json)].join("\n")
  for (const pin of [...Object.values(ENV), ...Object.values(DEFAULT_PINS)]) assert.ok(!everything.toLowerCase().includes(pin.toLowerCase()), "no PIN in a saved game, a queue, an answer or a log line")
})

test("a main host with its own PINs needs the linked computers started with the same ones: otherwise the upgrade is undone here, the screen says why, and no more failed PINs are sent", async () => {
  const net = room()
  const main = await mainHost(net, { env: { HOST_PIN: "other-host", LEADER_PIN: "other-sa", RACE_PIN: "other-race" } })
  const a = await laptop(net)
  const team = (await ask(a.app, "/api/teams", { name: "Mismatch" })).json.team
  await lockTable(a.app, team.id, "dc")
  await lockTable(a.app, team.id, "compute")
  await settle(a)
  const add = (station) => ask(a.app, "/api/architect/upgrade", { station, team: team.id, upgrade: UPGRADES[station][0].id }, { pin: ENV.LEADER_PIN, station })
  assert.equal((await add("dc")).status, 200, "the linked computer's own PIN was right, so it is shown at once")
  assert.ok(a.app.getState().teams[0].upgrades.dc)
  await settle(a)
  const onA = await stateOf(a.app)
  assert.equal(onA.teams[0].upgrades.dc, undefined, "the main host refused it, so it is undone here")
  assert.equal(main.app.getState().teams[0].upgrades.dc, undefined)
  assert.deepEqual(onA.link.notes.map((n) => n.text), ["The upgrade was not added: the main host did not accept this computer's Solutions Architect PIN. Add the upgrade on the main host, or start this computer with the main host's PINs."])
  assert.equal(onA.link.pinRefused, true)
  const next = await add("compute")
  assert.equal(next.status, 409, "from then on it is refused here at once")
  assert.match(next.json.error, /did not accept this computer's Solutions Architect PIN/)
  const posts = net.calls.filter((c) => c.method === "POST" && c.headers["x-pin"]).length
  await settle(a)
  assert.equal(net.calls.filter((c) => c.method === "POST" && c.headers["x-pin"]).length, posts, "so an honest computer costs the main host one failed attempt, not ten")
  assert.equal((await ask(main.app, "/api/login", { pin: "other-host" }, { ip: a.address })).status, 200, "and nobody is locked out")
  assert.ok(!JSON.stringify(onA).includes("other-sa") && !JSON.stringify(onA).includes(ENV.LEADER_PIN))
})

test("entering the race on a linked computer reaches the main host; choices are then refused everywhere; the race is run on the main host and its result comes back", async () => {
  const net = room()
  const main = await mainHost(net)
  const a = await laptop(net, { address: "10.0.0.11" })
  const b = await laptop(net, { address: "10.0.0.12" })
  const team = (await ask(a.app, "/api/teams", { name: "Racer" })).json.team
  const other = (await ask(b.app, "/api/teams", { name: "Other" })).json.team
  assert.equal((await ask(a.app, `/api/teams/${team.id}/enter`, {})).status, 409, "a finished table first, as ever")
  await lockTable(a.app, team.id, "compute")
  const entered = await ask(a.app, `/api/teams/${team.id}/enter`, {})
  assert.equal(entered.status, 200)
  await settle(a, b)
  assert.equal(main.app.getState().teams.find((t) => t.id === team.id).entered.by, "team")
  for (const app of [a.app, b.app, main.app]) {
    const refused = await ask(app, `/api/teams/${team.id}/choices`, { station: "dc", choices: { location: "colo" } })
    assert.equal(refused.status, 409)
    assert.match(refused.json.error, /Your car is on the grid: it is locked/)
  }
  assert.equal((await ask(b.app, `/api/teams/${other.id}/choices`, { station: "dc", choices: { location: "colo" } })).status, 200, "another team plays on")
  /* The main host refuses a stale choice for an entered team however it arrives. */
  const late = await ask(main.app, "/api/sync", { game: main.app.getState().id, ops: [{ op: "lock", team: team.id, station: "oem", key: "vendor", value: "tier1" }, { op: "enter", team: other.id }] })
  assert.deepEqual(late.json.results, [{ ok: false, error: "Your car is on the grid: it is locked" }, { ok: false, error: "Finish at least one table before entering the race" }])

  /* The host starts the race on the main host: the grid and the lights reach the linked computers; nothing can change any more. */
  await settle(b)
  assert.equal((await hostDo(main.app, "/api/host/race")).status, 200)
  await settle(a, b)
  const onA = await stateOf(a.app)
  assert.equal(phaseOf(onA), "race")
  assert.deepEqual(onA.race.grid.map((g) => g.id), main.app.getState().race.grid.map((g) => g.id))
  assert.deepEqual(onA.teams.map((t) => t.entered?.by).sort(), ["host", "team"])
  assert.equal((await ask(a.app, "/api/teams", { name: "Latecomer" })).status, 409)
  assert.match((await ask(b.app, `/api/teams/${other.id}/choices`, { station: "dc", choices: { cooling: "liquid" } })).json.error, /The race has started/)
  assert.deepEqual({ ...(await ask(a.app, "/api/race/live")).json, now: 0 }, { now: 0, on: true, done: false, elsewhere: MAIN }, "the live race is on the main host: a linked computer says where")

  /* The race classifies on the main host (here: the clock moved on); the linked computers get the result and the readouts, and never classify by themselves. */
  a.app.getState().race.startsAt -= 400_000
  assert.equal((await stateOf(a.app)).race.result, null, "a linked computer never classifies the race itself")
  main.app.getState().race.startsAt -= 400_000
  for (let i = 0; i < 4; i++) await stateOf(main.app)
  assert.ok(main.app.getState().race.result)
  await hostDo(main.app, "/api/host/readout")
  await settle(a, b)
  const done = await stateOf(b.app)
  assert.equal(phaseOf(done), "readout")
  assert.deepEqual(done.race.result.classification.map((r) => [r.id, r.position, r.time]), main.app.getState().race.result.classification.map((r) => [r.id, r.position, r.time]))

  /* Clear the race on the main host: the grid is released everywhere. */
  await hostDo(main.app, "/api/host/unrace")
  await settle(a, b)
  assert.deepEqual([(await stateOf(a.app)).race, (await stateOf(a.app)).teams.map((t) => t.entered)], [null, [null, null]])
  assert.equal((await ask(a.app, `/api/teams/${team.id}/choices`, { station: "dc", choices: { location: "colo" } })).status, 200)
})

test("malformed, oversized and hostile sync requests are refused whole and change nothing; a made-up score is ignored", async () => {
  const net = room()
  const main = await mainHost(net)
  const team = (await ask(main.app, "/api/teams", { name: "Honest" })).json.team
  assert.equal(team.id, "t1", "a cloud host numbers the teams made on it")
  await lockTable(main.app, team.id, "dc", { location: "colo", cooling: "liquid" })
  const game = main.app.getState().id
  const before = JSON.stringify(main.app.getState())
  const lock = { op: "lock", team: "t1", station: "dc", key: "power", value: "cap85" }
  const bad = [
    "", "[]", "null", '"sync"', "{", '{"ops":[]}', JSON.stringify({ game, ops: "all" }), JSON.stringify({ game: 5, ops: [] }), JSON.stringify({ game: "g".repeat(65), ops: [] }),
    JSON.stringify({ game, ops: Array.from({ length: SYNC_BATCH + 1 }, () => lock) }),
    ...[
      null, "lock", 7, [], {}, { op: "delete", team: "t1" }, { op: "reset" }, { op: "rename", team: "t1", name: "Mine" }, { op: "score", team: "t1", seconds: 9 },
      { op: "team", ref: "../../etc", name: "X" }, { op: "team", ref: "T1", name: "X" }, { op: "team", ref: "x1234567" }, { op: "team", ref: "x1234567", name: "n".repeat(201) }, { op: "team", ref: "x12345678", name: "X" },
      { op: "lock", team: "t1", station: "ai", key: "power", value: "cap85" }, { op: "lock", team: "t1", station: "dc", key: "k".repeat(25), value: "cap85" }, { op: "lock", team: "t1", station: "dc", key: "power", value: { $ne: 1 } }, { op: "lock", team: "__proto__", station: "dc", key: "power", value: "cap85" },
      { op: "enter" }, { op: "upgrade", team: "t1", station: "dc" }, { op: "upgrade", team: "t1", station: "nowhere", upgrade: "warmwater" },
    ].map((op) => JSON.stringify({ game, ops: [lock, op] })),
  ]
  for (const body of bad) {
    const res = await ask(main.app, "/api/sync", body)
    assert.equal(res.status, 400, body.slice(0, 80))
    assert.equal(JSON.stringify(main.app.getState()), before, `nothing changed after ${body.slice(0, 60)}`)
  }
  const huge = await ask(main.app, "/api/sync", JSON.stringify({ game, ops: [{ op: "team", ref: "x1234567", name: "x".repeat(70_000) }] }))
  assert.equal(huge.status, 413, "a request larger than the server reads at all")
  assert.equal(JSON.stringify(main.app.getState()), before)
  assert.equal((await ask(main.app, "/api/sync")).status, 404, "there is nothing to read at that address")

  /* Well-formed but not allowed: each is refused with the public route's own reason, and the rest of the batch still applies. */
  const mixed = await ask(main.app, "/api/sync", { game, ops: [
    { op: "lock", team: "t1", station: "dc", key: "cooling", value: "air" },
    { op: "lock", team: "t1", station: "dc", key: "vendor", value: "tier1" },
    { op: "lock", team: "t1", station: "dc", key: "power", value: "warp" },
    { op: "lock", team: "t9", station: "dc", key: "power", value: "cap85" },
    { op: "team", ref: "x1234567", name: "   " },
    { op: "team", ref: "x1234567", name: "n".repeat(33) },
    { op: "team", ref: "t7", name: "Numbered" },
    { op: "team", ref: "x7654321", name: " hONEST " },
    lock,
    { op: "lock", team: "t1", station: "dc", key: "power", value: "boost" },
  ] })
  assert.deepEqual(mixed.json.results.map((r) => (r.ok ? r.team || "ok" : r.error)), [
    "That choice is locked: one tap decides it", "That is not a setting on this table", "That is not a setting on this table", "No such team",
    "Type a team name first", "Team names are 32 characters or fewer", "That team is not part of this game", "t1", "ok", "This table is finished: its three choices are final",
  ])
  const there = main.app.getState()
  assert.deepEqual(there.teams.map((t) => [t.id, t.name]), [["t1", "Honest"]])
  assert.deepEqual(there.teams[0].choices, { location: "colo", cooling: "liquid", power: "cap85" })

  /* A made-up score: extra fields on a change, or a whole made-up result, are never read. The main host works the figures out itself. */
  const real = boardFor("dc", there.teams[0].choices, "standard")
  const liar = await ask(main.app, "/api/sync", { game, ops: [{ op: "lock", team: "t1", station: "compute", key: "size", value: "small", seconds: 9.99, fit: 100, finished: { compute: { seconds: 9.99, fit: 100, inZone: true } } }], teams: [{ id: "t1", finished: { dc: { seconds: 9.99 } }, upgrades: { dc: { id: "warmwater", gain: 50 } } }], state: { teams: [] }, seconds: 9.99 })
  assert.deepEqual(liar.json.results, [{ ok: true }])
  const after = main.app.getState().teams[0]
  assert.deepEqual({ ...after.finished.dc, at: 0 }, { at: 0, fit: real.fit, seconds: real.seconds, status: real.status, inZone: real.inZone }, "the finished table holds the main host's own figures")
  assert.deepEqual([after.finished.compute, after.upgrades], [undefined, {}], "one dial locked: nothing finished, nothing upgraded")
  assert.equal(teamSeconds(after), real.seconds)
  assert.ok(!JSON.stringify(main.app.getState()).includes("9.99"))

  /* What comes down is not believed either: a linked computer works the figures out again from the choices. */
  const a = await laptop(net)
  const out = a.app.link.outbox()
  const answer = (await ask(main.app, "/api/state")).json
  answer.teams[0].finished.dc = { at: 1, fit: 100, seconds: 9.99, status: "zone", inZone: true }
  answer.teams[0].upgrades.dc = { id: "warmwater", gain: 50, at: 1, by: "Nobody" }
  answer.teams[0].choices.storage = "made-up"
  answer.pins = { host: "leak" }
  assert.equal(a.app.link.absorb(out, answer), true)
  const mine = a.app.getState()
  assert.equal(mine.teams[0].finished.dc.seconds, real.seconds)
  assert.equal(mine.teams[0].upgrades.dc.gain, UPGRADES.dc.find((u) => u.id === "warmwater").gain, "an upgrade is worth what the catalogue says")
  assert.deepEqual([mine.teams[0].choices.storage, mine.pins], [undefined, undefined])
  for (const junk of [null, "state", { id: 5 }, { id: "g", version: 1 }, { id: "g", version: 1, teams: "none" }]) {
    a.app.link.absorb(a.app.link.outbox(), (await ask(main.app, "/api/state")).json)
    assert.equal(a.info().status, "ok")
    a.app.link.absorb(a.app.link.outbox(), junk)
    assert.deepEqual([a.info().status, a.info().detail], ["wrong", "notpodium"], "an answer that is not a game changes the link's status, nothing else")
  }
  assert.equal(a.app.getState().teams.length, 1)
})

test("limits: sync never trips the per-address team limit or the PIN lock-out for an honest room, and gives a dishonest computer nothing a browser does not have", async () => {
  const net = room()
  const main = await mainHost(net)
  const game = () => main.app.getState().id
  /* A whole room behind one address: ten teams from four computers, entered, upgraded. Nothing is refused or told to wait. */
  const laptops = []
  for (let i = 0; i < 4; i++) laptops.push(await laptop(net, { address: "203.0.113.9" }))
  for (let i = 0; i < MAX_TEAMS; i++) {
    const on = laptops[i % 4]
    const team = (await ask(on.app, "/api/teams", { name: `Room ${i + 1}` })).json.team
    await lockTable(on.app, team.id, "dc")
    await ask(on.app, "/api/architect/upgrade", { station: "dc", team: team.id, upgrade: UPGRADES.dc[0].id }, { pin: ENV.LEADER_PIN, station: "dc" })
    await ask(on.app, `/api/teams/${team.id}/enter`, {})
  }
  await settle(...laptops)
  const there = main.app.getState()
  assert.equal(there.teams.length, MAX_TEAMS)
  assert.ok(there.teams.every((t) => t.finished.dc && t.upgrades.dc && t.entered))
  for (const one of laptops) assert.deepEqual([one.info().status, one.info().pending, one.info().later, one.info().notes.length], ["ok", 0, "", 0])
  assert.equal((await ask(main.app, "/api/login", { pin: ENV.HOST_PIN }, { ip: "203.0.113.9" })).status, 200)

  /* A dishonest computer: new teams through sync count against the same per-address limit as the public route (30 in ten minutes). */
  await hostDo(main.app, "/api/host/reset")
  const ip = "198.51.100.66"
  let made = 0
  let waiting = ""
  for (let i = 0; i < 40 && !waiting; i++) {
    const res = await ask(main.app, "/api/sync", { game: game(), ops: [{ op: "team", ref: `xflood${String(i).padStart(2, "0")}`, name: `Flood ${i}` }] }, { ip })
    if (res.json.later) waiting = res.json.later
    else if (res.json.results[0].ok) {
      made += 1
      await hostDo(main.app, "/api/host/team", { team: `xflood${String(i).padStart(2, "0")}`, action: "remove" })
    }
  }
  assert.equal(made, 30)
  assert.match(waiting, /Too many new teams from one address/)
  assert.equal((await ask(main.app, "/api/teams", { name: "By Browser" }, { ip })).status, 429, "the public route is limited from that address too: it is one limit")
  assert.equal((await ask(main.app, "/api/teams", { name: "Elsewhere" }, { ip: "198.51.100.67" })).status, 201)
  /* A change that has to wait is kept and sent again; the rest of the batch waits behind it, in order. */
  const a = await laptop(net, { address: ip })
  await settle(a)
  const held = (await ask(a.app, "/api/teams", { name: "Held" })).json.team
  await ask(a.app, `/api/teams/${held.id}/choices`, { station: "dc", choices: { location: "colo" } })
  await a.sync()
  assert.deepEqual([a.info().status, a.info().pending], ["ok", 2])
  assert.match(a.info().later, /Too many new teams from one address/)
  assert.equal(linkWords(a.info()).text, "Linked: 2 changes waiting to reach the main host")
  assert.equal(a.app.link.outbox().ops, undefined, "while told to wait it only asks whether anything is new")
  assert.ok((await stateOf(a.app)).teams.some((t) => t.id === held.id), "the team is still there on its own computer")

  /* The queue on a linked computer is bounded: past the limit, new changes are refused here rather than lost later. */
  const full = await laptop(net)
  await settle(full)
  net.down.add(MAIN)
  full.app.getState().sync.queue = Array.from({ length: SYNC_QUEUE_MAX }, () => ({ op: "enter", team: "xnobody1", at: 1 }))
  const refused = await ask(full.app, "/api/teams", { name: "One Too Many" })
  assert.equal(refused.status, 503)
  assert.match(refused.json.error, /Too many changes on this computer are waiting for the main host/)
  assert.equal(full.app.getState().teams.some((t) => t.name === "One Too Many"), false)
  assert.equal(migrateState({ teams: [], sync: { queue: Array.from({ length: SYNC_QUEUE_MAX + 50 }, () => ({ op: "enter", team: "xnobody1" })) } }).sync.queue.length, SYNC_QUEUE_MAX, "and a saved queue is cut to the same length on loading")
})

test("a computer that held teams before it was ever linked sends them when it is; numbered ids from an older save are made unique first", async () => {
  const net = room()
  const main = await mainHost(net)
  const onMain = (await ask(main.app, "/api/teams", { name: "On The Main Host" })).json.team
  assert.equal(onMain.id, "t1")
  /* A save from before linked games: two teams numbered t1 and t2, one with a finished table and an upgrade. */
  const dir = await tempDir()
  const old = createApp({ dataDir: dir, env: ENV })
  const one = (await ask(old, "/api/teams", { name: "Early Bird" })).json.team
  const two = (await ask(old, "/api/teams", { name: "on the main host" })).json.team
  await lockTable(old, one.id, "compute")
  await ask(old, "/api/architect/upgrade", { station: "compute", team: one.id, upgrade: UPGRADES.compute[0].id }, { pin: ENV.LEADER_PIN, station: "compute" })
  await ask(old, `/api/teams/${one.id}/enter`, {})
  await ask(old, `/api/teams/${two.id}/choices`, { station: "dc", choices: { cooling: "liquid" } })
  assert.deepEqual([one.id, two.id], ["t1", "t2"])
  const a = await laptop(net, { dir })
  const idBefore = a.app.getState().id
  assert.equal(a.info().pending, 8, "everything it holds is waiting: two teams, four locks, an upgrade and an entry")
  await settle(a)
  const there = main.app.getState()
  assert.deepEqual(there.teams.map((t) => t.name), ["On The Main Host", "Early Bird"], "the same name is the same team; the other is new")
  assert.equal(there.teams[0].choices.cooling, "liquid", "its choice went to the team already there")
  const early = there.teams[1]
  assert.match(early.id, /^x[a-z0-9]{7}$/, "the numbered id was replaced: t1 on the main host is another team")
  assert.ok(early.finished.compute && early.upgrades.compute && early.entered)
  const mine = await stateOf(a.app)
  assert.deepEqual(mine.teams.map((t) => [t.id, t.name]), there.teams.map((t) => [t.id, t.name]))
  assert.notEqual(mine.id, idBefore, "browsers on it choose their team again, so none mistakes the main host's t1 for its own")
  assert.equal(mine.link.pending, 0)
})

test("a linked computer that is made the main host keeps the game: the others carry on with it, their waiting changes included", async () => {
  const net = room()
  const main = await mainHost(net)
  const a = await laptop(net, { address: "10.0.0.11", host: "" })
  const b = await laptop(net, { address: "10.0.0.12", host: "" })
  for (const one of [a, b]) await hostDo(one.app, "/api/host/link", { host: MAIN })
  const team = (await ask(a.app, "/api/teams", { name: "Carried" })).json.team
  await lockTable(a.app, team.id, "compute")
  await settle(a, b)
  /* The main host is lost for good. The second computer has a choice waiting. */
  net.down.add(MAIN)
  await ask(b.app, `/api/teams/${team.id}/choices`, { station: "dc", choices: { location: "colo" } })
  await b.sync()
  assert.deepEqual([b.info().status, b.info().pending], ["down", 1])
  /* The first computer is unlinked: it keeps everything and is its own host. The second is pointed at it. */
  const NEW = "http://192.168.1.20:8080"
  await hostDo(a.app, "/api/host/link", { host: "" })
  net.hosts.set(NEW, (request, from) => respond(a.app.handle, request, { remoteAddress: from }))
  assert.equal((await hostDo(a.app, "/api/host/timer", { action: "start", minutes: 10 })).status, 200)
  await hostDo(b.app, "/api/host/link", { host: NEW })
  const idOnB = b.app.getState().id
  await settle(b)
  assert.deepEqual([b.info().status, b.info().pending, b.info().host], ["ok", 0, NEW])
  assert.equal(b.app.getState().id, idOnB, "the same game: nobody on the second computer has to choose their team again")
  assert.deepEqual(a.app.getState().teams[0].choices, { ...pick("compute"), location: "colo" }, "and its waiting choice reached the new main host")
  assert.equal(phaseOf(await stateOf(b.app)), "play")
  assert.deepEqual([a.info().status, a.info().heard], ["off", 1], "the new main host's own screens say that it is one")
  assert.equal(linkWords(a.info()).text, "Main host: 1 linked computer sends its results here")
  assert.equal(linkWords({ host: "", status: "off", heard: 4 }).text, "Main host: 4 linked computers send their results here")
  /* A computer still holding some other game is not so lucky: it adopts, and uploads nothing. */
  const stranger = await laptop(net, { address: "10.0.0.13", host: "" })
  stranger.app.getState().sync.game = "some-other-game"
  await ask(stranger.app, "/api/teams", { name: "Stranger" })
  await hostDo(stranger.app, "/api/host/link", { host: NEW })
  await settle(stranger)
  assert.deepEqual(a.app.getState().teams.map((t) => t.name), ["Carried"])
  assert.deepEqual((await stateOf(stranger.app)).teams.map((t) => t.name), ["Carried"])
})

test("never silent: what the indicator and the launcher window say in each state, including a certificate that is not trusted and an address that is not a main host", async () => {
  const words = (link) => linkWords(link).text
  assert.equal(linkWords(null), null, "a game that cannot be linked (a cloud host) shows nothing")
  assert.equal(linkWords(undefined), null)
  assert.equal(words({ host: "", status: "off" }), "Not linked: results stay on this computer")
  assert.equal(words({ host: MAIN, status: "new", pending: 0 }), "Linking to the main host\u2026")
  assert.equal(words({ host: MAIN, status: "ok", pending: 0 }), "Linked to the main host: up to date")
  assert.equal(words({ host: MAIN, status: "ok", pending: 1 }), "Linked: 1 change waiting to reach the main host")
  assert.equal(words({ host: MAIN, status: "ok", pending: 12 }), "Linked: 12 changes waiting to reach the main host")
  assert.equal(words({ host: MAIN, status: "down", pending: 0 }), "Main host not reachable: playing on this computer, it will catch up")
  assert.equal(words({ host: MAIN, status: "down", pending: 3 }), "Main host not reachable: playing on this computer, 3 changes will catch up")
  assert.equal(words({ host: MAIN, status: "cert", pending: 3 }), "Main host's certificate not trusted here: playing on this computer")
  assert.equal(words({ host: MAIN, status: "wrong", detail: "notpodium", source: "main-host.txt" }), "Main host address is not a Podium main host: playing on this computer")
  assert.deepEqual(["off", "new", "ok", "down", "cert", "wrong"].map((status) => linkWords({ host: status === "off" ? "" : MAIN, status, pending: 0 }).tone), ["off", "waiting", "ok", "down", "bad", "bad"])
  assert.equal(linkWords({ host: MAIN, status: "ok", pending: 2 }).tone, "waiting")
  assert.equal(hostLabel("https://podium.example.workers.dev"), "podium.example.workers.dev")
  for (const link of [{ host: "", status: "off", problem: "main-host.txt: no" }, { host: MAIN, status: "cert", pending: 0 }, { host: MAIN, status: "wrong", detail: "old", source: "Host controls" }, { host: MAIN, status: "down", pending: 1 }]) assert.ok(linkWords(link).more.length > 20 && !/undefined|null/.test(linkWords(link).more))

  const net = room()
  await mainHost(net)
  /* A certificate this computer does not trust (an office network that re-signs HTTPS): its own plain message. */
  const cert = await laptop(net)
  const failWith = (code) => async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code } }) }
  for (const code of ["SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "DEPTH_ZERO_SELF_SIGNED_CERT", "CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID"]) {
    const one = await laptop(net, { host: MAIN })
    one.link.stop()
    const link = startLink(one.app, { fetch: failWith(code), auto: false, log: (line) => one.lines.push(line) })
    await link.cycle()
    assert.deepEqual([one.info().status, one.info().detail], ["cert", code])
    assert.match(one.lines.at(-1), /^Main host's certificate not trusted here: playing on this computer\. This computer's network inspects secure traffic .* Start Podium with start\.command or start\.bat/)
    assert.ok(!/insecure|verif.* off|disable/i.test(one.lines.at(-1)), "it never suggests turning the check off")
  }
  for (const code of ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "EAI_AGAIN"]) {
    const one = await laptop(net)
    one.link.stop()
    const link = startLink(one.app, { fetch: failWith(code), auto: false })
    await link.cycle()
    assert.deepEqual([one.info().status, one.info().detail], ["down", code])
  }
  await cert.sync()
  assert.equal(cert.info().status, "ok")
  assert.deepEqual(cert.lines, ["Linking to the main host\u2026 Looking for the main host (main.podium.test).", `Linked to the main host ${MAIN}: what is done on this computer goes there, and its game comes here.`], "one line when the state changes, not one for every tap")

  /* Addresses that answer, but not as a main host. */
  const answers = {
    "https://web.test": () => new Response("<html>hello</html>", { status: 200, headers: { "content-type": "text/html" } }),
    "https://moved.test": () => new Response("", { status: 301, headers: { location: "https://elsewhere.test/api/state" } }),
    "https://json.test": () => new Response('{"hello":"world"}', { status: 200 }),
    "https://missing.test": () => new Response('{"error":"Not found"}', { status: 404 }),
    "https://broken.test": () => new Response("oops", { status: 502 }),
    "https://big.test": () => new Response(JSON.stringify({ id: "g", version: 1, teams: [], filler: "x".repeat(600_000) }), { status: 200 }),
  }
  for (const [address, serve] of Object.entries(answers)) net.hosts.set(address, serve)
  const expected = { "https://web.test": ["wrong", "notpodium"], "https://moved.test": ["wrong", "redirect"], "https://json.test": ["wrong", "notpodium"], "https://missing.test": ["wrong", "notpodium"], "https://broken.test": ["down", "HTTP 502"], "https://big.test": ["wrong", "notpodium"] }
  for (const [address, status] of Object.entries(expected)) {
    const one = await laptop(net, { host: address })
    const team = (await ask(one.app, "/api/teams", { name: "Still Playing" })).json.team
    await one.sync()
    assert.deepEqual([one.info().status, one.info().detail], status, address)
    assert.equal((await ask(one.app, `/api/teams/${team.id}/choices`, { station: "dc", choices: { location: "colo" } })).status, 200, "play carries on here whatever the main host says")
    assert.ok(net.calls.filter((c) => c.url.startsWith("https://elsewhere.test")).length === 0, "a redirect is never followed")
  }
  /* Pointed at another linked computer, or at itself. */
  const linked = await laptop(net, { address: "10.0.0.21" })
  net.hosts.set("https://laptop.test", (request, from) => respond(linked.app.handle, request, { remoteAddress: from }))
  const chained = await laptop(net, { host: "https://laptop.test" })
  await chained.sync()
  assert.deepEqual([chained.info().status, chained.info().detail], ["wrong", "linked"])
  const self = await laptop(net, { host: "https://self.test" })
  net.hosts.set("https://self.test", (request, from) => respond(self.app.handle, request, { remoteAddress: from }))
  await self.sync()
  assert.deepEqual([self.info().status, self.info().detail], ["wrong", "self"])
  assert.match(linkWords(self.info()).more, /^That address is this computer itself\. The address is https:\/\/self\.test \(set by MAIN_HOST\)\./)
  /* An older Podium at the address: it has a game, but no /api/sync. */
  const older = await tempDir()
  const oldApp = createApp({ dataDir: older, env: ENV })
  net.hosts.set("https://old.test", (request, from) => (new URL(request.url).pathname === "/api/sync" ? new Response('{"error":"Not found"}', { status: 404 }) : respond(oldApp.handle, request, { remoteAddress: from })))
  const behind = await laptop(net, { host: "https://old.test" })
  await ask(behind.app, "/api/teams", { name: "Waiting" })
  await behind.sync()
  await behind.sync()
  assert.deepEqual([behind.info().status, behind.info().detail, behind.info().pending], ["wrong", "old", 1])
})

test("the link loop: at once when something is waiting, every two and a half seconds otherwise, slower on a quiet game, backing off when the main host does not answer", async () => {
  const net = room()
  const main = await mainHost(net)
  const dir = await tempDir()
  const app = createApp({ dataDir: dir, env: ENV, mainHost: MAIN })
  /* The loop's own clock, moved on by hand; it starts at the real time, as the main host's times are told against it. */
  let clock = Date.now()
  const timers = []
  const link = startLink(app, { fetch: net.fetchFrom("10.0.0.31"), pin: () => ENV.LEADER_PIN, now: () => clock, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length }, clearTimer: () => {} })
  /** Run the timer the loop set last, as if its time had passed; returns how long it had asked to wait. */
  const run = async () => {
    const next = timers.at(-1)
    clock += next.ms
    await next.fn()
    return next.ms
  }
  assert.equal(timers.at(-1).ms, 0, "it starts at once")
  await run()
  assert.equal(app.link.info().status, "ok")
  assert.equal(timers.at(-1).ms, POLL_MS)
  assert.equal(POLL_MS, 2500)
  await run()
  assert.equal(timers.at(-1).ms, POLL_MS, "nothing new: ask again in two and a half seconds")

  /* A tap here is sent at once, not at the next poll. */
  const before = net.calls.length
  const team = (await ask(app, "/api/teams", { name: "Kick" })).json.team
  assert.equal(timers.at(-1).ms, 0, "a change kicks the loop")
  await run()
  assert.equal(net.calls.length, before + 1)
  assert.equal(net.calls.at(-1).method, "POST")
  assert.deepEqual(main.app.getState().teams.map((t) => t.id), [team.id])
  assert.equal(timers.at(-1).ms, POLL_MS)

  /* More waiting than one request carries: the next goes straight after. */
  net.down.add(MAIN)
  await run()
  for (const station of ["network", "oem", "dc", "compute"]) await lockTable(app, team.id, station)
  for (let i = 0; i < 9; i++) await ask(app, "/api/teams", { name: `Burst ${i}` })
  for (const t of app.getState().teams.slice(1)) for (const station of ["network", "oem", "dc"]) await lockTable(app, t.id, station)
  assert.ok(app.link.info().pending > 2 * SYNC_BATCH)
  net.down.delete(MAIN)
  await run()
  assert.equal(JSON.parse(net.calls.at(-1).body).ops.length, SYNC_BATCH, "a request carries a bounded batch")
  assert.equal(timers.at(-1).ms, 0, "and the rest follows at once")
  let rounds = 0
  while (app.link.info().pending && rounds++ < 10) await run()
  assert.equal(main.app.getState().teams.length, MAX_TEAMS)
  assert.ok(main.app.getState().teams.every((t) => Object.keys(t.finished).length >= 3))
  assert.equal(timers.at(-1).ms, POLL_MS)

  /* The main host stops answering: 2.5 s, 5 s, 10 s, 20 s, and no more than that; play here is untouched. */
  net.down.add(MAIN)
  const waits = []
  for (let i = 0; i < 7; i++) {
    await run()
    waits.push(timers.at(-1).ms)
  }
  assert.deepEqual(waits, [2500, 5000, 10_000, 20_000, 20_000, 20_000, 20_000])
  net.down.delete(MAIN)
  await run()
  assert.deepEqual([app.link.info().status, timers.at(-1).ms], ["ok", POLL_MS], "and straight back when it answers")

  /* A quiet game is asked about less often, so computers left on overnight cost a hosted game next to nothing. */
  clock += 6 * 60_000
  await run()
  assert.equal(timers.at(-1).ms, 10_000, "nothing for five minutes: every ten seconds")
  clock += 30 * 60_000
  await run()
  assert.equal(timers.at(-1).ms, 30_000, "nothing for half an hour: every thirty seconds")
  await hostDo(main.app, "/api/host/timer", { action: "start", minutes: 20 })
  await run()
  assert.equal(timers.at(-1).ms, POLL_MS, "something changed on the main host: back to full speed")
  clock += 40 * 60_000
  await run()
  assert.equal(timers.at(-1).ms, 30_000)
  assert.equal((await ask(app, `/api/teams/${app.getState().teams[1].id}/choices`, { station: "compute", choices: { size: "medium" } })).status, 200)
  assert.equal(timers.at(-1).ms, 0, "and a tap here wakes it at once")

  link.stop()
  const count = timers.length
  await ask(app, "/api/host/link", { host: "" }, { pin: ENV.HOST_PIN })
  assert.equal(timers.length, count, "stopped: nothing more is scheduled")
})

test("the same flow with the main host as a cloud host runs it: behind the Fetch adapter, on a Durable Object's storage, surviving an eviction", async () => {
  const net = room()
  const map = new Map()
  const kv = { writes: 0, get: (key) => map.get(key), put: (key, value) => { kv.writes += 1; map.set(key, structuredClone(value)) }, delete: (key) => map.delete(key) }
  const cloudEnv = { ...ENV, MAIN_HOST: "https://loop.example", TRUST_PROXY: "none" }
  let cloud = createCloudGame(kv, cloudEnv)
  const address = "https://podium.example.workers.dev"
  net.hosts.set(address, (request, from) => cloud.fetch(new Request(request, { headers: { ...Object.fromEntries(request.headers), "cf-connecting-ip": from } })))
  const a = await laptop(net, { address: "203.0.113.20", host: address })
  const b = await laptop(net, { address: "203.0.113.20", host: address })
  assert.equal(cloud.app.link, null, "a cloud host can be a main host and never links to one, whatever is in its environment")

  const team = (await ask(a.app, "/api/teams", { name: "Cloud Nine" })).json.team
  await lockTable(a.app, team.id, "compute")
  const writes = kv.writes
  await settle(a, b)
  assert.equal(kv.writes, writes + 1, "four changes, one request, one write to storage")
  const stored = JSON.parse(kv.get(STATE_KEY))
  assert.deepEqual(stored.teams.map((t) => [t.id, t.name, Boolean(t.finished.compute)]), [[team.id, "Cloud Nine", true]])
  assert.deepEqual((await stateOf(b.app)).teams.map((t) => t.name), ["Cloud Nine"])

  /* The cloud host puts the game to sleep and wakes it: a new object on the same storage. The link carries on. */
  cloud = createCloudGame(kv, cloudEnv)
  await ask(b.app, "/api/architect/upgrade", { station: "compute", team: team.id, upgrade: UPGRADES.compute[0].id }, { pin: ENV.LEADER_PIN, station: "compute" })
  await ask(b.app, `/api/teams/${team.id}/enter`, {})
  const same = (await ask(b.app, "/api/teams", { name: "cloud nine" }))
  assert.equal(same.status, 409, "the same name on a computer that already has the team is refused there, as ever")
  await settle(b, a)
  const after = cloud.app.getState().teams[0]
  assert.ok(after.upgrades.compute && after.entered)
  assert.deepEqual((await stateOf(a.app)).teams[0].upgrades.compute.id, UPGRADES.compute[0].id)

  /* Removal and restart on the cloud host flow down, and the remembered removals survive an eviction too. */
  const other = (await ask(a.app, "/api/teams", { name: "Short Lived" })).json.team
  await settle(a, b)
  const hostCall = (path, body) => cloud.fetch(new Request(`${address}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-pin": ENV.HOST_PIN, "cf-connecting-ip": "203.0.113.50" }, body: JSON.stringify(body) }))
  assert.equal((await hostCall("/api/host/unrace", {})).status, 200)
  assert.equal((await hostCall("/api/host/team", { team: other.id, action: "remove" })).status, 200)
  cloud = createCloudGame(kv, cloudEnv)
  assert.deepEqual(cloud.app.getState().sync.gone, [other.id])
  const back = await (await cloud.fetch(new Request(`${address}/api/sync`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.20" }, body: JSON.stringify({ game: cloud.app.getState().id, ops: [{ op: "team", ref: other.id, name: "Short Lived" }] }) }))).json()
  assert.deepEqual(back.results, [{ ok: false, error: "The host removed this team" }])
  await settle(a, b)
  assert.deepEqual((await stateOf(b.app)).teams.map((t) => t.name), ["Cloud Nine"])
  assert.equal((await hostCall("/api/host/reset", {})).status, 200)
  await settle(a, b)
  assert.deepEqual([(await stateOf(a.app)).teams.length, (await stateOf(b.app)).teams.length], [0, 0])
  assert.ok(!map.get(STATE_KEY).includes(ENV.LEADER_PIN), "no PIN in the cloud host's storage")
})

test("the link loop cannot start on a cloud host: it lives in link.mjs, which only node server.mjs loads; createApp has no timer and makes no request", async () => {
  /* What a cloud host runs: the Worker, the game, the adapter and the store. (The other files in cloud/ are scripts run by hand.) */
  const runtime = ["worker.mjs", "game.mjs", "adapter.mjs", "store.mjs"]
  assert.deepEqual(readdirSync(new URL("cloud/", root)).filter((file) => file.endsWith(".mjs") && file !== "check.mjs").sort(), [...runtime].sort())
  for (const file of runtime) {
    const source = read(`cloud/${file}`)
    assert.ok(!/link\.mjs|startLink|MAIN_HOST|main-host|mainHost/.test(source), `cloud/${file} knows nothing of linking`)
  }
  const server = read("server.mjs")
  assert.ok(!/setInterval|setTimeout/.test(server), "the game server has no timers")
  const entry = server.slice(server.indexOf("if (isDirectRun()) {"))
  assert.match(entry, /import\(pathToFileURL\(join\(ROOT, "link\.mjs"\)\)\.href\)/, "loaded by address, only when the server is run directly: a bundler for a cloud host never sees it")
  assert.ok(!/import .* from "\.\/link\.mjs"/.test(server))
  /* The only outgoing request in the server itself is the launcher's "is Podium already running here?" check, inside the same block. */
  assert.equal((server.match(/\bfetch\(/g) || []).length, 1)
  assert.ok(entry.includes("fetch(`http://127.0.0.1:${port}/api/health`"))
  const loop = read("link.mjs")
  assert.ok(!/NODE_TLS_REJECT_UNAUTHORIZED|rejectUnauthorized|--insecure/.test(loop), "the loop never turns certificate checks off")
  assert.match(loop, /redirect: "manual"/)
  assert.ok(!/from "\.\/server\.mjs"|from "node:/.test(loop), "and needs nothing but fetch and a timer")

  /* A game built as a cloud host builds it, with a main host named in its environment and even in its saved game: nothing is asked, nothing is scheduled. */
  const realFetch = globalThis.fetch
  const realTimeout = globalThis.setTimeout
  const realInterval = globalThis.setInterval
  let asked = 0
  let scheduled = 0
  globalThis.fetch = async () => { asked += 1; throw new Error("no network on a cloud host test") }
  globalThis.setTimeout = (...args) => { scheduled += 1; return realTimeout(...args) }
  globalThis.setInterval = (...args) => { scheduled += 1; return realInterval(...args) }
  try {
    const map = new Map()
    const kv = { get: (key) => map.get(key), put: (key, value) => map.set(key, value), delete: (key) => map.delete(key) }
    map.set(STATE_KEY, JSON.stringify({ teams: [], sync: { host: "https://loop.example", via: "https://loop.example", game: "g", full: false, queue: [{ op: "enter", team: "xabcdefg" }] } }))
    const cloud = createCloudGame(kv, { ...ENV, MAIN_HOST: "https://loop.example" })
    const call = async (path, body) => (await cloud.fetch(new Request(`https://podium.example.workers.dev${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.5" }, body: body ? JSON.stringify(body) : undefined }))).json()
    const made = await call("/api/teams", { name: "Cloud Team" })
    assert.equal(made.team.id, "t1")
    await call(`/api/teams/t1/choices`, { station: "dc", choices: { location: "colo" } })
    const state = await call("/api/state")
    assert.ok(!("link" in state) && !("sync" in state))
    assert.equal(cloud.app.getState().sync.queue.length, 1, "it keeps no list of changes: the one in its saved game is left as it was")
    assert.equal((await call("/api/sync", { game: state.id, ops: [{ op: "lock", team: "t1", station: "dc", key: "cooling", value: "liquid" }] })).results[0].ok, true, "and it is a main host all the same")
    assert.deepEqual([asked, scheduled], [0, 0])
  } finally {
    globalThis.fetch = realFetch
    globalThis.setTimeout = realTimeout
    globalThis.setInterval = realInterval
  }
})

test("standalone is unchanged: a game that is not linked asks nobody anything, keeps no queue, and plays exactly as before", async () => {
  const net = room()
  const dir = await tempDir()
  const plain = createApp({ dataDir: dir, env: ENV })
  const solo = await laptop(net, { host: "" })
  for (const app of [plain, solo.app]) {
    const team = (await ask(app, "/api/teams", { name: "Solo" })).json.team
    assert.match(team.id, app === plain ? /^t1$/ : /^x[a-z0-9]{7}$/, "a game that cannot be linked numbers its teams, as before; one that can gives them an id that is unique everywhere")
    assert.equal((await lockTable(app, team.id, "compute")).json.finished.inZone, true)
    assert.equal((await ask(app, "/api/architect/upgrade", { station: "compute", team: team.id, upgrade: UPGRADES.compute[0].id }, { pin: ENV.LEADER_PIN, station: "compute" })).status, 200)
    assert.equal((await ask(app, `/api/teams/${team.id}/enter`, {})).status, 200)
    assert.equal((await ask(app, `/api/teams/${team.id}/seat`, { action: "claim" })).status, 200)
    assert.equal((await hostDo(app, "/api/host/race")).status, 200)
    assert.deepEqual((await ask(app, "/api/race/live")).json.cars.map((c) => (c.id === team.id ? "team" : c.id)), ["team", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10", "n11"], "it runs its own race, with its own computer cars")
    assert.equal((await hostDo(app, "/api/host/unrace")).status, 200)
    assert.equal((await hostDo(app, "/api/host/reset")).status, 200)
    assert.deepEqual(app.getState().sync, { host: "", via: "", game: null, full: true, queue: [], moved: {}, notes: [], refs: {}, gone: [] })
  }
  await solo.sync()
  assert.equal(net.calls.length, 0, "and a game that is not linked never asks anyone anything")
  assert.deepEqual((await stateOf(solo.app)).link, { host: "", source: "", editable: true, problem: "", game: null, status: "off", heard: 0 })
  /* An address in main-host.txt that cannot be used is said, not guessed at. */
  const typo = await laptop(net, { host: { host: "", source: "main-host.txt", error: "Type the main host's whole address" } })
  assert.deepEqual([typo.info().status, typo.info().problem], ["off", "main-host.txt: Type the main host's whole address"])
  assert.match(linkWords(typo.info()).more, /The main host address could not be used \(main-host\.txt: /)
  /* A saved game from before linked games loads with the link bookkeeping empty, and a damaged one is cleaned. */
  assert.deepEqual(migrateState({ teams: [] }).sync, { host: "", via: "", game: null, full: true, queue: [], moved: {}, notes: [], refs: {}, gone: [] })
  const cleaned = migrateState({ teams: [], sync: { host: "javascript:alert(1)", via: 7, game: { $gt: "" }, full: "yes", queue: [{ op: "team", ref: "x1234567", name: "Kept" }, { op: "drop table" }, null, { op: "lock", team: "x1234567", station: "dc", key: "cooling", value: "liquid", pin: "secret" }], moved: { x1234567: "t1", "bad key": "t2", t3: "../x" }, notes: [{ at: 5, team: "t1", name: "N", text: "kept" }, { text: 7 }, "junk"], refs: [], gone: ["t4", "NOT AN ID", 9], pins: { host: "x" } } }).sync
  assert.deepEqual(cleaned, { host: "", via: "", game: null, full: true, queue: [{ op: "team", ref: "x1234567", name: "Kept" }, { op: "lock", team: "x1234567", station: "dc", key: "cooling", value: "liquid", at: 0 }], moved: { x1234567: "t1" }, notes: [{ at: 5, team: "t1", name: "N", text: "kept" }], refs: {}, gone: ["t4"] })
})
