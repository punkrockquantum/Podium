/**
 * Podium game server: serves the iPad app and keeps one shared game state.
 * No dependencies. `node server.mjs` (localhost) or `node server.mjs --lan` (every iPad on the Wi-Fi).
 *
 * Env: PORT (8080), HOST_PIN, LEADER_PIN (the Solutions Architect PIN), RACE_PIN, DATA_DIR (./data).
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
 */
import { readFile, stat } from "node:fs/promises"
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs"
import { join, normalize, extname, dirname, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Buffer } from "node:buffer"
import { isIP } from "node:net"
import { randomUUID, timingSafeEqual, createHash } from "node:crypto"
import { STATIONS, TEAM_COLORS, SESSION, BUDGET_LEVELS, DEFAULT_BUDGET, MAX_TEAMS, TEAM_NAME_MAX, RECENT_MAX, budgetFor, validChoice, decision, upgrade } from "./public/js/catalog.js"
import { evaluate, effectiveTeam, boardFor, lockedDials, isFinished, standings } from "./public/js/model.js"
import { runRace, systemScore } from "./public/js/race.js"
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
  }
}

/** The shape of a saved race result. A save holding any other shape has its race cleared on load. */
export const RACE_FORMAT = 2
const TEAM_KEYS = ["choices", "touched", "finished", "upgrades"]

const blankTeam = (id, name, color) => ({ id, name, color, ...Object.fromEntries(TEAM_KEYS.map((key) => [key, {}])) })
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
  const team = { id: saved.id, name: saved.name, color: saved.color, ...Object.fromEntries(TEAM_KEYS.map((key) => [key, { ...plainObject(saved[key]) }])) }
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
    if (typeof team.id !== "string" || !/^[a-z0-9]{1,8}$/.test(team.id) || seen.has(team.id)) team.id = `t${++last}`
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
  const race = saved.race && typeof saved.race === "object" && saved.race.format === RACE_FORMAT ? saved.race : null
  const staleRace = Boolean(saved.race) && !race
  const budget = budgetOf(saved.settings?.budget)
  const teams = saved.teams.filter((team) => team && typeof team === "object").map((team) => ({ ...team }))
  const teamSeq = migrateTeamIdentity(teams, saved.teamSeq)
  const loaded = {
    id: typeof saved.id === "string" && saved.id ? saved.id : base.id,
    version: Number.isInteger(saved.version) && saved.version > 0 ? saved.version : base.version,
    settings: { budget, stations: stations.length ? stations : [...STATION_IDS] },
    clock: staleRace ? openClock() : migrateClock(saved.clock, Boolean(race)),
    readout: race && saved.readout ? { startedAt: Number(saved.readout.startedAt) || Date.now() } : null,
    teams: teams.map((team) => migrateTeam(team, budget)),
    teamSeq,
    race,
    recent: [],
  }
  loaded.recent = migrateRecent(saved.recent, loaded.teams)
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
 */
export function createApp({ dataDir = join(ROOT, "data"), env = process.env, store = fileStore(dataDir) } = {}) {
  const { host: hostPin, leader: architectPin, race: racePin } = resolvePins(env)
  let state = loadState(store)
  const save = () => store.save(state)
  const bump = () => {
    state.version += 1
    save()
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
  const team = (id) => state.teams.find((t) => t.id === id)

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
    if (sent.id !== state.id || sent.version !== state.version) sent = { id: state.id, version: state.version, json: JSON.stringify(state) }
    return `${sent.json.slice(0, -1)},"now":${Date.now()}}`
  }
  const sendState = (res) => sendText(res, 200, stateText())

  /** The ladder with every table's board, worked out once per version (the race and the upgrade checks read it). */
  let scored = { id: "", version: 0, rows: [] }
  const ladder = () => {
    if (scored.id !== state.id || scored.version !== state.version) scored = { id: state.id, version: state.version, rows: standings(state) }
    return scored.rows
  }

  /** One line for the projector's ticker, newest first, capped. */
  const note = (t, station, kind, text) => {
    state.recent = [{ at: Date.now(), team: t.id, station, kind, text }, ...state.recent].slice(0, RECENT_MAX)
  }
  /** "over the CapEx cap" or "breaks FIA 5.2": why a finished board is not allowed. */
  const breachWords = (board) => {
    const b = board.breaches[0]
    return b.kind === "fia" ? `breaks FIA ${b.rule}` : `${b.title.charAt(0).toLowerCase()}${b.title.slice(1)}`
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
      const closed = lockReason()
      if (closed) return send(res, 409, { error: closed })
      const checked = checkTeamName(body?.name)
      if (checked.error) return send(res, checked.status, { error: checked.error })
      if (state.teams.length >= MAX_TEAMS) return send(res, 409, { error: `All ${MAX_TEAMS} team places are taken. Pick your team from the list, or ask the host to remove one.` })
      if (teamCreateLimited(req)) return send(res, 429, { error: "Too many new teams from this device. Pick your team from the list, or try again in a few minutes." })
      countTeamCreate(req)
      state.teamSeq += 1
      const t = blankTeam(`t${state.teamSeq}`, checked.name, freeColor(state.teams))
      state.teams.push(t)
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
    /** The host console runs the race on the host PIN alone; the projector asks for the race password. */
    "POST /api/host/race": (req, res, { body }) => {
      if (requireHost(req, res)) return
      return startRace(res, body, "host")
    },
    "POST /api/race/run": (req, res, { body }) => {
      if (!racePasswordOk(body?.password)) {
        failedPin(req)
        return send(res, 403, { error: "Wrong race password" })
      }
      clearPinFailures(req)
      return startRace(res, body, "race screen")
    },
    "POST /api/host/readout": (req, res) => {
      if (requireHost(req, res)) return
      if (!state.race) return send(res, 409, { error: "Run the race before the readouts" })
      if (!state.readout) {
        state.readout = { startedAt: Date.now() }
        bump()
      }
      return sendState(res)
    },
    /** Clearing the race discards its result and reopens play, untimed. */
    "POST /api/host/unrace": (req, res) => {
      if (requireHost(req, res)) return
      state.race = null
      state.readout = null
      state.clock = openClock()
      bump()
      return sendState(res)
    },
    /**
     * The Solutions Architect rewards a strong design: one upgrade per team per table, and only on
     * a finished table that is in the zone. It adds 1–2% to that table for good. The SA of the
     * table (PIN plus x-station) or the host may add it, until the race has run.
     */
    "POST /api/architect/upgrade": (req, res, { body }) => {
      const station = body?.station
      const blocked = architectBlocked(req, station)
      if (blocked) return send(res, blocked[0], { error: blocked[1] })
      const t = team(body?.team)
      if (!t) return send(res, 404, { error: "No such team" })
      const u = upgrade(station, body?.upgrade)
      if (!u) return send(res, 400, { error: "Pick one of this table's upgrades" })
      if (state.race) return send(res, 409, { error: "The race has run: upgrades are closed" })
      const result = ladder().find((row) => row.team.id === t.id).tables[station]
      if (!result?.finished) return send(res, 409, { error: "This team has not finished this table" })
      if (!result.inZone) return send(res, 409, { error: `This table is not in the zone (${result.board.allowed ? "off target" : breachWords(result.board)}), so it cannot be upgraded` })
      if (t.upgrades[station]) return send(res, 409, { error: "This team already has its upgrade at this table" })
      t.upgrades[station] = { id: u.id, gain: u.gain, at: Date.now(), by: oneLine(body?.by, 40) || stationOf(station).architect }
      note(t, station, "upgrade", `${t.name} earned an upgrade at ${stationOf(station).name}`)
      bump()
      return sendState(res)
    },
    "POST /api/host/reset": (req, res) => {
      if (requireHost(req, res)) return
      state = blankState()
      teamCreates.clear()
      bump()
      return sendState(res)
    },
  }

  function endPlay(by) {
    Object.assign(state.clock, { status: "ended", endsAt: null, remainingMs: 0, endedAt: Date.now(), endedBy: by })
  }

  /** The race uses finished tables only: everything else races on the standard setup and finds 0.00 s. */
  function startRace(res, body, by) {
    if (state.race) return send(res, 409, { error: "The race has run. The host can clear it to run it again." })
    if (!state.teams.length) return send(res, 400, { error: "No teams yet: the race needs at least one team" })
    /* The race can run at any time, with or without a timer: running it ends play for every table. */
    if (playOpen(state)) endPlay(by)
    const seed = oneLine(body?.seed, 64) || `${state.id}-${Date.now()}`
    const stations = state.settings.stations
    const entries = ladder().map(({ team: t, tables, seconds }) => {
      const raced = effectiveTeam(t, stations)
      const evaluation = evaluate(raced, state.settings.budget, stations)
      const pitch = Object.fromEntries(raced.finished.map((id) => [id, tables[id].points]))
      return { id: t.id, name: t.name, color: t.color, pitch, notPlayed: raced.notPlayed, system: systemScore(evaluation, stations), seconds, evaluation }
    })
    state.race = { format: RACE_FORMAT, seed, ranAt: Date.now(), ranBy: by, budget: state.settings.budget, result: runRace(entries, seed, stations) }
    state.readout = null
    bump()
    return sendState(res)
  }

  /** The table's third choice has just locked: it is finished, it scores, and the projector's ticker says so. */
  function finishTable(t, station) {
    const board = boardFor(station, t.choices, state.settings.budget)
    t.finished[station] = finishRecord(board, Date.now())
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
  }

  /** Why a team cannot join or change this table right now, or null. Play is open unless time is up or the race has run. */
  function lockReason(t, station) {
    if (state.race) return "The race has run: decisions are locked"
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
      for (const [key, value] of Object.entries(changes).slice(0, 12)) {
        const d = decision(key)
        if (!d || d.station !== station || !validChoice(key, value)) refuse(key, "That is not a setting on this table")
        else if (isFinished(t, station)) refuse(key, "This table is finished: its three choices are final")
        else if (t.choices[key] !== undefined) refuse(key, "That choice is locked: one tap decides it")
        else {
          t.choices[key] = value
          t.touched[station] = Date.now()
          changed = true
        }
      }
      if (changed && isFinished(t, station)) finishTable(t, station)
      if (changed) bump()
      const payload = { ok: changed, rejected, reasons, locked: lockedDials(t, station), finished: t.finished[station] || null, team: t, version: state.version }
      if (rejected.length && !changed) return send(res, 409, { ...payload, error: reasons[rejected[0]] })
      return send(res, rejected.length ? 207 : 200, payload)
    },
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://local")
    const query = url.searchParams
    try {
      if (url.pathname.startsWith("/api/")) {
        tick()
        const key = `${req.method} ${url.pathname}`
        /* The poll every screen sends once a second: answered first, before anything is read or worked out. */
        if (key === "GET /api/state") return routes[key](req, res, { query })
        let body = null
        if (req.method === "POST") body = await readJson(req)
        if (protectedRoute(key) && pinRateLimited(req)) {
          res.setHeader("retry-after", String(Math.ceil(PIN_FAILURE_WINDOW_MS / 1000)))
          return send(res, 429, { error: "Too many failed PIN attempts. Try again in five minutes." })
        }
        if (routes[key]) return routes[key](req, res, { body, query })
        const match = url.pathname.match(/^\/api\/teams\/([a-z0-9]{1,8})\/(choices)$/)
        if (match && req.method === "POST") {
          const t = team(match[1])
          if (!t) return send(res, 404, { error: "No such team" })
          return teamRoutes[match[2]](req, res, t, body)
        }
        if (key === "GET /api/health") return send(res, 200, { ok: true, app: "podium", version: state.version, teams: state.teams.length, phase: phaseOf(state), pid: process.pid })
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
  return { handle, save, getState: () => state, close: () => {} }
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
  const app = createApp({ dataDir: process.env.DATA_DIR || join(ROOT, "data") })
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
        if (process.platform === "darwin" && !process.env.PODIUM_NO_OPEN) spawn("open", [url], { stdio: "ignore", detached: true }).unref()
        process.exit(0)
      }
      console.error(`[podium] Port ${port} is used by another program. See it with: lsof -nP -iTCP:${port} -sTCP:LISTEN`)
      console.error(`[podium] Stop that program, or pick another port: PORT=8181 npm start`)
    } else if (err.code === "EACCES") {
      console.error(`[podium] This Mac will not allow port ${port}. Use a port above 1024: PORT=8080 npm start`)
    } else if (lan) {
      console.error(`[podium] Could not open a LAN address (${err.code || err.message}). Stay on this Mac instead: npm start`)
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
    console.log(`[podium] ${new Date().toISOString()} Podium 2027 is running on this Mac (pid ${process.pid}).`)
    console.log(`[podium] Landing     ${base}/`)
    console.log(`[podium] Host console ${base}/host.html`)
    console.log(`[podium] Projector    ${base}/race.html`)
    for (const station of STATIONS) console.log(`[podium] ${station.name.padEnd(28)} ${base}/station.html?station=${station.id}`)
    if (lan) {
      const ips = lanAddresses(networkInterfaces)
      if (!ips.length) {
        console.error(`[podium] No LAN address found (Wi-Fi off, VPN, or this Mac blocked the interface list). iPads cannot join.`)
        console.error(`[podium] On this Mac, use the localhost links above. For the room, join Wi-Fi and run npm run start:lan again.`)
      } else {
        for (const ip of ips) console.log(`[podium] iPads        http://${ip}:${port}/`)
      }
    } else {
      console.log(`[podium] Localhost only. For iPads on the same Wi-Fi, stop this and run: npm run start:lan`)
    }
    if (hostFromEnv()) console.log(`[podium] Listening on ${bind}:${port} (HOST from the environment: a cloud host or container).`)
    console.log(`[podium] Failed PINs are counted per visitor address: ${proxySummary()}.`)
    console.log(`[podium] PINs in use: ${pinSummary()}. Values are never printed (the default is the event PIN in the README).`)
  })
}
