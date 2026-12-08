/**
 * Podium game server: serves the iPad app and keeps one shared game state.
 * No dependencies. `node server.mjs` (localhost) or `node server.mjs --lan` (every iPad on the Wi-Fi).
 *
 * Env: PORT (8080), HOST_PIN, LEADER_PIN (the Solutions Architect PIN), RACE_PIN, DATA_DIR (./data),
 * MAIN_HOST (the address of the main host this computer's game is linked to; or main-host.txt).
 * On a cloud host (HOSTING.md): HOST (the address to listen on, 0.0.0.0 in a container) and
 * TRUST_PROXY (which proxy to believe about a visitor's address: cloudflare, render, fly, xff or none).
 * Every PIN defaults to the one event PIN in DEFAULT_PINS below. PIN values are never logged, never
 * sent to a client and never written to the saved game.
 *
 * The game needs no setup: it is open for play the moment the server runs. Teams add themselves on
 * a table iPad; the timer is optional and, like the race and every other host control, needs the PIN.
 *
 * Importing this file starts nothing and touches no disk: `createApp` builds the game, and only
 * running it directly (`node server.mjs`) opens a port. A cloud host imports `createApp`, passes its
 * own `store` and calls `handle` itself (cloud/worker.mjs).
 *
 * Linked games (README, "Linked games"): several computers each run the game, and one of them (or the
 * cloud host) is the main host the event is run from. `POST /api/sync` is the main host's side.
 * The linked computer's side is `app.link`, driven by the loop in link.mjs, which only
 * `node server.mjs` starts: nothing in `createApp` uses a timer or the network.
 */
import { readFile, stat } from "node:fs/promises"
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs"
import { join, normalize, extname, dirname, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Buffer } from "node:buffer"
import { isIP } from "node:net"
import { randomUUID, randomBytes, timingSafeEqual, createHash } from "node:crypto"
import { STATIONS, TEAM_COLORS, SESSION, BUDGET_LEVELS, DEFAULT_BUDGET, MAX_TEAMS, TEAM_NAME_MAX, RECENT_MAX, budgetFor, validChoice, decision, upgrade } from "./public/js/catalog.js"
import { boardFor, lockedDials, isFinished, finishedStations } from "./public/js/model.js"
import { buildGrid, timelineFor, carAt, reportProblem, raceOver, classify, START_LEAD_MS, DROP_S, GRID_SIZE, COMPUTER_MIN } from "./public/js/raceday.js"
import { RACE_M as RACE_DISTANCE } from "./public/js/physics.js"
import { phaseOf, playOpen } from "./public/js/session.js"

/* On a cloud host that bundles this file (a Cloudflare Worker) there is no folder to stand in: nothing below is read from disk there. */
const ROOT = String(import.meta.url || "").startsWith("file:") ? dirname(fileURLToPath(import.meta.url)) : "."
const PUBLIC = join(ROOT, "public")
const MAX_BODY = 64 * 1024
const STATION_IDS = STATIONS.map((s) => s.id)

/** One PIN for the host, the Solutions Architects and the race password. Override with HOST_PIN, LEADER_PIN, RACE_PIN. */
export const DEFAULT_PINS = { host: "SKO27", leader: "SKO27", race: "SKO27" }
export const PIN_NAMES = { host: "HOST_PIN", leader: "LEADER_PIN", race: "RACE_PIN" }
/**
 * The PINs in force: the environment, then the defaults. Nothing else (in particular nothing in the
 * saved game) can set a PIN. Values are never logged: only which names came from the environment.
 */
export const resolvePins = (env = process.env) => Object.fromEntries(Object.entries(PIN_NAMES).map(([key, name]) => [key, String(env[name] || DEFAULT_PINS[key])]))
export const pinSummary = (env = process.env) => Object.entries(PIN_NAMES).map(([key, name]) => `${name} (${env[name] ? "from the environment" : "default"})`).join(", ")
const PIN_FAILURE_LIMIT = 10
const PIN_FAILURE_WINDOW_MS = 5 * 60_000
/** Teams join without a PIN, so one address may only add so many (the ten-team limit is the main guard). */
const TEAM_CREATE_LIMIT = 30
const TEAM_CREATE_WINDOW_MS = 10 * 60_000
/** Entering the race and taking or leaving a driver's seat need no PIN either: one address gets this many a minute. */
const GRID_ACTION_LIMIT = 60
const GRID_ACTION_WINDOW_MS = 60_000
/** A driver's browser reports a few times a second; anything closer together than this is not looked at. */
const REPORT_MIN_GAP_MS = 60
/** How many cars' autopilot runs may be worked out while answering one request (each takes about a millisecond). */
const LINES_PER_REQUEST = 2
/** Linked games: the most changes one sync request may carry, and the most a linked computer keeps waiting. */
export const SYNC_BATCH = 40
export const SYNC_QUEUE_MAX = 400
const SYNC_NOTES_MAX = 12
const SYNC_REFS_MAX = 100
const MAIN_HOST_MAX = 200

/** The request header that carries the visitor's address behind each proxy TRUST_PROXY can name. */
const PROXY_HEADERS = { cloudflare: "cf-connecting-ip", render: "cf-connecting-ip", fly: "fly-client-ip", xff: "x-forwarded-for" }
const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/
/**
 * Which proxy to believe about a visitor's address, from TRUST_PROXY: "cloudflare", "render", "fly" or
 * "xff". Unset is "tunnel" (the laptop: only the Cloudflare tunnel running on this same machine is
 * believed). Anything else, a typo included, is "none", so a mistake can never open the header to forgery.
 */
export function proxyTrust(env = process.env) {
  const value = String(env.TRUST_PROXY || "").trim().toLowerCase()
  if (!value) return "tunnel"
  return Object.hasOwn(PROXY_HEADERS, value) ? value : "none"
}
/**
 * The address a request is rate limited under. Anyone can type a forwarded-address header, so one is
 * believed only when TRUST_PROXY names the proxy in front of the server; otherwise the address is the
 * socket's own. In "tunnel" mode CF-Connecting-IP counts only on a connection from this machine, which
 * is how the tunnel arrives. Of a list, the last entry counts: the one the nearest proxy wrote.
 */
export function clientAddress(req, trust = "tunnel") {
  const socket = String(req.socket?.remoteAddress || "unknown")
  const header = trust === "tunnel" ? (LOOPBACK.test(socket) ? PROXY_HEADERS.cloudflare : null) : Object.hasOwn(PROXY_HEADERS, trust) ? PROXY_HEADERS[trust] : null
  const forwarded = header ? String(req.headers[header] || "").split(",").pop().trim() : ""
  return (forwarded || socket).slice(0, 128)
}
/** One log line saying where visitor addresses come from. */
export function proxySummary(env = process.env) {
  const trust = proxyTrust(env)
  if (trust === "tunnel") return "the connecting address, or CF-Connecting-IP from this machine's tunnel (TRUST_PROXY is not set)"
  if (trust === "none") return "the connecting address (TRUST_PROXY names no proxy: cloudflare, render, fly or xff)"
  return `the ${PROXY_HEADERS[trust]} header (TRUST_PROXY=${trust})`
}

/** HOST from the environment when it is an IP address (a container sets 0.0.0.0), else "": some shells put the machine's name there. */
export const hostFromEnv = (env = process.env) => (isIP(String(env.HOST || "").trim()) ? String(env.HOST).trim() : "")
/** Where to listen: HOST when a cloud host or container sets it, every interface with --lan, otherwise this machine only. */
export const bindAddress = ({ env = process.env, argv = process.argv } = {}) => hostFromEnv(env) || (argv.includes("--lan") ? "0.0.0.0" : "127.0.0.1")

/** Sent with every response: no content sniffing, and no address of ours passed on to other sites. */
const SAFE_HEADERS = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" }

/** Constant-time comparison of two short secrets (hashed first so lengths never leak). */
function sameSecret(given, expected) {
  const a = createHash("sha256").update(String(given ?? "")).digest()
  const b = createHash("sha256").update(String(expected)).digest()
  return timingSafeEqual(a, b)
}

/** A short single line of free text from a request: no control characters, trimmed, capped. */
const oneLine = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max)

/** A team name as typed: control and invisible characters out, runs of spaces collapsed, trimmed. Not a string: empty. */
const cleanTeamName = (value) => (typeof value === "string" ? value.normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/g, " ").replace(/\s+/g, " ").trim() : "")
/** Two names are the same team name when they match ignoring case. */
const nameKey = (name) => name.normalize("NFKC").toLowerCase()

/** A team id as the routes accept it, and the id a team gets when it is made on a computer that can be linked: random, so it is the same team everywhere. */
const TEAM_ID = /^[a-z0-9]{1,8}$/
const LINKED_TEAM_ID = /^x[a-z0-9]{7}$/
const newTeamRef = () => `x${[...randomBytes(7)].map((byte) => (byte % 36).toString(36)).join("")}`

/**
 * The address of a main host, as typed: an http or https address with no user name or password in
 * it. Only its origin is kept, so nothing but that host's /api/ paths is ever asked for.
 * Returns { host } ("" for none) or { error }.
 */
export function cleanMainHost(value) {
  const text = String(value ?? "").trim()
  if (!text) return { host: "" }
  if (text.length > MAIN_HOST_MAX) return { error: `A main host address is ${MAIN_HOST_MAX} characters or fewer` }
  let url
  try {
    url = new URL(text)
  } catch {
    return { error: "Type the main host's whole address, starting with https:// (or http:// for a laptop on the room network)" }
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { error: "A main host address starts with https:// or http://" }
  if (url.username || url.password) return { error: "A main host address has no user name or password in it" }
  if (!url.hostname) return { error: "That address has no host name" }
  return { host: url.origin }
}

/**
 * Where this computer's main host comes from, in order: the MAIN_HOST environment variable, then
 * the first line of main-host.txt that is not a comment (`file` is that file's text). The Host
 * controls field is the third source: it is saved with the game, and read in createApp.
 * Returns { host, source, error }: host "" when neither names one.
 */
export function mainHostFrom({ env = process.env, file = "" } = {}) {
  const fromEnv = String(env.MAIN_HOST || "").trim()
  const fromFile = String(file || "").split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith("#")) || ""
  const source = fromEnv ? "MAIN_HOST" : fromFile ? "main-host.txt" : ""
  const cleaned = cleanMainHost(fromEnv || fromFile)
  return { host: cleaned.host || "", source, error: cleaned.error || "" }
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
}

/** A number from a request body: a JSON number or a numeric string, nothing else. */
const numberOf = (value) => (typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN)

const budgetOf = (value) => (BUDGET_LEVELS.some((b) => b.id === value) ? value : DEFAULT_BUDGET)

/** The timer when nothing is running: play is open and nothing expires. */
const openClock = () => ({ status: "open", totalMs: 0, endsAt: null, remainingMs: null, endedAt: null, endedBy: null, pausedAt: null })

/**
 * What linked games remember, saved with the game and never sent to a browser as it is.
 * On a linked computer: `host` (the main host typed into Host controls), `via` (the address the
 * link was last made through), `game` (the main host's game this computer's data belongs to; null
 * until it has reached one), `full` (true until the
 * first answer of a link: everything here is then sent), `queue` (changes the main host has not
 * confirmed), `moved` (a team made here that turned out to be another computer's team: old id →
 * its id) and `notes` (changes the main host did not take, for the screen).
 * On a main host: `refs` (the same, for teams merged by name) and `gone` (ids of removed teams,
 * so a computer that was away cannot bring one back).
 */
const blankSync = () => ({ host: "", via: "", game: null, full: true, queue: [], moved: {}, notes: [], refs: {}, gone: [] })

/** The kinds of change a linked computer sends: each is written once and never changes. */
const SYNC_OPS = ["team", "lock", "enter", "upgrade"]
const shortText = (value, max) => (typeof value === "string" && value.length <= max ? value : null)
/** One change from a sync request or a saved queue, in a known shape and bounded, or null. Whether it is allowed is decided when it is applied. */
function cleanOp(raw) {
  if (!raw || typeof raw !== "object" || !SYNC_OPS.includes(raw.op)) return null
  const at = Number.isFinite(raw.at) && raw.at > 0 ? raw.at : 0
  const isId = (value) => typeof value === "string" && TEAM_ID.test(value)
  if (raw.op === "team") return isId(raw.ref) && shortText(raw.name, 200) !== null ? { op: "team", ref: raw.ref, name: raw.name } : null
  if (!isId(raw.team)) return null
  if (raw.op === "enter") return { op: "enter", team: raw.team, at }
  if (!STATION_IDS.includes(raw.station)) return null
  if (raw.op === "lock") return shortText(raw.key, 24) && shortText(raw.value, 24) ? { op: "lock", team: raw.team, station: raw.station, key: raw.key, value: raw.value, at } : null
  return shortText(raw.upgrade, 24) ? { op: "upgrade", team: raw.team, station: raw.station, upgrade: raw.upgrade, by: oneLine(raw.by, 40), at } : null
}

/** Saved link bookkeeping, checked field by field: a damaged or hand-edited save can never put anything else there. */
function migrateSync(saved) {
  const from = plainObject(saved)
  const isId = (value) => typeof value === "string" && TEAM_ID.test(value)
  const ids = (map) => Object.fromEntries(Object.entries(plainObject(map)).filter(([a, b]) => isId(a) && isId(b)).slice(-SYNC_REFS_MAX))
  return {
    host: cleanMainHost(from.host).host || "",
    via: cleanMainHost(from.via).host || "",
    game: typeof from.game === "string" && from.game && from.game.length <= 64 ? from.game : null,
    full: from.full !== false,
    queue: (Array.isArray(from.queue) ? from.queue : []).map(cleanOp).filter(Boolean).slice(0, SYNC_QUEUE_MAX),
    moved: ids(from.moved),
    notes: (Array.isArray(from.notes) ? from.notes : []).filter((n) => n && Number.isFinite(n.at) && typeof n.text === "string").map((n) => ({ at: n.at, team: isId(n.team) ? n.team : "", name: oneLine(n.name, TEAM_NAME_MAX), text: oneLine(n.text, 240) })).slice(0, SYNC_NOTES_MAX),
    refs: ids(from.refs),
    gone: (Array.isArray(from.gone) ? from.gone : []).filter(isId).slice(-SYNC_REFS_MAX),
  }
}

/** A new game: no teams, the Standard budget, every table in play, no timer. Open for play at once. */
export function blankState() {
  return {
    id: randomUUID(),
    version: 1,
    settings: { budget: DEFAULT_BUDGET, stations: [...STATION_IDS] },
    clock: openClock(),
    readout: null,
    teams: [],
    /* The last team number handed out: ids are never reused, so an iPad can never mistake a new team for a removed one. */
    teamSeq: 0,
    race: null,
    /* The latest results, newest first, for the projector's ticker. */
    recent: [],
    /* Who holds each car's driving seat: team id → { hash, at }. The seat's token itself is only ever in the driver's browser. */
    seats: {},
    sync: blankSync(),
  }
}

/**
 * The shape of a saved race. Format 4 has computer cars on the grid and ranks the teams among
 * themselves; a format 3 race (teams only) is brought up to it on load. A save holding any other
 * shape has its race cleared on load.
 */
export const RACE_FORMAT = 4
const RACE_FORMAT_TEAMS_ONLY = 3
const TEAM_KEYS = ["choices", "touched", "finished", "upgrades"]
/** A computer car's id on the grid (a team's is t1, t2, …), a colour, and the most cars a saved grid may hold. */
const COMPUTER_ID = /^n\d{1,2}$/
const HEX_COLOR = /^#[0-9a-f]{6}$/i
const MAX_GRID = Math.max(GRID_SIZE, MAX_TEAMS + COMPUTER_MIN)

/** `entered` is null until the team enters the race (or the host's start enters it): { at, by }. */
const blankTeam = (id, name, color) => ({ id, name, color, ...Object.fromEntries(TEAM_KEYS.map((key) => [key, {}])), entered: null })
/** The first of the ten colours no team is using (in order, so the first ten teams get them in order). */
const freeColor = (teams) => TEAM_COLORS.find((c) => !teams.some((t) => t.color === c)) || TEAM_COLORS[teams.length % TEAM_COLORS.length]
const plainObject = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {})

/** What the game records when a table's third choice locks: the board it scored, as it stood. */
const finishRecord = (board, at) => ({ at, fit: board.fit, seconds: board.seconds, status: board.status, inZone: board.inZone })

/**
 * Bring a saved team up to today's game: a table whose three dials hold a choice is finished,
 * whatever an older game said about its review. Only the team's identity, choices, finish times
 * and upgrades are kept: queues, pitches, reviews, attempts, "last time" ghosts and read-brief
 * flags from older saves are dropped.
 */
function migrateTeam(saved, budget) {
  const entered = plainObject(saved.entered)
  const team = { id: saved.id, name: saved.name, color: saved.color, ...Object.fromEntries(TEAM_KEYS.map((key) => [key, { ...plainObject(saved[key]) }])), entered: Number.isFinite(entered.at) ? { at: entered.at, by: entered.by === "host" ? "host" : "team" } : null }
  /* An old lock-in filled unchosen dials with the standard setup: those count as locked too. */
  for (const plan of Object.values(plainObject(saved.plans))) for (const [key, value] of Object.entries(plainObject(plan?.choices))) if (team.choices[key] === undefined) team.choices[key] = value
  for (const [key, value] of Object.entries(team.choices)) if (!validChoice(key, value)) delete team.choices[key]
  const now = Date.now()
  const time = (value) => (Number.isFinite(value) && value > 0 ? value : null)
  for (const key of ["touched", "finished", "upgrades"]) for (const id of Object.keys(team[key])) if (!STATION_IDS.includes(id)) delete team[key][id]
  for (const station of STATION_IDS) {
    if (time(team.touched[station]) === null) delete team.touched[station]
    if (!isFinished(team, station)) {
      delete team.finished[station]
      delete team.upgrades[station]
      continue
    }
    const board = boardFor(station, team.choices, budget)
    const at = time(team.finished[station]?.at) ?? time(plainObject(saved.submitted)[station]) ?? team.touched[station] ?? now
    team.finished[station] = finishRecord(board, at)
    const u = upgrade(station, team.upgrades[station]?.id)
    if (u && board.inZone) team.upgrades[station] = { id: u.id, gain: u.gain, at: time(team.upgrades[station].at) ?? now, by: oneLine(team.upgrades[station].by, 40) || "Solutions Architect" }
    else delete team.upgrades[station]
  }
  return team
}

/**
 * Bring a saved clock up to the optional timer. The old lobby and brief phases (and anything
 * unreadable) become open, untimed play; a running or paused timer carries on; a game whose time
 * was up, or whose race has run, stays ended.
 */
function migrateClock(saved, raced) {
  const c = saved && typeof saved === "object" ? saved : {}
  const totalMs = Number.isFinite(c.totalMs) && c.totalMs > 0 ? c.totalMs : 0
  if (raced || c.status === "ended") return { ...openClock(), status: "ended", totalMs, remainingMs: 0, endedAt: Number.isFinite(c.endedAt) ? c.endedAt : Date.now(), endedBy: oneLine(c.endedBy, 24) || "time" }
  if (c.status === "running" && Number.isFinite(c.endsAt)) return { ...openClock(), status: "running", totalMs, endsAt: c.endsAt }
  if (c.status === "paused" && Number.isFinite(c.remainingMs)) return { ...openClock(), status: "paused", totalMs, remainingMs: Math.max(0, c.remainingMs), pausedAt: Number.isFinite(c.pausedAt) ? c.pausedAt : null }
  return openClock()
}

/** Saved teams keep their id, name and colour; anything missing or repeated is filled in. Returns the last team number in use. */
function migrateTeamIdentity(teams, seq) {
  const seen = new Set()
  let last = Math.max(Number.isInteger(seq) && seq > 0 ? seq : 0, ...teams.map((t) => Number(/^t(\d{1,7})$/.exec(String(t.id))?.[1]) || 0))
  teams.forEach((team, i) => {
    if (typeof team.id !== "string" || !TEAM_ID.test(team.id) || seen.has(team.id)) team.id = `t${++last}`
    seen.add(team.id)
    team.name = cleanTeamName(team.name).slice(0, TEAM_NAME_MAX) || `Team ${i + 1}`
    if (typeof team.color !== "string" || !/^#[0-9a-f]{3,8}$/i.test(team.color)) team.color = TEAM_COLORS[i % TEAM_COLORS.length]
  })
  return last
}

/** The saved ticker: only well-formed entries about teams still in the game, newest first, capped. */
function migrateRecent(saved, teams) {
  if (!Array.isArray(saved)) return []
  return saved
    .filter((e) => e && Number.isFinite(e.at) && teams.some((t) => t.id === e.team) && STATION_IDS.includes(e.station) && typeof e.kind === "string" && typeof e.text === "string")
    .map((e) => ({ at: e.at, team: e.team, station: e.station, kind: oneLine(e.kind, 16), text: oneLine(e.text, 160) }))
    .slice(0, RECENT_MAX)
}

/** A saved race in today's format: a grid of cars, a start time and, once it is over, a classification. Anything else is not kept. */
function migrateRace(saved, teams) {
  if (!saved || typeof saved !== "object" || ![RACE_FORMAT, RACE_FORMAT_TEAMS_ONLY].includes(saved.format) || !Number.isFinite(saved.startsAt) || !Array.isArray(saved.grid) || !saved.grid.length || saved.grid.length > MAX_GRID) return null
  const computer = (g) => saved.format === RACE_FORMAT && g.npc === true && COMPUTER_ID.test(String(g.id)) && typeof g.name === "string" && g.name.length <= 40 && Number.isInteger(g.number) && typeof g.color === "string" && HEX_COLOR.test(g.color) && Number.isFinite(g.share) && Number.isFinite(g.bias)
  if (!saved.grid.every((g) => g && (g.npc ? computer(g) : teams.some((t) => t.id === g.id)) && Number.isInteger(g.slot) && plainObject(g.car) === g.car && Number.isFinite(g.hold))) return null
  if (new Set(saved.grid.map((g) => g.id)).size !== saved.grid.length || !saved.grid.some((g) => !g.npc)) return null
  const result = saved.result && Array.isArray(saved.result.classification) && Number.isFinite(saved.result.finishedAt) ? saved.result : null
  /* A race run before there were computer cars: every row is a team's, in the order they finished. */
  const rows = (list) => (saved.format === RACE_FORMAT ? list : list.map((row) => ({ ...row, teamPosition: row.position, beat: 0, npcs: 0 })))
  return { format: RACE_FORMAT, startedBy: oneLine(saved.startedBy, 24) || "host", startsAt: saved.startsAt, grid: saved.grid, result: result && { ...result, classification: rows(result.classification) } }
}

/** Saved seats: only for teams still in the game, and only the hash of the seat's token. */
function migrateSeats(saved, teams) {
  return Object.fromEntries(Object.entries(plainObject(saved)).filter(([id, seat]) => teams.some((t) => t.id === id) && /^[0-9a-f]{64}$/.test(String(seat?.hash)) && Number.isFinite(seat?.at)).map(([id, seat]) => [id, { hash: seat.hash, at: seat.at }]))
}

/**
 * A saved game brought up to today's shape. Only the game's own keys are kept: a stray key in the
 * save (say `pins`) never reaches the state or the clients. A race saved by an older version cannot
 * be shown by this one, so it is cleared exactly as "Clear the race" would: play reopens, untimed,
 * with every team and choice kept.
 */
export function migrateState(saved) {
  if (!saved || typeof saved !== "object" || !Array.isArray(saved.teams)) throw new Error("not a Podium state file")
  const base = blankState()
  const stations = (Array.isArray(saved.settings?.stations) ? saved.settings.stations : []).filter((id) => STATION_IDS.includes(id))
  const budget = budgetOf(saved.settings?.budget)
  const teams = saved.teams.filter((team) => team && typeof team === "object").map((team) => ({ ...team }))
  const teamSeq = migrateTeamIdentity(teams, saved.teamSeq)
  const race = migrateRace(saved.race, teams)
  const staleRace = Boolean(saved.race) && !race
  const loaded = {
    id: typeof saved.id === "string" && saved.id ? saved.id : base.id,
    version: Number.isInteger(saved.version) && saved.version > 0 ? saved.version : base.version,
    settings: { budget, stations: stations.length ? stations : [...STATION_IDS] },
    clock: staleRace ? openClock() : migrateClock(saved.clock, Boolean(race)),
    readout: race?.result && saved.readout ? { startedAt: Number(saved.readout.startedAt) || Date.now() } : null,
    teams: teams.map((team) => migrateTeam(team, budget)),
    teamSeq,
    race,
    recent: [],
    seats: {},
    sync: migrateSync(saved.sync),
  }
  loaded.recent = migrateRecent(saved.recent, loaded.teams)
  loaded.seats = migrateSeats(saved.seats, loaded.teams)
  return loaded
}

/**
 * Where the game is kept: `load()` returns what was saved (or null when nothing was) and
 * `save(state)` writes it. This is the only place the game touches a disk. The default keeps
 * `state.json` in `dataDir`, written atomically; a damaged file is set aside, never overwritten.
 */
export function fileStore(dataDir) {
  const file = join(dataDir, "state.json")
  return {
    load: () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null),
    save(state) {
      try {
        mkdirSync(dataDir, { recursive: true })
        const tmp = `${file}.${process.pid}.tmp`
        writeFileSync(tmp, JSON.stringify(state))
        renameSync(tmp, file)
      } catch (err) {
        console.error("[podium] could not save state:", err.message)
      }
    },
    setAside(reason) {
      const aside = `${file}.damaged-${Date.now()}`
      try {
        renameSync(file, aside)
      } catch {}
      console.error(`[podium] could not read ${file} (${reason}); kept it as ${aside} and started a blank game`)
    },
  }
}

/** Load the saved game; one that cannot be read is set aside rather than silently replaced. */
function loadState(store) {
  try {
    const saved = store.load()
    return saved === null || saved === undefined ? blankState() : migrateState(saved)
  } catch (err) {
    store.setAside?.(err.message)
    return blankState()
  }
}

/**
 * `env` is the process environment (tests pass their own); PINs come from it or the defaults, never
 * from the saved game. `store` is where the game is kept (see fileStore): a cloud host passes its own.
 * `mainHost` makes this a computer that can be linked to a main host: the address from MAIN_HOST or
 * main-host.txt (see mainHostFrom), or "" when neither sets one and Host controls may. Left out (a
 * cloud host), the game can be a main host but never links to one.
 */
export function createApp({ dataDir = join(ROOT, "data"), env = process.env, store = fileStore(dataDir), mainHost } = {}) {
  const { host: hostPin, leader: architectPin, race: racePin } = resolvePins(env)
  let state = loadState(store)
  const save = () => store.save(state)
  const bump = () => {
    state.version += 1
    save()
  }

  /* ---------------------------------------------------------------- linked games: this computer's side */

  const linkable = mainHost !== undefined
  const fixed = !linkable ? null : typeof mainHost === "string" ? mainHostFrom({ env: { MAIN_HOST: mainHost } }) : { host: "", source: "", error: "", ...mainHost }
  /** The main host this computer is linked to, or "": MAIN_HOST, then main-host.txt, then the address saved from Host controls. */
  const hostNow = () => (linkable ? fixed.host || state.sync.host : "")
  /** How the link is doing. In memory only: it is found out again after a restart. `session` changes when the address does, so a late answer from the old one is ignored. */
  let wire = { status: "new", detail: "", version: 0, session: 0, later: "", pinRefused: false }
  /** Set by the link loop (link.mjs): called when there is something new to send. */
  let onChange = null
  /** On a main host that is someone's laptop: the addresses changes have arrived from, so its own screens can say that it is one. In memory only. */
  const heard = new Set()
  /* The address this computer's link was made through has changed (the file, the variable): the next answer starts the link afresh. */
  if (linkable && hostNow() !== (state.sync.via || "")) state.sync.full = true
  /** True while changes made here are kept for the main host: linked, and past the first answer (until then everything here is sent). */
  const recording = () => Boolean(hostNow()) && !state.sync.full
  const record = (op) => {
    if (!recording()) return
    state.sync.queue.push(op)
    onChange?.()
  }
  const queueFull = (res) => {
    if (!recording() || state.sync.queue.length < SYNC_QUEUE_MAX) return false
    send(res, 503, { error: "Too many changes on this computer are waiting for the main host. Wait for the link to come back, then try again." })
    return true
  }
  /** Everything this computer holds, as the changes that would make it: sent at the first answer of a link. */
  const opsFromState = () => state.teams.flatMap((t) => [
    { op: "team", ref: t.id, name: t.name },
    ...STATION_IDS.flatMap((station) => lockedDials(t, station).map((key) => ({ op: "lock", team: t.id, station, key, value: t.choices[key], at: t.touched[station] || 0 }))),
    ...STATION_IDS.filter((station) => t.upgrades[station]).map((station) => ({ op: "upgrade", team: t.id, station, upgrade: t.upgrades[station].id, by: t.upgrades[station].by, at: t.upgrades[station].at })),
    ...(t.entered?.by === "team" ? [{ op: "enter", team: t.id, at: t.entered.at }] : []),
  ])
  /** What every screen is told about the link (the indicator, Drive, Host controls): never the queue itself. */
  const linkInfo = () => {
    if (!linkable) return undefined
    const host = hostNow()
    const sync = state.sync
    const common = { host, source: fixed.host ? fixed.source : host ? "Host controls" : "", editable: !fixed.host, problem: fixed.error ? `${fixed.source}: ${fixed.error}` : "", game: sync.game }
    if (!host) return { ...common, status: "off", heard: heard.size }
    return { ...common, status: wire.status, detail: wire.detail, pending: sync.full ? opsFromState().length : sync.queue.length, later: wire.later, pinRefused: wire.pinRefused, moved: sync.moved, notes: sync.notes }
  }

  const isHost = (req) => sameSecret(req.headers["x-pin"], hostPin)
  const isArchitect = (req) => sameSecret(req.headers["x-pin"], architectPin) || isHost(req)
  const racePasswordOk = (value) => sameSecret(value, racePin)
  const pinFailures = new Map()
  const trust = proxyTrust(env)
  const clientIp = (req) => clientAddress(req, trust)
  const clearPinFailures = (req) => pinFailures.delete(clientIp(req))
  const pinRateLimited = (req) => {
    const now = Date.now()
    const entry = pinFailures.get(clientIp(req))
    if (!entry || entry.resetAt <= now) {
      if (entry) pinFailures.delete(clientIp(req))
      return false
    }
    return entry.count >= PIN_FAILURE_LIMIT
  }
  const failedPin = (req) => {
    const now = Date.now()
    const ip = clientIp(req)
    const entry = pinFailures.get(ip)
    if (!entry || entry.resetAt <= now) pinFailures.set(ip, { count: 1, resetAt: now + PIN_FAILURE_WINDOW_MS })
    else entry.count += 1
  }
  const protectedRoute = (key) => key === "POST /api/login" || key === "POST /api/race/run" || key.startsWith("POST /api/host/") || key.startsWith("POST /api/architect/")
  const requireHost = (req, res) => {
    if (isHost(req)) {
      clearPinFailures(req)
      return false
    }
    failedPin(req)
    send(res, 403, { error: "Host PIN required" })
    return true
  }
  /**
   * Why this request may not act as the Solutions Architect (SA) of `station`, or null. The host may
   * act for any table; an SA only for the table chosen at login (sent as the x-station header).
   */
  const architectBlocked = (req, station) => {
    if (!STATION_IDS.includes(station)) return [400, "Unknown table"]
    if (isHost(req)) {
      clearPinFailures(req)
      return null
    }
    if (!isArchitect(req)) {
      failedPin(req)
      return [403, "Host PIN required"]
    }
    if (req.headers["x-station"] !== station) return [403, "You are signed in as the Solutions Architect of another table"]
    clearPinFailures(req)
    return null
  }
  const stationOf = (id) => STATIONS.find((s) => s.id === id)
  /** A team by its id, or by an id it was known under before it turned out to be another computer's team. */
  const team = (id) => state.teams.find((t) => t.id === id) || state.teams.find((t) => t.id === (state.sync.moved[id] || state.sync.refs[id]))

  /** New teams per address, in memory: a courtesy limit on a route that needs no PIN. */
  const teamCreates = new Map()
  const teamCreateLimited = (req) => {
    const entry = teamCreates.get(clientIp(req))
    return Boolean(entry) && entry.resetAt > Date.now() && entry.count >= TEAM_CREATE_LIMIT
  }
  const countTeamCreate = (req) => {
    const now = Date.now()
    const ip = clientIp(req)
    const entry = teamCreates.get(ip)
    if (!entry || entry.resetAt <= now) teamCreates.set(ip, { count: 1, resetAt: now + TEAM_CREATE_WINDOW_MS })
    else entry.count += 1
  }

  /** Entering and seat changes per address, in memory: enough for any room, too few to keep the game busy saving. */
  const gridActions = new Map()
  const gridActionLimited = (req) => {
    const now = Date.now()
    const ip = clientIp(req)
    const entry = gridActions.get(ip)
    if (!entry || entry.resetAt <= now) {
      gridActions.set(ip, { count: 1, resetAt: now + GRID_ACTION_WINDOW_MS })
      return false
    }
    entry.count += 1
    return entry.count > GRID_ACTION_LIMIT
  }

  /** A usable team name from a request (`{ name }`), or why not (`{ status, error }`). `exceptId` is the team being renamed. */
  const checkTeamName = (value, exceptId) => {
    const name = cleanTeamName(value)
    if (!name) return { status: 400, error: "Type a team name first" }
    if (name.length > TEAM_NAME_MAX) return { status: 400, error: `Team names are ${TEAM_NAME_MAX} characters or fewer` }
    const taken = state.teams.find((t) => t.id !== exceptId && nameKey(t.name) === nameKey(name))
    if (taken) return { status: 409, error: `There is already a team called \u201c${taken.name}\u201d. Pick it from the list, or choose another name.` }
    return { name }
  }

  /** True once any team has locked a dial: from then on the budget level is fixed, so every board is scored on the same caps. */
  const anyLock = () => state.teams.some((t) => Object.keys(t.choices).length)

  /**
   * The state as every screen polls it, serialised once per version: a poll that finds a change
   * costs one string splice, and one that finds none is answered before this is touched.
   */
  let sent = { id: "", version: 0, json: "" }
  const stateText = () => {
    if (sent.id !== state.id || sent.version !== state.version) sent = { id: state.id, version: state.version, json: JSON.stringify({ ...state, sync: undefined, link: linkInfo() }) }
    return `${sent.json.slice(0, -1)},"now":${Date.now()}}`
  }
  const sendState = (res) => sendText(res, 200, stateText())

  /**
   * The race as it runs: each driver's last accepted report and each car's autopilot run. In memory
   * only, never saved and never part of the polled state: it is rebuilt from the saved grid and the
   * clock whenever it is missing, so a restart (or a cloud host putting the game to sleep)
   * mid-race changes nothing about how the race is classified.
   */
  let live = { race: null, reports: new Map(), lines: new Map() }
  const liveRace = () => {
    if (live.race !== state.race) live = { race: state.race, reports: new Map(), lines: new Map() }
    return live
  }
  /** Work out up to `budget` of the autopilot runs still missing; true once every car has one. */
  const prepareLines = (budget = LINES_PER_REQUEST) => {
    const { lines } = liveRace()
    for (const g of state.race.grid) {
      if (lines.size === state.race.grid.length || budget <= 0) break
      if (lines.has(g.id)) continue
      lines.set(g.id, timelineFor(g))
      budget -= 1
    }
    return lines.size === state.race.grid.length
  }
  const raceSeconds = (now = Date.now()) => (now - state.race.startsAt) / 1000
  /** Every car `t` seconds after lights out, as the officials see it. */
  const carsAt = (t) => {
    const { reports, lines } = liveRace()
    return state.race.grid.map((g) => carAt(g, lines.get(g.id) || null, t > 0 ? reports.get(g.id) : undefined, Math.max(0, t)))
  }
  /** What the projector and the drivers read a few times a second: small, and never the saved state. */
  const snapshot = () => {
    const now = Date.now()
    const race = state.race
    /* A linked computer does not run the race: it says where it runs. */
    if (hostNow()) return { now, on: Boolean(race), done: Boolean(race?.result), elsewhere: hostNow() }
    if (!race) return { now, on: false }
    if (race.result) return { now, on: true, done: true, startsAt: race.startsAt }
    const t = raceSeconds(now)
    /* Until a seated driver's first report is due, the car is the driver's: on the grid and off the line. */
    const seated = (c) => c.m === "a" && t <= DROP_S && Boolean(state.seats[c.id]) && !liveRace().reports.has(c.id)
    return { now, on: true, done: false, startsAt: race.startsAt, cars: carsAt(t).map((c) => ({ id: c.id, d: Math.round(c.d * 10) / 10, v: Math.round(c.v * 10) / 10, f: c.f, m: seated(c) ? "d" : c.m, ...(c.at === undefined ? {} : { at: c.at }), ...(c.l === undefined ? {} : { l: c.l }), ...(c.x ? { x: 1 } : {}) })) }
  }
  const seatHash = (token) => createHash("sha256").update(String(token ?? "")).digest("hex")
  const holdsSeat = (teamId, token) => Boolean(state.seats[teamId]) && typeof token === "string" && token.length <= 64 && sameSecret(seatHash(token), state.seats[teamId].hash)

  /** One line for the projector's ticker, newest first, capped. */
  const note = (t, station, kind, text) => {
    state.recent = [{ at: Date.now(), team: t.id, station, kind, text }, ...state.recent].slice(0, RECENT_MAX)
  }
  /** "over the CapEx cap" or "breaks FIA 5.2": why a finished board is not allowed. */
  const breachWords = (board) => {
    const b = board.breaches[0]
    return b.kind === "fia" ? `breaks FIA ${b.rule}` : `${b.title.charAt(0).toLowerCase()}${b.title.slice(1)}`
  }

  /* ---------------------------------------------------------------- one set of checks, whoever asks: a browser here, or a linked computer through /api/sync */

  /** Whether a team called `value` may be added now: { name } (cleaned), or { status, error }. */
  const newTeamProblem = (value) => {
    const closed = lockReason()
    if (closed) return { status: 409, error: closed }
    const checked = checkTeamName(value)
    if (checked.error) return checked
    if (state.teams.length >= MAX_TEAMS) return { status: 409, error: `All ${MAX_TEAMS} team places are taken. Pick your team from the list, or ask the host to remove one.` }
    return checked
  }
  /**
   * Add the team. On a computer that can be linked its id is random, so it is the same team on
   * every computer it reaches; on a cloud host it is the next number. `id` is given for a team
   * that was made on a linked computer.
   */
  const createTeam = (name, id) => {
    if (!id) {
      if (!linkable) state.teamSeq += 1
      id = linkable ? newTeamRef() : `t${state.teamSeq}`
    }
    const t = blankTeam(id, name, freeColor(state.teams))
    state.teams.push(t)
    return t
  }
  /** Why this dial cannot be locked to this setting, or null. */
  const dialProblem = (t, station, key, value) => {
    const d = decision(key)
    if (!d || d.station !== station || !validChoice(key, value)) return "That is not a setting on this table"
    if (isFinished(t, station)) return "This table is finished: its three choices are final"
    if (t.choices[key] !== undefined) return "That choice is locked: one tap decides it"
    return null
  }
  const setDial = (t, station, key, value, at = Date.now()) => {
    t.choices[key] = value
    t.touched[station] = at
  }
  /** Lock one dial through every check (the phase, the table, the dial), finishing the table on its third. Returns null, or { status, error }. */
  const lockDial = (t, station, key, value, at = Date.now()) => {
    const reason = lockReason(t, station)
    if (reason) return { status: 409, error: reason }
    const why = dialProblem(t, station, key, value)
    if (why) return { status: 409, error: why }
    setDial(t, station, key, value, at)
    if (isFinished(t, station)) finishTable(t, station, at)
    return null
  }
  /** Why this team cannot enter the race now, or null. */
  const enterProblem = (t) => {
    if (state.race) return { status: 409, error: lockReason() }
    if (!finishedStations(t, state.settings.stations).length) return { status: 409, error: "Finish at least one table before entering the race" }
    return null
  }
  /** Why this team cannot be given upgrade `u` at this table, or null: finished, in the zone, once, and before the race. */
  const upgradeProblem = (t, station, u) => {
    if (!u) return { status: 400, error: "Pick one of this table's upgrades" }
    if (state.race) return { status: 409, error: "The race has started: upgrades are closed" }
    if (!isFinished(t, station)) return { status: 409, error: "This team has not finished this table" }
    const board = boardFor(station, t.choices, state.settings.budget)
    if (!board.inZone) return { status: 409, error: `This table is not in the zone (${board.allowed ? "off target" : breachWords(board)}), so it cannot be upgraded` }
    if (t.upgrades[station]) return { status: 409, error: "This team already has its upgrade at this table" }
    return null
  }
  const giveUpgrade = (t, station, u, by, at = Date.now()) => {
    t.upgrades[station] = { id: u.id, gain: u.gain, at, by: oneLine(by, 40) || stationOf(station).architect }
    note(t, station, "upgrade", `${t.name} earned an upgrade at ${stationOf(station).name}`)
  }

  /* ---------------------------------------------------------------- linked games: the main host's side */

  const rememberRef = (map, from, to) => {
    map[from] = to
    for (const key of Object.keys(map).slice(0, -SYNC_REFS_MAX)) delete map[key]
  }
  /**
   * One change from a linked computer, through the same checks as the public routes; the scores
   * are worked out here, from the choices. Applying a change twice changes nothing, so a batch that
   * is sent again (its answer was lost) is harmless. Returns { ok: true, team? }, { ok: false,
   * error, kind? } for a change that is refused for good, or { later } for one to send again:
   * a limit, not a refusal.
   */
  function applySynced(req, op, done) {
    const refuse = (error, kind) => ({ ok: false, error, ...(kind ? { kind } : {}) })
    if (op.op === "team") {
      const known = team(op.ref)
      if (known) return { ok: true, team: known.id }
      if (state.sync.gone.includes(op.ref)) return refuse("The host removed this team")
      /* The same name, whatever the capitals, is the same team: the second computer is told the first one's id. */
      const name = cleanTeamName(op.name)
      const same = name && state.teams.find((t) => nameKey(t.name) === nameKey(name))
      if (same) {
        if (LINKED_TEAM_ID.test(op.ref)) rememberRef(state.sync.refs, op.ref, same.id)
        done.changed = true
        return { ok: true, team: same.id }
      }
      if (!LINKED_TEAM_ID.test(op.ref)) return refuse("That team is not part of this game")
      const checked = newTeamProblem(op.name)
      if (checked.error) return refuse(checked.error)
      if (teamCreateLimited(req)) return { later: "Too many new teams from one address: the main host takes more in a few minutes" }
      countTeamCreate(req)
      createTeam(checked.name, op.ref)
      done.changed = true
      return { ok: true, team: op.ref }
    }
    const t = team(op.team)
    if (!t) return refuse(state.sync.gone.includes(op.team) ? "The host removed this team" : "No such team")
    if (op.op === "lock") {
      if (t.choices[op.key] === op.value) return { ok: true }
      const problem = lockDial(t, op.station, op.key, op.value)
      if (problem) return refuse(problem.error)
      done.changed = true
      return { ok: true }
    }
    if (op.op === "enter") {
      if (t.entered) return { ok: true }
      const problem = enterProblem(t)
      if (problem) return refuse(problem.error)
      if (gridActionLimited(req)) return { later: "Too many race entries from one address: the main host takes more in a minute" }
      t.entered = { at: Date.now(), by: "team" }
      done.changed = true
      return { ok: true }
    }
    /* An upgrade needs the Solutions Architect PIN: the linked computer sends its own with the request. A wrong one counts as one failed attempt per request. */
    if (pinRateLimited(req)) return { later: "Too many failed PIN attempts from one address: the main host takes upgrades again in five minutes" }
    if (!isArchitect(req)) {
      if (!done.failed) failedPin(req)
      done.failed = true
      return refuse("The main host did not accept this computer's Solutions Architect PIN", "pin")
    }
    clearPinFailures(req)
    if (t.upgrades[op.station]?.id === op.upgrade) return { ok: true }
    const u = upgrade(op.station, op.upgrade)
    const problem = upgradeProblem(t, op.station, u)
    if (problem) return refuse(problem.error)
    giveUpgrade(t, op.station, u, op.by)
    done.changed = true
    return { ok: true }
  }

  /* ---------------------------------------------------------------- linked games: taking the main host's answer */

  const addNote = (teamId, name, text) => {
    if (state.sync.notes.some((n) => n.team === teamId && n.text === text)) return
    state.sync.notes = [{ at: Date.now(), team: teamId, name, text }, ...state.sync.notes].slice(0, SYNC_NOTES_MAX)
  }
  /** Say on this computer's screens that the main host did not take a change made here, and why. */
  const noteDropped = (op, error, kind) => {
    const t = op.op === "team" ? null : state.teams.find((x) => x.id === op.team)
    const name = op.op === "team" ? cleanTeamName(op.name).slice(0, TEAM_NAME_MAX) : t?.name || ""
    if (op.op === "team") return addNote(op.ref, name, `${name} was not added on the main host. ${error}`)
    /* The team is gone: said once, unless the screen has already been told why (its creation was refused). */
    if (!t) return state.sync.notes.some((n) => n.team === op.team) ? undefined : addNote(op.team, name, "The host removed this team on the main host.")
    if (op.op === "lock") {
      const d = decision(op.key)
      const kept = d?.options.find((o) => o.id === t.choices[op.key])
      if (kept && kept.id !== op.value) return addNote(t.id, name, `${d.name}: another computer locked \u201c${kept.name}\u201d first, so that choice stands.`)
      return addNote(t.id, name, `${d?.name || "A choice"} made on this computer was not taken by the main host. ${error}`)
    }
    if (op.op === "enter") return addNote(t.id, name, `Entering the race was not taken by the main host. ${error}`)
    if (kind === "pin") return addNote(t.id, name, "The upgrade was not added: the main host did not accept this computer's Solutions Architect PIN. Add the upgrade on the main host, or start this computer with the main host's PINs.")
    return addNote(t.id, name, `The upgrade was not added on the main host. ${error}`)
  }
  /** A team made here is another computer's team (the same name): browsers and waiting changes follow it to that team's id. */
  const movedTo = (from, to) => {
    rememberRef(state.sync.moved, from, to)
    for (const [key, id] of Object.entries(state.sync.moved)) if (id === from) state.sync.moved[key] = to
  }
  /**
   * Put one waiting change back on top of the main host's game, through the same checks. True when
   * it still stands and is still to be sent; false when the main host already has it, or it no
   * longer applies (then the screen is told why).
   */
  function replay(op) {
    if (op.op === "team") {
      if (state.teams.some((t) => t.id === op.ref)) return false
      const name = cleanTeamName(op.name)
      const same = name && state.teams.find((t) => nameKey(t.name) === nameKey(name))
      if (same) {
        movedTo(op.ref, same.id)
        return false
      }
      const checked = newTeamProblem(op.name)
      if (checked.error) {
        noteDropped(op, checked.error)
        return false
      }
      createTeam(checked.name, op.ref)
      return true
    }
    if (state.sync.moved[op.team]) op.team = state.sync.moved[op.team]
    const t = state.teams.find((x) => x.id === op.team)
    if (!t) return false
    if (op.op === "lock") {
      if (t.choices[op.key] === op.value) return false
      const problem = lockDial(t, op.station, op.key, op.value, op.at || undefined)
      if (problem) noteDropped(op, problem.error)
      return !problem
    }
    if (op.op === "enter") {
      if (t.entered) return false
      const problem = enterProblem(t)
      if (problem) noteDropped(op, problem.error)
      else t.entered = { at: op.at || Date.now(), by: "team" }
      return !problem
    }
    if (t.upgrades[op.station]?.id === op.upgrade) return false
    const u = upgrade(op.station, op.upgrade)
    const problem = upgradeProblem(t, op.station, u)
    if (problem) noteDropped(op, problem.error)
    else giveUpgrade(t, op.station, u, op.by, op.at || undefined)
    return !problem
  }
  /** Teams made here before this computer was ever linked have numbered ids, which another computer may be using: give each a random one. Browsers then choose their team again. */
  const ownTeamIds = () => {
    const renamed = state.teams.filter((t) => !LINKED_TEAM_ID.test(t.id))
    for (const t of renamed) {
      const id = newTeamRef()
      for (const e of state.recent) if (e.team === t.id) e.team = id
      t.id = id
    }
    if (renamed.length) state.id = randomUUID()
  }
  const linkChanged = (status, detail = "") => {
    if (wire.status === status && wire.detail === detail) return false
    wire = { ...wire, status, detail }
    bump()
    return true
  }
  const current = (out) => Boolean(out) && out.host === hostNow() && out.session === wire.session

  /**
   * The linked computer's side, driven by the loop in link.mjs (or by a test): `outbox()` says what
   * to ask the main host next, `absorb()` takes its answer, `failed()` records that there was none.
   * Nothing here uses the network or a timer.
   */
  const link = !linkable ? null : {
    host: hostNow,
    info: linkInfo,
    set onChange(fn) {
      onChange = fn
    },
    /** What to send next: the first question of a link, a batch of waiting changes, or the cheap "anything new?". Null when not linked. */
    outbox() {
      const host = hostNow()
      if (!host) return null
      const base = { host, session: wire.session }
      if (state.sync.full) return { ...base, first: true }
      if (state.sync.queue.length && !wire.later) return { ...base, game: state.sync.game, ops: state.sync.queue.slice(0, SYNC_BATCH) }
      return { ...base, game: state.sync.game, since: wire.version }
    },
    /** A limit on the main host asked this computer to wait: the loop calls this when the wait is over. */
    retry() {
      if (wire.later) wire = { ...wire, later: "" }
    },
    /**
     * Take the main host's answer to `out`: its whole game (or "nothing new"). This computer's
     * game becomes the main host's, with the changes still waiting here replayed on top. `at` is
     * this computer's clock at the middle of the exchange, so the main host's times can be told in
     * this computer's time. Returns true when the game here changed.
     */
    absorb(out, answer, at = Date.now()) {
      if (!current(out)) return false
      if (!out.ops && !out.first && answer?.unchanged === true) return linkChanged("ok")
      const main = out.ops ? answer?.state : answer
      if (!main || typeof main !== "object" || typeof main.id !== "string" || !Number.isInteger(main.version) || (out.ops && answer.ok !== true)) return this.failed(out, "wrong", "notpodium")
      if (main.id === state.id) return this.failed(out, "wrong", "self")
      if (main.link?.host) return this.failed(out, "wrong", "linked")
      let theirs
      try {
        theirs = migrateState(main)
      } catch {
        return this.failed(out, "wrong", "notpodium")
      }
      const sync = state.sync
      /* The same game: the one this computer was in step with, or a computer that held that game and is now the main host. */
      const same = sync.game === null || main.id === sync.game || (typeof main.link?.game === "string" && main.link.game === sync.game)
      let queue = sync.queue
      if (!same) queue = []
      else if (out.first) {
        if (sync.game === null) ownTeamIds()
        queue = opsFromState()
      }
      /* The main host's game, with its times told in this computer's time. */
      const delta = Number.isFinite(main.now) ? at - main.now : 0
      const shift = (value) => (Number.isFinite(value) ? Math.round(value + delta) : value)
      const race = theirs.race && { ...theirs.race, startsAt: shift(theirs.race.startsAt), result: theirs.race.result && { ...theirs.race.result, finishedAt: shift(theirs.race.result.finishedAt) } }
      state = {
        ...state,
        id: same ? state.id : randomUUID(),
        settings: theirs.settings,
        clock: { ...theirs.clock, endsAt: shift(theirs.clock.endsAt), endedAt: shift(theirs.clock.endedAt), pausedAt: shift(theirs.clock.pausedAt) },
        readout: theirs.readout && { startedAt: shift(theirs.readout.startedAt) },
        teams: theirs.teams,
        race,
        recent: theirs.recent,
        seats: theirs.seats,
        sync: { ...sync, game: main.id, full: false, via: out.host, ...(same ? {} : { moved: {}, notes: [] }) },
      }
      /* The answers to the changes just sent: a refusal is told to the screen; a team that was merged into another is followed. */
      if (same && out.ops) {
        const results = (Array.isArray(answer.results) ? answer.results : []).slice(0, out.ops.length)
        results.forEach((result, i) => {
          const op = queue[i]
          if (op !== out.ops[i]) return
          if (result?.ok && op.op === "team" && TEAM_ID.test(String(result.team)) && result.team !== op.ref) movedTo(op.ref, result.team)
          if (result?.ok === false) noteDropped(op, oneLine(result.error, 200), result.kind)
          if (result?.ok === false && result.kind === "pin") wire = { ...wire, pinRefused: true }
        })
        if (queue.slice(0, results.length).every((op, i) => op === out.ops[i])) queue = queue.slice(results.length)
      }
      state.sync.queue = queue.filter(replay)
      wire = { ...wire, status: "ok", detail: "", version: main.version, later: out.ops ? oneLine(answer.later, 200) : wire.later }
      bump()
      return true
    },
    /** The main host did not answer, or not as a main host: "down" (not reachable), "cert" (its certificate is not trusted here) or "wrong" (the address is not a Podium main host). */
    failed(out, status, detail = "") {
      if (!current(out)) return false
      return linkChanged(status, oneLine(detail, 80))
    },
  }

  const routes = {
    "GET /api/state": (req, res, { query }) => {
      if (query.get("since") && Number(query.get("since")) === state.version && query.get("game") === state.id) return send(res, 200, { unchanged: true, id: state.id, version: state.version, now: Date.now() })
      return sendState(res)
    },
    "POST /api/login": (req, res, { body }) => {
      const pin = String(body?.pin || "")
      const station = typeof body?.station === "string" ? body.station : ""
      /* A login that names a table is a Solutions Architect signing in: with one event PIN for every role, the table decides the view. */
      if (station && sameSecret(pin, architectPin)) {
        if (!STATION_IDS.includes(station)) return send(res, 400, { error: "Pick the table you are the Solutions Architect for" })
        clearPinFailures(req)
        return send(res, 200, { role: "architect", station })
      }
      if (sameSecret(pin, hostPin)) {
        clearPinFailures(req)
        return send(res, 200, { role: "host" })
      }
      if (sameSecret(pin, architectPin)) return send(res, 400, { error: "Pick the table you are the Solutions Architect for" })
      failedPin(req)
      return send(res, 403, { error: "Wrong PIN" })
    },
    /**
     * A team adds itself from a table iPad: a name, one tap, no PIN. It gets the next free colour
     * and shows up in the team list on every other iPad.
     */
    "POST /api/teams": (req, res, { body }) => {
      const checked = newTeamProblem(body?.name)
      if (checked.error) return send(res, checked.status, { error: checked.error })
      if (teamCreateLimited(req)) return send(res, 429, { error: "Too many new teams from this device. Pick your team from the list, or try again in a few minutes." })
      if (queueFull(res)) return
      countTeamCreate(req)
      const t = createTeam(checked.name)
      record({ op: "team", ref: t.id, name: t.name })
      bump()
      return send(res, 201, { ok: true, team: t, version: state.version })
    },
    /** Rename or remove a team (typos, a team added twice). Not once the race has run: its result names the teams. */
    "POST /api/host/team": (req, res, { body }) => {
      if (requireHost(req, res)) return
      const t = team(body?.team)
      if (!t) return send(res, 404, { error: "No such team" })
      if (state.race) return send(res, 409, { error: "Clear the race before changing the teams" })
      if (body?.action === "rename") {
        const checked = checkTeamName(body?.name, t.id)
        if (checked.error) return send(res, checked.status, { error: checked.error })
        /* Ticker lines start with the team's name: they follow the rename. */
        for (const e of state.recent) if (e.team === t.id && e.text.startsWith(t.name)) e.text = `${checked.name}${e.text.slice(t.name.length)}`
        t.name = checked.name
      } else if (body?.action === "remove") {
        state.teams = state.teams.filter((x) => x.id !== t.id)
        state.recent = state.recent.filter((e) => e.team !== t.id)
        delete state.seats[t.id]
        /* Remembered, with every id it was known under: a linked computer that was away cannot bring it back. */
        const refs = Object.keys(state.sync.refs).filter((ref) => state.sync.refs[ref] === t.id)
        for (const ref of refs) delete state.sync.refs[ref]
        state.sync.gone = [...state.sync.gone, t.id, ...refs].slice(-SYNC_REFS_MAX)
      } else {
        return send(res, 400, { error: "Rename or remove a team" })
      }
      bump()
      return sendState(res)
    },
    /** One budget level for everyone. It can change until the first dial is locked, so every board is scored on the same caps. */
    "POST /api/host/budget": (req, res, { body }) => {
      if (requireHost(req, res)) return
      const level = body?.budget
      if (!BUDGET_LEVELS.some((b) => b.id === level)) return send(res, 400, { error: `The budget level is ${BUDGET_LEVELS.map((b) => b.name).join(", ")}` })
      if (level !== state.settings.budget) {
        if (state.race || anyLock()) return send(res, 409, { error: `Teams have already locked choices on the ${budgetFor(state.settings.budget).name} budget. Restart the experience to change it.` })
        state.settings.budget = level
        bump()
      }
      return sendState(res)
    },
    /**
     * The optional timer. start (minutes, default 40) runs it from any point before the race, which
     * also reopens play after time is up; pause and resume; add moves the end by whole minutes; reset
     * goes back to open, untimed play.
     */
    "POST /api/host/timer": (req, res, { body }) => {
      if (requireHost(req, res)) return
      const action = body?.action
      const now = Date.now()
      const phase = phaseOf(state)
      const clock = state.clock
      const maxMs = SESSION.maxMinutes * 60_000
      if (state.race) return send(res, 409, { error: "The race has run: clear the race to use the timer again" })
      if (action === "start") {
        const minutes = body?.minutes === undefined || body?.minutes === null || body?.minutes === "" ? SESSION.timerMinutes : numberOf(body.minutes)
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > SESSION.maxMinutes) return send(res, 400, { error: `Set the timer to a whole number of minutes from 1 to ${SESSION.maxMinutes}` })
        state.clock = { ...openClock(), status: "running", totalMs: minutes * 60_000, endsAt: now + minutes * 60_000 }
      } else if (action === "reset") {
        state.clock = openClock()
      } else if (action === "pause") {
        if (phase !== "play") return send(res, 409, { error: "No timer is running" })
        Object.assign(clock, { status: "paused", remainingMs: Math.max(0, clock.endsAt - now), endsAt: null, pausedAt: now })
      } else if (action === "resume") {
        if (phase !== "paused") return send(res, 409, { error: "The timer is not paused" })
        Object.assign(clock, { status: "running", endsAt: now + (clock.remainingMs || 0), remainingMs: null, pausedAt: null })
      } else if (action === "add") {
        const minutes = numberOf(body?.minutes)
        if (!Number.isInteger(minutes) || minutes === 0 || Math.abs(minutes) > SESSION.maxMinutes) return send(res, 400, { error: "Add or remove whole minutes" })
        const ms = minutes * 60_000
        if (phase === "play") {
          clock.endsAt = Math.min(now + maxMs, clock.endsAt + ms)
          clock.totalMs += ms
          if (clock.endsAt <= now) endPlay("host")
        } else if (phase === "paused") {
          clock.remainingMs = Math.min(maxMs, clock.remainingMs + ms)
          clock.totalMs += ms
          if (clock.remainingMs <= 0) endPlay("host")
        } else if (phase === "ended" && minutes > 0) {
          state.clock = { ...openClock(), status: "running", totalMs: clock.totalMs + ms, endsAt: now + ms }
        } else {
          return send(res, 409, { error: phase === "ended" ? "Time is up: add minutes or start the timer to reopen play" : "Start the timer before adding or removing minutes" })
        }
      } else {
        return send(res, 400, { error: "Start, pause, resume, add to or reset the timer" })
      }
      bump()
      return sendState(res)
    },
    /** The host console starts the race on the host PIN alone; the projector asks for the race password. */
    "POST /api/host/race": (req, res) => {
      if (requireHost(req, res)) return
      return startRace(res, "host")
    },
    "POST /api/race/run": (req, res, { body }) => {
      if (!racePasswordOk(body?.password)) {
        failedPin(req)
        return send(res, 403, { error: "Wrong race password" })
      }
      clearPinFailures(req)
      return startRace(res, "race screen")
    },
    /** The host frees a car's driving seat before the start (a phone that died, a driver who left). */
    "POST /api/host/seat": (req, res, { body }) => {
      if (requireHost(req, res)) return
      const t = team(body?.team)
      if (!t) return send(res, 404, { error: "No such team" })
      if (state.race && Date.now() >= state.race.startsAt) return send(res, 409, { error: "The race has started: the seats are fixed" })
      if (state.seats[t.id]) {
        delete state.seats[t.id]
        bump()
      }
      return sendState(res)
    },
    /** The live race, a few times a second: every car's distance and speed, never the saved state. */
    "GET /api/race/live": (req, res) => send(res, 200, snapshot()),
    /**
     * A driver's browser reports where its car is: { team, token, d, v, ft? }. No PIN: the seat's
     * token is the key. The report is checked against the official clock and what that car could
     * possibly have done; the answer is the live race, so a driver needs no second request.
     */
    "POST /api/race/report": (req, res, { body }) => {
      const race = state.race
      if (!race || race.result) return send(res, 409, { error: "No race is running", ...snapshot() })
      /* Only a team's car has a seat: nobody reports for a computer car. */
      const g = race.grid.find((x) => x.id === body?.team && !x.npc)
      if (!g) return send(res, 404, { error: "That team is not on the grid" })
      if (!holdsSeat(g.id, body?.token)) return send(res, 403, { error: "Another device holds this car's seat" })
      const { reports, lines } = liveRace()
      const now = Date.now()
      const last = reports.get(g.id)
      if (last && (last.ft !== null || now - last.seen < REPORT_MIN_GAP_MS)) return send(res, 200, snapshot())
      if (!lines.has(g.id)) lines.set(g.id, timelineFor(g))
      const t = raceSeconds(now)
      /* Where the car is across the road and whether it has crashed are optional: a page from before they existed still races. */
      const optional = (value) => (value === undefined || value === null ? undefined : typeof value === "boolean" ? Number(value) : numberOf(value))
      const report = { d: numberOf(body?.d), v: numberOf(body?.v), ft: body?.ft === undefined || body?.ft === null ? null : numberOf(body.ft), l: optional(body?.l), x: optional(body?.x) }
      const problem = reportProblem(g, lines.get(g.id), last, report, t)
      if (problem) return send(res, 422, { error: problem, ...snapshot() })
      if (t >= 0) reports.set(g.id, { d: report.d, v: report.v, at: t, ft: report.d >= RACE_DISTANCE ? Math.min(report.ft, t) : null, seen: now, l: report.l === undefined ? undefined : Math.round(report.l * 10) / 10, x: report.x })
      raceTick()
      return send(res, 200, snapshot())
    },
    "POST /api/host/readout": (req, res) => {
      if (requireHost(req, res)) return
      if (!state.race) return send(res, 409, { error: "Run the race before the readouts" })
      if (!state.race.result) return send(res, 409, { error: "The race is still running" })
      if (!state.readout) {
        state.readout = { startedAt: Date.now() }
        bump()
      }
      return sendState(res)
    },
    /** Clearing the race discards its result, releases the grid (entries and seats) and reopens play, untimed. */
    "POST /api/host/unrace": (req, res) => {
      if (requireHost(req, res)) return
      state.race = null
      state.readout = null
      state.seats = {}
      for (const t of state.teams) t.entered = null
      state.clock = openClock()
      bump()
      return sendState(res)
    },
    /**
     * The Solutions Architect rewards a strong design: one upgrade per team per table, and only on
     * a finished table that is in the zone. It adds 1–2% to that table for good. The SA of the
     * table (PIN plus x-station) or the host may add it, until the race starts: a team that has
     * entered can still earn one while it waits on the grid.
     */
    "POST /api/architect/upgrade": (req, res, { body }) => {
      const station = body?.station
      const blocked = architectBlocked(req, station)
      if (blocked) return send(res, blocked[0], { error: blocked[1] })
      const t = team(body?.team)
      if (!t) return send(res, 404, { error: "No such team" })
      const u = upgrade(station, body?.upgrade)
      const problem = upgradeProblem(t, station, u)
      if (problem) return send(res, problem.status, { error: problem.error })
      /* On a linked computer the upgrade also has to reach the main host, which checks the PIN this computer was started with. */
      if (hostNow() && wire.pinRefused) return send(res, 409, { error: "The main host did not accept this computer's Solutions Architect PIN, so upgrades cannot be added from here. Add it on the main host, or start this computer with the main host's PINs." })
      if (queueFull(res)) return
      giveUpgrade(t, station, u, body?.by)
      record({ op: "upgrade", team: t.id, station, upgrade: u.id, by: t.upgrades[station].by, at: t.upgrades[station].at })
      bump()
      return sendState(res)
    },
    /**
     * Linked games, the main host's side: a linked computer sends the changes made on it,
     * { game, ops }, at most SYNC_BATCH at a time. Each goes through the same checks as the public
     * routes and nothing in it is believed: results, seconds and standings are worked out here,
     * from the choices. The answer is this game, whole, so the linked computer can fall in step.
     * `game` must be this game's id: a computer still holding a game from before a restart is told
     * so (`known: false`) and none of its changes is applied.
     */
    "POST /api/sync": (req, res, { body }) => {
      if (hostNow()) return send(res, 409, { error: "This computer is linked to a main host itself, so it cannot be one", linked: true })
      if (!body || typeof body !== "object" || !Array.isArray(body.ops) || body.ops.length > SYNC_BATCH || typeof body.game !== "string" || body.game.length > 64) return send(res, 400, { error: `A sync request is { game, ops }, with ${SYNC_BATCH} changes or fewer` })
      const ops = body.ops.map(cleanOp)
      if (ops.includes(null)) return send(res, 400, { error: "That is not a change this game knows" })
      const known = body.game === state.id
      const results = []
      const done = { changed: false, failed: false }
      let later = ""
      if (known) {
        for (const op of ops) {
          const result = applySynced(req, op, done)
          if (result.later) {
            later = result.later
            break
          }
          results.push(result)
        }
      }
      /* The first changes from a new address: this computer's own screens then say it is a main host. */
      if (linkable && done.changed && !heard.has(clientIp(req)) && heard.size < 64) heard.add(clientIp(req))
      if (done.changed) bump()
      return sendText(res, 200, `{"ok":true,"known":${known},"results":${JSON.stringify(results)},"later":${JSON.stringify(later)},"state":${stateText()}}`)
    },
    /**
     * Link this computer to a main host, or unlink it ({ host: "" }): the address typed into Host
     * controls, saved with the game. Only where MAIN_HOST and main-host.txt set none, and never on
     * a cloud host. From the next answer on, the game here is the main host's.
     */
    "POST /api/host/link": (req, res, { body }) => {
      if (requireHost(req, res)) return
      if (!linkable) return send(res, 409, { error: "A hosted game is a main host: it cannot be linked to another" })
      if (fixed.host) return send(res, 409, { error: `The main host is set by ${fixed.source} on this computer: change it there` })
      const cleaned = cleanMainHost(typeof body?.host === "string" ? body.host : "")
      if (cleaned.error) return send(res, 400, { error: cleaned.error })
      if (cleaned.host !== state.sync.host) {
        state.sync = { ...state.sync, host: cleaned.host, full: true, queue: [] }
        wire = { status: "new", detail: "", version: 0, session: wire.session + 1, later: "", pinRefused: false }
        bump()
        onChange?.()
      }
      return sendState(res)
    },
    "POST /api/host/reset": (req, res) => {
      if (requireHost(req, res)) return
      state = { ...blankState(), sync: { ...blankSync(), host: state.sync.host } }
      heard.clear()
      teamCreates.clear()
      gridActions.clear()
      bump()
      return sendState(res)
    },
  }

  /** On a linked computer the event is run from the main host: these answer with where, and change nothing here. */
  const RUN_ON_MAIN_HOST = new Set(["POST /api/host/team", "POST /api/host/budget", "POST /api/host/timer", "POST /api/host/race", "POST /api/race/run", "POST /api/host/seat", "POST /api/race/report", "POST /api/host/readout", "POST /api/host/unrace", "POST /api/host/reset"])
  const runElsewhere = (res) => send(res, 409, { error: "This computer is linked to a main host: the timer, the teams, the budget, the race and restart are run from there", mainHost: hostNow() })

  function endPlay(by) {
    Object.assign(state.clock, { status: "ended", endsAt: null, remainingMs: 0, endedAt: Date.now(), endedBy: by })
  }

  /**
   * Start the race. Any team that has not entered is entered now with the car it has, so nobody is
   * left out; the grid is the ladder (most seconds found on pole); the lights go out START_LEAD_MS
   * from now. Only this (the grid and the start) is saved until the race is classified.
   */
  function startRace(res, by) {
    if (state.race) return send(res, 409, { error: state.race.result ? "The race has run. The host can clear it to run it again." : "The race has already started" })
    if (!state.teams.length) return send(res, 400, { error: "No teams yet: the race needs at least one team" })
    /* The race can start at any time, with or without a timer: starting it ends play for every table. */
    if (playOpen(state)) endPlay(by)
    const now = Date.now()
    for (const t of state.teams) if (!t.entered) t.entered = { at: now, by: "host" }
    /* Computer cars fill the grid; which ones, and how quick each is, follows from the start time and is saved with the grid. */
    state.race = { format: RACE_FORMAT, startedBy: by, startsAt: now + START_LEAD_MS, grid: buildGrid(state, now + START_LEAD_MS), result: null }
    state.readout = null
    bump()
    return sendState(res)
  }

  /**
   * Move the race on from the clock: nothing runs between requests. Once every car has finished,
   * or the first finisher's grace has passed, the race is classified and saved. A car with no
   * driver, or whose driver has gone quiet, is where its autopilot run says it is.
   */
  function raceTick() {
    /* A linked computer does not run the race: the main host classifies it, and the result arrives with its game. */
    if (!state.race || state.race.result || hostNow()) return
    const ready = prepareLines()
    const t = raceSeconds()
    if (!ready || t <= 0) return
    const over = raceOver(carsAt(t), t)
    if (over === null) return
    state.race.result = { finishedAt: Math.round(state.race.startsAt + over * 1000), classification: classify(state.race.grid, carsAt(over)) }
    bump()
  }

  /** The table's third choice has just locked: it is finished, it scores, and the projector's ticker says so. */
  function finishTable(t, station, at = Date.now()) {
    const board = boardFor(station, t.choices, state.settings.budget)
    t.finished[station] = finishRecord(board, at)
    const name = stationOf(station).name
    if (board.allowed) note(t, station, "found", `${t.name} found ${board.seconds.toFixed(2)} s at ${name}`)
    else note(t, station, "blocked", `${t.name}: not allowed at ${name}, ${breachWords(board)}`)
  }

  /**
   * Expire a running timer from the clock, whenever a request arrives: nothing runs in the
   * background, so a restart, a sleeping laptop or an idle cloud host all keep time the same way.
   * Untimed play never expires.
   */
  function tick() {
    if (state.clock.status === "running" && Date.now() >= state.clock.endsAt) {
      endPlay("time")
      bump()
    }
    raceTick()
  }

  /** Why a team cannot join or change this table right now, or null. Play is open unless time is up or the race has started. */
  function lockReason(t, station) {
    if (state.race) return state.race.result ? "The race has run: decisions are locked" : "The race has started: decisions are locked"
    if (t?.entered) return "Your car is on the grid: it is locked"
    if (phaseOf(state) === "ended") return "Time is up: this table is locked"
    if (station && !state.settings.stations.includes(station)) return "That table is not in play"
    return null
  }

  const teamRoutes = {
    /**
     * One-shot choices: the first tap on a dial locks it. The server accepts each dial once and
     * refuses anything else with a clear 409: a dial already locked, or a table whose three dials
     * are locked. The third lock finishes the table at once: it scores from that moment and can
     * never change. A mixed batch (some accepted, some refused) answers 207 with the reason per key.
     */
    choices: (req, res, t, body) => {
      const station = body?.station
      if (!STATION_IDS.includes(station)) return send(res, 400, { error: "Unknown table" })
      const reason = lockReason(t, station)
      if (reason) return send(res, 409, { error: reason })
      const changes = plainObject(body?.choices)
      const rejected = []
      const reasons = {}
      const refuse = (key, why) => {
        rejected.push(key)
        reasons[key] = why
      }
      let changed = false
      if (queueFull(res)) return
      for (const [key, value] of Object.entries(changes).slice(0, 12)) {
        const why = dialProblem(t, station, key, value)
        if (why) refuse(key, why)
        else {
          setDial(t, station, key, value)
          record({ op: "lock", team: t.id, station, key, value, at: t.touched[station] })
          changed = true
        }
      }
      if (changed && isFinished(t, station)) finishTable(t, station)
      if (changed) bump()
      const payload = { ok: changed, rejected, reasons, locked: lockedDials(t, station), finished: t.finished[station] || null, team: t, version: state.version }
      if (rejected.length && !changed) return send(res, 409, { ...payload, error: reasons[rejected[0]] })
      return send(res, rejected.length ? 207 : 200, payload)
    },
    /**
     * Enter the race: the team decides it has done as many tables as it can. This locks its car:
     * from now on the server refuses its choices, and tables it has not finished stay on the
     * standard setup. It needs at least one finished table, and cannot be undone by the team.
     */
    enter: (req, res, t) => {
      if (state.race) return send(res, 409, { error: lockReason() })
      if (!t.entered) {
        const problem = enterProblem(t)
        if (problem) return send(res, problem.status, { error: problem.error })
        if (gridActionLimited(req)) return send(res, 429, { error: "Too many race entries from this device. Try again in a minute." })
        if (queueFull(res)) return
        t.entered = { at: Date.now(), by: "team" }
        record({ op: "enter", team: t.id, at: t.entered.at })
        bump()
      }
      return send(res, 200, { ok: true, team: t, version: state.version })
    },
    /**
     * The driving seat: one driver per car. The first device to claim it holds it, with a random
     * token only that browser keeps; the game saves the token's hash. The holder can release it;
     * others watch. Seats are fixed from lights out.
     */
    seat: (req, res, t, body) => {
      if (hostNow()) return runElsewhere(res)
      if (state.race && (state.race.result || Date.now() >= state.race.startsAt)) return send(res, 409, { error: "The race has started: the seats are fixed" })
      const seat = state.seats[t.id]
      const mine = holdsSeat(t.id, body?.token)
      if (body?.action === "release") {
        if (seat && !mine) return send(res, 403, { error: "Another device holds this car's seat" })
        if (seat) {
          delete state.seats[t.id]
          bump()
        }
        return send(res, 200, { ok: true, seat: false })
      }
      if (body?.action !== "claim") return send(res, 400, { error: "Claim or release the seat" })
      if (mine) return send(res, 200, { ok: true, seat: true, token: body.token })
      if (seat) return send(res, 409, { error: "Another device is already driving for this team. You can watch from here." })
      if (gridActionLimited(req)) return send(res, 429, { error: "Too many seat changes from this device. Try again in a minute." })
      const token = randomBytes(16).toString("hex")
      state.seats[t.id] = { hash: seatHash(token), at: Date.now() }
      bump()
      return send(res, 200, { ok: true, seat: true, token })
    },
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://local")
    const query = url.searchParams
    try {
      if (url.pathname.startsWith("/api/")) {
        tick()
        const key = `${req.method} ${url.pathname}`
        /* The polls every screen sends: answered first, before anything is read or worked out. */
        if (key === "GET /api/state" || key === "GET /api/race/live") return routes[key](req, res, { query })
        let body = null
        if (req.method === "POST") body = await readJson(req)
        if (protectedRoute(key) && pinRateLimited(req)) {
          res.setHeader("retry-after", String(Math.ceil(PIN_FAILURE_WINDOW_MS / 1000)))
          return send(res, 429, { error: "Too many failed PIN attempts. Try again in five minutes." })
        }
        if (hostNow() && RUN_ON_MAIN_HOST.has(key)) return runElsewhere(res)
        if (routes[key]) return routes[key](req, res, { body, query })
        const match = url.pathname.match(/^\/api\/teams\/([a-z0-9]{1,8})\/(choices|enter|seat)$/)
        if (match && req.method === "POST") {
          const t = team(match[1])
          if (!t) return send(res, 404, { error: "No such team" })
          return teamRoutes[match[2]](req, res, t, body)
        }
        if (key === "GET /api/health") return send(res, 200, { ok: true, app: "podium", version: state.version, teams: state.teams.length, phase: phaseOf(state), pid: process.pid, ...(hostNow() ? { link: wire.status, waiting: state.sync.queue.length } : {}) })
        return send(res, 404, { error: "Not found" })
      }
      return serveStatic(url.pathname, res)
    } catch (err) {
      if (err.status) return send(res, err.status, { error: err.message })
      console.error("[podium]", err)
      return send(res, 500, { error: "Server error" })
    }
  }

  /* `close` is kept for callers that stop an app: nothing runs in the background, so there is nothing to stop. */
  return { handle, save, getState: () => state, close: () => {}, link }
}

function sendText(res, status, text) {
  res.writeHead(status, { "content-type": TYPES[".json"], "cache-control": "no-store", ...SAFE_HEADERS })
  res.end(text)
}
const send = (res, status, payload) => sendText(res, status, JSON.stringify(payload))

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on("data", (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("Request too large"), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      if (!chunks.length) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")))
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }))
      }
    })
    req.on("error", reject)
  })
}

async function serveStatic(pathname, res) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return send(res, 400, { error: "Bad path" })
  }
  if (decoded.includes("\0")) return send(res, 400, { error: "Bad path" })
  const clean = normalize(decoded).replace(/^([/\\])+/, "")
  let path = join(PUBLIC, clean || "index.html")
  if (path !== PUBLIC && !path.startsWith(PUBLIC + sep)) return send(res, 403, { error: "Forbidden" })
  try {
    if ((await stat(path)).isDirectory()) path = join(path, "index.html")
    const data = await readFile(path)
    res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream", "cache-control": "no-cache", ...SAFE_HEADERS })
    res.end(data)
  } catch {
    send(res, 404, { error: "Not found" })
  }
}

function lanAddresses(networkInterfaces) {
  let ifaces
  try {
    ifaces = networkInterfaces()
  } catch (err) {
    console.error(`[podium] Could not list network interfaces (${err.code || err.message}).`)
    return []
  }
  return Object.values(ifaces)
    .flat()
    .filter((i) => i && (i.family === "IPv4" || i.family === 4) && !i.internal)
    .map((i) => i.address)
}

function isDirectRun() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return import.meta.url === pathToFileURL(resolve(entry)).href
  } catch {
    return false
  }
}

if (isDirectRun()) {
  /* Only a server run directly needs a port, a browser and the network: these are loaded here, not on import. */
  const { createServer } = await import("node:http")
  const { spawn } = await import("node:child_process")
  const { networkInterfaces } = await import("node:os")
  const lan = process.argv.includes("--lan")
  const port = Number(process.env.PORT) || 8080
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`[podium] PORT must be a whole number from 1 to 65535 (got "${process.env.PORT}"). Example: PORT=8080 npm start`)
    process.exit(1)
  }
  const bind = bindAddress()
  /* Open the game in the default browser. The launchers ask for it (PODIUM_OPEN=1): the server knows the moment it is ready. */
  const openBrowser = (url) => {
    if (process.env.PODIUM_NO_OPEN) return
    const [command, args, options] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url], { windowsHide: true }] : [process.platform === "darwin" ? "open" : "xdg-open", [url], { detached: true }]
    try {
      spawn(command, args, { stdio: "ignore", ...options }).on("error", () => {}).unref()
    } catch {}
  }
  /* The main host this computer is linked to, if any: MAIN_HOST, then main-host.txt beside this file (Host controls can set one when neither does). */
  const hostFile = join(ROOT, "main-host.txt")
  const configured = mainHostFrom({ file: existsSync(hostFile) ? readFileSync(hostFile, "utf8") : "" })
  /* A container on a cloud host (HOST is set) is a main host, like the hosted game: it never links to another. */
  const linkable = !hostFromEnv()
  const app = createApp({ dataDir: process.env.DATA_DIR || join(ROOT, "data"), mainHost: linkable ? configured : undefined })
  const server = createServer(app.handle)
  server.on("error", async (err) => {
    if (err.code === "EADDRINUSE") {
      const url = `http://localhost:${port}/`
      const running = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) })
        .then((res) => res.json())
        .then((body) => body?.app === "podium")
        .catch(() => false)
      if (running) {
        console.log(`[podium] Podium is already running at ${url} (the background service or another window). Opening it.`)
        if (process.platform === "darwin" || process.env.PODIUM_OPEN) openBrowser(url)
        process.exit(0)
      }
      console.error(`[podium] Port ${port} is used by another program.${process.platform === "win32" ? "" : ` See it with: lsof -nP -iTCP:${port} -sTCP:LISTEN`}`)
      console.error(`[podium] Stop that program (or restart this computer), or pick another port: PORT=8181 npm start`)
    } else if (err.code === "EACCES") {
      console.error(`[podium] This computer will not allow port ${port}. Use a port above 1024: PORT=8080 npm start`)
    } else if (lan) {
      console.error(`[podium] Could not open a LAN address (${err.code || err.message}). Stay on this computer instead: npm start`)
    } else {
      console.error(`[podium] Could not start: ${err.message}`)
    }
    process.exit(1)
  })
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      console.log(`[podium] ${new Date().toISOString()} ${signal} received (pid ${process.pid}): state saved, stopping`)
      app.save()
      server.close()
      process.exit(0)
    })
  }
  server.listen(port, bind, () => {
    const base = `http://localhost:${port}`
    console.log(`[podium] ${new Date().toISOString()} Podium 2027 is running on this computer (pid ${process.pid}).`)
    console.log(`[podium] Landing     ${base}/`)
    console.log(`[podium] Host console ${base}/host.html`)
    console.log(`[podium] Projector    ${base}/race.html`)
    for (const station of STATIONS) console.log(`[podium] ${station.name.padEnd(28)} ${base}/station.html?station=${station.id}`)
    if (lan) {
      const ips = lanAddresses(networkInterfaces)
      if (!ips.length) {
        console.error(`[podium] No LAN address found (Wi-Fi off, VPN, or this computer blocked the interface list). iPads cannot join.`)
        console.error(`[podium] On this computer, use the localhost links above. For the room, join Wi-Fi and run npm run start:lan again.`)
      } else {
        for (const ip of ips) console.log(`[podium] iPads        http://${ip}:${port}/`)
      }
    } else {
      console.log(`[podium] Localhost only. For iPads on the same Wi-Fi, stop this and run: npm run start:lan`)
    }
    if (hostFromEnv()) console.log(`[podium] Listening on ${bind}:${port} (HOST from the environment: a cloud host or container).`)
    console.log(`[podium] Failed PINs are counted per visitor address: ${proxySummary()}.`)
    console.log(`[podium] PINs in use: ${pinSummary()}. Values are never printed (the default is the event PIN in the README).`)
    if (linkable && configured.error) console.error(`[podium] ${configured.source} holds an address Podium cannot use. ${configured.error}.`)
    /* The link loop lives in its own file, loaded here and nowhere else: a cloud host never has it. */
    if (linkable) {
      import(pathToFileURL(join(ROOT, "link.mjs")).href)
        .then(({ startLink }) => startLink(app, { pin: () => resolvePins().leader, log: (line) => console.log(`[podium] ${line}`) }))
        .catch((err) => console.error(`[podium] Could not start the link to a main host: ${err.message}. Results stay on this computer.`))
    }
    if (process.env.PODIUM_OPEN) openBrowser(`${base}/`)
  })
}
