/**
 * The driver's page: one member of each team drives the car the team built. One control, learnable
 * in ten seconds: hold anywhere (or hold Space) to accelerate, release to brake. The car steers
 * itself; a braking cue from the pit wall says when to lift.
 *
 * This browser simulates its own car with the shared physics (physics.js), reports its position a
 * few times a second, and draws everyone else from the live snapshot those reports return. Without
 * the seat it watches the team's car instead. Before the start the driver can practise.
 */
import * as C from "/js/catalog.js"
import { TRACK, LAP_M, pointAt } from "/js/track.js"
import { carSetup, createCar, step, autopilot, brakeCue, DT, RACE_M, RACE_LAPS } from "/js/physics.js"
import { carFor } from "/js/car.js"
import { carBars } from "/js/carview.js"
import { runningOrder, LIGHTS } from "/js/raceday.js"
import { raceTime } from "/js/report.js"
import { el, post, watchState, gameClock, installErrorLogging, instructionsButton, button, patchSlot, setText, qrImage, WORDS, mainHostOf, mainHostUp, hostLabel } from "/js/ui.js"

installErrorLogging("driver")

const params = new URLSearchParams(location.search)
const app = document.getElementById("app")
const view = document.getElementById("driveView")
const road = document.getElementById("road")
const mini = document.getElementById("miniMap")
const hud = Object.fromEntries(["hudPos", "hudOf", "hudLap", "hudGap", "hudSpeed", "lights", "cue", "cueWord", "cueSub", "cueBar", "driveNote", "driveExit"].map((id) => [id, document.getElementById(id)]))
document.getElementById("tools").replaceChildren(instructionsButton("driver"))

/** How often the driver's browser reports (and reads the live race), and how often a spectator reads it. */
const REPORT_MS = 250
const WATCH_MS = 300
/** If the page falls this far behind the race clock (a hidden tab), the autopilot drives the gap, as the server's does. */
const CATCH_UP_S = 0.5
const KMH = 3.6

let state = null
let offset = 0
let teamId = params.get("team") || ""
/** This browser's seat token for this game and team, if it holds the seat. */
let token = ""
let shape = ""
/** The car this browser simulates (the race, or practice), and the setup it runs on. */
let mine = null
let setup = null
let practising = false
/** The last live snapshot: every car's distance and speed, and when it was taken (server time). */
let snap = null
let lastSend = 0
let refused = 0
/** When the game last answered this page during the race: a driver whose connection drops is told so. */
let lastAnswer = Date.now()
const LOST_MS = 2500
/** Where each car was last drawn, so cars glide between snapshots. */
const shown = new Map()

const toast = (text) => {
  const node = el("div", { class: "toast" }, text)
  document.body.append(node)
  setTimeout(() => node.remove(), 2600)
}
const seatKey = () => `podium-seat-${state.id}-${teamId}`
const serverNow = () => Date.now() + offset
const team = () => state?.teams.find((t) => t.id === teamId) || null
const entry = () => state?.race?.grid.find((g) => g.id === teamId) || null
const raceT = () => (serverNow() - state.race.startsAt) / 1000
const driving = () => Boolean(state?.race && !state.race.result && token && entry())

const watcher = watchState((next, off) => {
  state = next
  offset = off
  if (!gameClock(state)) return
  token = teamId ? localStorage.getItem(seatKey()) || "" : ""
  /* A seat the game no longer knows (the host freed it, or the race was cleared) is not ours any more. */
  if (token && !state.seats?.[teamId]) {
    localStorage.removeItem(seatKey())
    token = ""
  }
  render()
})

/* ------------------------------------------------------------ the one control */

const input = { pointers: new Set(), space: false, get down() { return this.pointers.size > 0 || this.space } }
const onView = (e) => !view.classList.contains("hidden") && !e.target.closest?.("button, a")
view.addEventListener("pointerdown", (e) => {
  if (!onView(e)) return
  input.pointers.add(e.pointerId)
  e.preventDefault()
})
for (const type of ["pointerup", "pointercancel", "pointerleave"]) window.addEventListener(type, (e) => input.pointers.delete(e.pointerId))
window.addEventListener("blur", () => { input.pointers.clear(); input.space = false })
window.addEventListener("keydown", (e) => {
  if (e.code !== "Space" || view.classList.contains("hidden")) return
  input.space = true
  e.preventDefault()
})
window.addEventListener("keyup", (e) => { if (e.code === "Space") input.space = false })
/* While driving nothing may scroll, zoom, select or open a menu under the driver's thumb. */
for (const type of ["touchmove", "gesturestart", "contextmenu", "selectstart", "dblclick"]) view.addEventListener(type, (e) => e.preventDefault(), { passive: false })

/* ------------------------------------------------------------ the lobby: choose a team, take the seat, see the car */

function renderChooser() {
  if (shape !== "choose") {
    shape = "choose"
    app.replaceChildren(el("div", { class: "workspace-single" }, el("div", { class: "panel step-zero" },
      el("h2", {}, "Who are you driving for?"), el("p", { class: "muted" }, "One member of each team drives the car the team built. Tap your team."),
      el("div", { id: "driveTeams" }))))
  }
  patchSlot(document.getElementById("driveTeams"), JSON.stringify(state.teams.map((t) => [t.id, t.name, t.color, Boolean(state.seats?.[t.id])])), () => (state.teams.length
    ? el("div", { class: "team-grid" }, state.teams.map((t) => el("button", { class: "team-button", "data-team": t.id, onclick: () => chooseTeam(t.id) }, el("i", { style: `background:${t.color}` }), el("b", {}, t.name), el("span", {}, state.seats?.[t.id] ? "Has a driver: you can watch" : "Needs a driver"))))
    : el("p", { class: "muted", id: "noTeams" }, "No teams yet. Teams add themselves on the table iPads.")))
}

function chooseTeam(id) {
  teamId = id
  history.replaceState(null, "", `${location.pathname}?team=${encodeURIComponent(id)}`)
  token = localStorage.getItem(seatKey()) || ""
  shape = ""
  render()
}

async function seat(action) {
  try {
    const res = await post(`/api/teams/${teamId}/seat`, { action, token }, false)
    token = res.seat ? res.token : ""
    if (token) localStorage.setItem(seatKey(), token)
    else localStorage.removeItem(seatKey())
    watcher.refresh()
    render()
  } catch (err) {
    toast(err.message)
    watcher.refresh()
  }
}

function renderLobby(t) {
  if (shape !== `lobby:${t.id}`) {
    shape = `lobby:${t.id}`
    app.replaceChildren(el("div", { class: "workspace-single" },
      el("section", { class: "panel drive-lobby", id: "driveLobby" },
        el("div", { class: "hub-team" }, el("i", { style: `background:${t.color}` }), el("h2", { id: "driveTeam" }, t.name),
          el("a", { class: "btn small-btn quiet link-btn", href: "/station.html", id: "backToHub" }, WORDS.teamHub)),
        el("div", { id: "seatSlot" }),
        el("ol", { class: "drive-how", id: "driveHow" },
          el("li", {}, el("b", {}, "Hold anywhere"), " (or hold Space) to accelerate. ", el("b", {}, "Release to brake.")),
          el("li", {}, "The car steers itself. Every corner has a speed: arrive too fast and the car runs wide and loses time."),
          el("li", {}, "When the pit wall says ", el("b", {}, "LIFT"), ", let go. Three laps. Most seconds found starts on pole.")),
        el("h3", {}, "Your car"), el("div", { id: "carSlot" }))))
  }
  const seatHeld = Boolean(state.seats?.[t.id])
  const raceOn = Boolean(state.race)
  patchSlot(document.getElementById("seatSlot"), JSON.stringify([seatHeld, Boolean(token), raceOn, Boolean(t.entered)]), () => {
    const status = t.entered ? "Your team is on the grid. The host starts the race when the room is ready." : "Your team has not entered yet: enter from the team hub, or the host's start enters you with the car you have."
    if (token) return el("div", { class: "seat mine", id: "seatMine" },
      el("b", {}, "You are the driver."), el("span", {}, status),
      el("div", { class: "actions" },
        el("button", { class: "btn primary big-btn", id: "practise", onclick: startPractice }, "Practise while you wait"),
        el("button", { class: "btn small-btn quiet", id: "releaseSeat", onclick: () => seat("release") }, "Give up the seat")))
    if (seatHeld) return el("div", { class: "seat taken", id: "seatTaken" }, el("b", {}, "Another device is driving for this team."), el("span", {}, "You will watch the race from here. The driver can give up the seat, or the host can free it."))
    return el("div", { class: "seat free", id: "seatFree" },
      el("b", {}, "This car has no driver yet."), el("span", {}, `${status} Without a driver the autopilot races it.`),
      el("button", { class: "btn primary big-btn", id: "claimSeat", onclick: () => seat("claim") }, "Take the wheel"))
  })
  const car = carFor(t, state.settings.budget, state.settings.stations)
  patchSlot(document.getElementById("carSlot"), JSON.stringify(car.attributes.map((a) => [a.id, a.pct, a.reason])), () => carBars(car))
}

function renderResult(t) {
  const row = state.race.result.classification.find((c) => c.id === t.id)
  const key = `result:${t.id}:${state.race.startsAt}`
  if (shape === key) return
  shape = key
  const time = raceTime(row?.time)
  app.replaceChildren(el("div", { class: "workspace-single" }, el("section", { class: "panel drive-lobby", id: "driveResult" },
    el("div", { class: "hub-team" }, el("i", { style: `background:${t.color}` }), el("h2", {}, t.name)),
    row ? el("div", { class: "hub-stats" },
      el("div", { class: "hub-stat big" }, el("b", { id: "resultPos" }, `P${row.position}`), el("span", {}, `of ${state.race.result.classification.length} in the race`)),
      el("div", { class: "hub-stat" }, el("b", {}, time), el("span", {}, row.driver ? "driven" : "on autopilot")),
      el("div", { class: "hub-stat" }, el("b", {}, `P${row.grid}`), el("span", {}, "on the grid"))) : el("p", {}, "This team did not race."),
    el("a", { class: "btn primary big-btn link-btn", id: "readoutLink", href: `/race.html?team=${encodeURIComponent(t.id)}` }, "Open your readout"))))
}

/* ------------------------------------------------------------ the driving view */

const trackM = { xs: Float64Array.from(TRACK.xs, (x) => x * TRACK.scale), ys: Float64Array.from(TRACK.ys, (y) => y * TRACK.scale) }
const ROAD_M = 13
let miniBase = null

function sizeCanvas() {
  const ratio = Math.min(2, window.devicePixelRatio || 1)
  const w = Math.max(1, Math.round(road.clientWidth * ratio))
  const h = Math.max(1, Math.round(road.clientHeight * ratio))
  if (road.width !== w || road.height !== h) {
    road.width = w
    road.height = h
  }
}

/** The whole circuit, once, for the corner map. */
function miniTrack() {
  if (miniBase) return miniBase
  const c = document.createElement("canvas")
  c.width = mini.width
  c.height = mini.height
  const g = c.getContext("2d")
  const s = Math.min((c.width - 12) / 1000, (c.height - 12) / 600)
  g.translate(6, 6)
  g.scale(s, s)
  g.beginPath()
  for (let i = 0; i <= TRACK.n; i++) g.lineTo(TRACK.xs[i % TRACK.n], TRACK.ys[i % TRACK.n])
  g.strokeStyle = "#8b93a3"
  g.lineWidth = 9
  g.lineJoin = "round"
  g.stroke()
  miniBase = { canvas: c, s }
  return miniBase
}

/** Every car to draw: this browser's own car where the physics has it, the others gliding towards where the snapshot says they are. */
function carsNow(now) {
  const grid = state.race?.grid || []
  const cars = []
  const age = snap ? Math.min(0.8, Math.max(0, (now - snap.now) / 1000)) : 0
  for (const g of grid) {
    if (mine && g.id === teamId && (driving() || practising)) {
      cars.push({ id: g.id, d: mine.dist, v: mine.v, f: mine.finishT, me: true, g })
      continue
    }
    const c = snap?.cars?.find((x) => x.id === g.id)
    const target = c ? (c.f !== null ? RACE_M : Math.min(RACE_M, c.d + c.v * Math.min(1, c.m === "d" ? age + Math.max(0, snap.t - (c.at ?? snap.t)) : age))) : -g.slot * 8
    const prev = shown.get(g.id)
    const d = prev === undefined || Math.abs(target - prev) > 60 ? target : prev + (target - prev) * 0.25
    shown.set(g.id, d)
    cars.push({ id: g.id, d, v: c?.v || 0, f: c?.f ?? null, me: g.id === teamId, g })
  }
  return cars
}

function draw(now) {
  sizeCanvas()
  const g = road.getContext("2d")
  const w = road.width
  const h = road.height
  const cars = practising ? [{ id: teamId, d: mine.dist, v: mine.v, f: mine.finishT, me: true, g: { color: team()?.color || "#e10600", name: team()?.name || "" } }] : carsNow(now)
  const me = cars.find((c) => c.me) || cars[0]
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.fillStyle = "#0d1a12"
  g.fillRect(0, 0, w, h)
  if (!me) return { cars, cue: null, me: null }
  const at = pointAt(me.d)
  /* Closer in when slow, further out at speed: the faster the car, the more road ahead. */
  const zoom = (Math.max(w, h) / 190) * (w > h ? 1.2 : 1) * (1 - 0.3 * Math.min(1, me.v / 88))
  /* The car sits low on the screen pointing up: the road ahead fills the view. */
  g.translate(w / 2, h * 0.72)
  g.rotate(-at.heading - Math.PI / 2)
  g.scale(zoom, zoom)
  g.translate(-at.x * TRACK.scale, -at.y * TRACK.scale)
  const i0 = Math.floor((((me.d / TRACK.ds) % TRACK.n) + TRACK.n) % TRACK.n)
  const path = (from, to) => {
    g.beginPath()
    for (let k = from; k <= to; k++) {
      const i = (((i0 + k) % TRACK.n) + TRACK.n) % TRACK.n
      g.lineTo(trackM.xs[i], trackM.ys[i])
    }
  }
  g.lineJoin = "round"
  g.lineCap = "round"
  path(-40, 110)
  g.strokeStyle = "#e8eaee"
  g.lineWidth = ROAD_M + 1.6
  g.stroke()
  g.strokeStyle = "#2b3038"
  g.lineWidth = ROAD_M
  g.stroke()
  /* The pit wall's braking zone, painted on the road from the point to lift. */
  const cue = mine && !mine.finished && (driving() || practising) ? brakeCue(mine, setup) : null
  if (cue) {
    const from = Math.round((cue.inS * Math.max(mine.v, 1)) / TRACK.ds)
    path(from, from + 8)
    g.strokeStyle = cue.lift ? "rgba(239,68,68,0.9)" : "rgba(239,68,68,0.55)"
    g.lineWidth = ROAD_M - 2
    g.stroke()
  }
  g.setLineDash([5, 9])
  path(-40, 110)
  g.strokeStyle = "rgba(255,255,255,0.28)"
  g.lineWidth = 0.5
  g.stroke()
  g.setLineDash([])
  /* The start and finish line. */
  const line = pointAt(0)
  g.save()
  g.translate(line.x * TRACK.scale, line.y * TRACK.scale)
  g.rotate(line.heading)
  g.fillStyle = "#fff"
  g.fillRect(-0.8, -ROAD_M / 2, 1.6, ROAD_M)
  g.restore()
  for (const c of cars) {
    const p = pointAt(c.d)
    const lane = ((c.g.slot || 1) % 2 ? -1 : 1) * 2.8
    g.save()
    g.translate(p.x * TRACK.scale, p.y * TRACK.scale)
    g.rotate(p.heading)
    /* Drawn larger than life, so a thumb-sized car is easy to follow on a phone. */
    g.translate(0, lane)
    g.scale(1.7, 1.7)
    g.fillStyle = "#111"
    g.fillRect(-2.0, -1.75, 1.3, 3.5)
    g.fillRect(0.9, -1.75, 1.3, 3.5)
    g.fillStyle = c.g.color
    g.strokeStyle = c.me ? "#fff" : "#000"
    g.lineWidth = c.me ? 0.5 : 0.3
    g.beginPath()
    g.roundRect(-2.6, -1.1, 5.4, 2.2, 0.9)
    g.fill()
    g.stroke()
    g.fillStyle = "rgba(0,0,0,0.55)"
    g.fillRect(0.2, -0.6, 1.2, 1.2)
    g.restore()
  }
  /* The corner map: the whole circuit with every car on it. */
  const m = mini.getContext("2d")
  const base = miniTrack()
  m.clearRect(0, 0, mini.width, mini.height)
  m.drawImage(base.canvas, 0, 0)
  for (const c of cars) {
    const p = pointAt(c.d)
    m.beginPath()
    m.arc(6 + p.x * base.s, 6 + p.y * base.s, c.me ? 5 : 3.5, 0, Math.PI * 2)
    m.fillStyle = c.g.color
    m.fill()
    m.lineWidth = c.me ? 2 : 1
    m.strokeStyle = c.me ? "#fff" : "#000"
    m.stroke()
  }
  return { cars, cue, me }
}

function showLights(t) {
  const on = t < 0 && t >= -(LIGHTS + 0.5)
  hud.lights.classList.toggle("hidden", !on && !(t >= 0 && t < 1.2))
  const lit = t >= 0 ? 0 : Math.min(LIGHTS, Math.max(0, Math.floor(t + LIGHTS + 1)))
  ;[...hud.lights.children].forEach((light, i) => light.classList.toggle("on", i < lit))
  hud.lights.classList.toggle("go", t >= 0 && t < 1.2)
}

function showHud(frame, t) {
  const { cars, cue, me } = frame
  const order = runningOrder(cars.map((c) => ({ id: c.id, d: c.d, f: c.f })))
  const row = order.find((c) => c.id === me?.id)
  setText(hud.hudPos, practising ? "Practice" : row ? `P${row.position}` : "P–")
  setText(hud.hudOf, practising ? "no one else on track" : `of ${order.length}`)
  setText(hud.hudLap, `Lap ${Math.min(RACE_LAPS, Math.max(1, Math.floor(Math.max(0, me?.d || 0) / LAP_M) + 1))}/${RACE_LAPS}`)
  const ahead = row && row.position > 1 ? order[row.position - 2] : null
  const behind = row ? order[row.position] : null
  const gapS = (a, b) => (Math.abs(a.d - b.d) / Math.max(20, me?.v || 0)).toFixed(1)
  setText(hud.hudGap, practising || !row ? " " : ahead ? `−${gapS(ahead, row)} s to P${ahead.position}` : behind ? `+${gapS(row, behind)} s ahead` : " ")
  setText(hud.hudSpeed, String(Math.round((me?.v || 0) * KMH)))
  const active = Boolean(mine) && (driving() || practising) && !mine.finished && (practising || t >= 0)
  const wide = active && mine.wide
  hud.cue.classList.toggle("hidden", !(active && (cue || wide)))
  hud.cue.classList.toggle("lift", Boolean(active && cue?.lift) && !wide)
  hud.cue.classList.toggle("wide", Boolean(wide))
  if (wide) {
    setText(hud.cueWord, "WIDE!")
    setText(hud.cueSub, "Too fast for the corner")
    hud.cueBar.style.width = "0%"
  } else if (active && cue) {
    setText(hud.cueWord, cue.lift ? "LIFT" : "Lift soon")
    setText(hud.cueSub, `Corner at ${Math.round(cue.target * KMH)} km/h`)
    hud.cueBar.style.width = `${Math.round(Math.min(1, cue.inS / setup.cueLeadS) * 100)}%`
  }
}

/** Advance this browser's car to the race clock: the driver's thumb, or the autopilot across a gap the page slept through. */
function advance(t) {
  if (!mine || mine.finished) return
  let steps = 0
  while (mine.t + DT <= t && !mine.finished && steps < 20_000) {
    const behind = t - mine.t
    step(mine, setup, behind > CATCH_UP_S ? autopilot(mine, setup) : input.down)
    steps += 1
  }
}

async function exchange(now) {
  const due = now - lastSend >= (driving() ? REPORT_MS : WATCH_MS)
  if (!due || practising || !state.race || state.race.result) return
  lastSend = now
  try {
    let res
    if (driving() && raceT() >= 0 && refused < 5) {
      res = await fetch("/api/race/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ team: teamId, token, d: Math.round(mine.dist * 10) / 10, v: Math.round(mine.v * 10) / 10, ft: mine.finishT }) })
      if (res.status === 403) {
        /* The seat is no longer this browser's: watch instead. */
        localStorage.removeItem(seatKey())
        token = ""
      }
      refused = res.status === 422 ? refused + 1 : 0
    } else {
      res = await fetch("/api/race/live", { cache: "no-store" })
    }
    const data = await res.json()
    if (data && Number.isFinite(data.now)) {
      lastAnswer = Date.now()
      offset = data.now - Date.now()
      if (data.cars) snap = { now: data.now, t: (data.now - data.startsAt) / 1000, cars: data.cars }
      if (data.done) watcher.refresh()
    }
  } catch {
    /* A dropped request is the next one's problem: the car keeps running here, and the server's autopilot covers a long gap. */
  }
}

function startPractice() {
  const t = team()
  if (!t || state.race) return
  setup = carSetup(carFor(t, state.settings.budget, state.settings.stations).values)
  mine = createCar({ slot: 1, hold: 0 })
  mine.dist = -8
  practising = true
  shape = ""
  render()
}

function stopPractice() {
  practising = false
  mine = null
  shape = ""
  render()
}
hud.driveExit.addEventListener("click", stopPractice)

function frame() {
  try {
    if (!view.classList.contains("hidden") && state) {
      const now = serverNow()
      if (practising) {
        /* Practice runs on its own clock, lap after lap. */
        step(mine, setup, input.down)
        if (mine.dist >= LAP_M) mine.dist -= LAP_M
        showHud(draw(now), 0)
        hud.lights.classList.add("hidden")
        setText(hud.driveNote, "Practice: hold to accelerate, release to brake. The race starts when the host says so.")
      } else if (state.race && !state.race.result && !mainHostOf(state)) {
        const t = raceT()
        if (driving()) advance(t)
        exchange(Date.now())
        showLights(t)
        showHud(draw(now), t)
        const g = entry()
        const lost = Date.now() - lastAnswer > LOST_MS && t > -6
        setText(hud.driveNote, !g ? "This team is not on the grid." : lost ? "No answer from the game: check this device's connection. The autopilot has your car until it is back." : t < 0 ? (driving() ? "Lights out and away we go: hold when the five red lights go out." : "Watching: the autopilot or another device drives this car.")
          : mine?.finished ? "Finished! Waiting for the others." : driving() ? (t < g.hold ? `FIA start penalty: held for ${g.hold.toFixed(1)} s` : refused >= 5 ? "Out of step with the race clock: the autopilot has the car." : "") : "Watching")
      }
    }
  } catch (err) {
    console.error("[podium] drive frame", err)
  }
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)

/* ------------------------------------------------------------ render */

/**
 * On a linked computer the race is run on the main host, so driving happens there: this page
 * says so and gives the way, and never shows a seat it could not keep.
 */
function renderElsewhere() {
  const host = mainHostOf(state)
  const up = mainHostUp(state)
  const url = `${host}/drive.html${team() ? `?team=${encodeURIComponent(teamId)}` : ""}`
  view.classList.add("hidden")
  app.classList.remove("hidden")
  document.body.classList.remove("driving")
  if (shape !== "elsewhere") {
    shape = "elsewhere"
    app.replaceChildren(el("div", { class: "workspace-single" }, el("div", { class: "panel elsewhere", id: "driveElsewherePage" }, el("div", { id: "elsewhereSlot" }))))
  }
  patchSlot(document.getElementById("elsewhereSlot"), JSON.stringify([url, up]), () => [
    el("h2", {}, "Drive on the main host"),
    el("p", {}, "This computer is linked to a main host, and the race is run there. Your car is driven from the main host's page."),
    up ? el("a", { class: "btn primary big-btn link-btn", id: "driveOnMain", href: url }, WORDS.drive)
      : el("p", { class: "state-banner info", id: "driveUnreachable", role: "status" }, "This computer cannot reach the main host right now, so it cannot drive. Use a phone: scan this code, or type the address under it."),
    qrImage(url, "QR code: drive on the main host"),
    el("p", { class: "muted" }, `${hostLabel(host)}/drive.html`),
  ])
}

function render() {
  if (!state || !gameClock(state)) return
  if (mainHostOf(state)) return renderElsewhere()
  const t = team()
  setText(document.getElementById("driveTitle"), t ? t.name : "Drive")
  setText(document.getElementById("driveSub"), t ? (token ? "You are the driver" : "Watching") : "One driver per team")
  const racing = Boolean(state.race && !state.race.result)
  /* The race takes over from practice the moment the host starts it. */
  if (racing && practising) {
    practising = false
    mine = null
  }
  const showView = Boolean(t) && (racing || practising)
  view.classList.toggle("hidden", !showView)
  app.classList.toggle("hidden", showView)
  document.body.classList.toggle("driving", showView)
  hud.driveExit.classList.toggle("hidden", !practising)
  if (!t) {
    teamId = ""
    return renderChooser()
  }
  if (racing) {
    const g = entry()
    if (g && (!mine || shape !== `race:${state.race.startsAt}`)) {
      shape = `race:${state.race.startsAt}`
      setup = carSetup(g.car)
      mine = createCar({ slot: g.slot, hold: g.hold })
      refused = 0
      shown.clear()
    }
    return
  }
  if (practising) return
  mine = null
  if (state.race?.result) return renderResult(t)
  renderLobby(t)
}
