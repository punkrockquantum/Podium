/**
 * The driver's page: one member of each team drives the car the team built, and really drives it.
 * On a keyboard: Up accelerates, Down brakes (and reverses from a standstill), Left and Right
 * steer; W, A, S, D do the same and Space accelerates. On a touch screen: a steering pad under the
 * left thumb, GO over BRAKE under the right, and touching anywhere else accelerates too. With no
 * steering the car follows the road, so a first-timer can finish; using the whole road is faster.
 * A braking cue from the pit wall says when to lift, and lifting on it brakes the car.
 *
 * This browser simulates its own car with the shared physics (physics.js), reports where it is a
 * few times a second, and draws everyone else from the live snapshot those reports return. Without
 * the seat it watches the team's car instead. Before the start the driver can practise.
 */
import { TRACK, LAP_M, RACING, ROAD_HALF_M, KERB_M, WALL_M, pointAt } from "/js/track.js"
import { BASE, carSetup, createCar, step, contactWith, closingOn, autopilot, keepUp, brakeCue, timeAt, lateralAt, distanceAt, ASLEEP_S, RACE_M, RACE_LAPS, GRID_GAP_M, GRID_LAT_M } from "/js/physics.js"
import { carFor } from "/js/car.js"
import { carBars } from "/js/carview.js"
import { runningOrder, timelineFor, teamsOnly, beatLine, clockSync, LIGHTS } from "/js/raceday.js"
import { raceTime } from "/js/report.js"
import { drawCar, carMark, carIcon, DRIVE_SCALE } from "/js/f1car.js"
import { el, post, watchState, gameClock, installErrorLogging, instructionsButton, patchSlot, setText, qrImage, WORDS, mainHostOf, mainHostUp, hostLabel } from "/js/ui.js"

installErrorLogging("driver")

const params = new URLSearchParams(location.search)
const app = document.getElementById("app")
const view = document.getElementById("driveView")
const road = document.getElementById("road")
const mini = document.getElementById("miniMap")
const hud = Object.fromEntries(["hudPos", "hudOf", "hudLap", "hudGap", "hudSpeed", "lights", "cue", "cueWord", "cueSub", "cueBar", "driveNote", "driveExit", "padSteer", "padKnob", "padPedals", "padGo", "padBrake"].map((id) => [id, document.getElementById(id)]))
document.getElementById("tools").replaceChildren(instructionsButton("driver"))

/** How often the driver's browser reports (and reads the live race), and how often a spectator reads it. */
const REPORT_MS = 250
const WATCH_MS = 300
const KMH = 3.6
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))

let state = null
/** The game's clock on this device: every answer from the game corrects it, a late one never sets it back. */
const sync = clockSync()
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
/** The furthest this car has reported: backing out of a barrier never sends it backwards to the officials. */
let reported = -Infinity
/** When the game last answered this page during the race: a driver whose connection drops is told so. */
let lastAnswer = Date.now()
const LOST_MS = 2500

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
  offset = sync(off)
  if (!gameClock(state)) return
  token = teamId ? localStorage.getItem(seatKey()) || "" : ""
  /* A seat the game no longer knows (the host freed it, or the race was cleared) is not ours any more. */
  if (token && !state.seats?.[teamId]) {
    localStorage.removeItem(seatKey())
    token = ""
  }
  render()
})

/* ------------------------------------------------------------ the controls: keys, and thumbs */

const CODES = { go: ["ArrowUp", "KeyW", "Space"], brake: ["ArrowDown", "KeyS"], left: ["ArrowLeft", "KeyA"], right: ["ArrowRight", "KeyD"] }
const CONTROL_KEYS = new Set(Object.values(CODES).flat())
/** The keys held down, and what the thumbs are doing: steering (−1 right to 1 left), GO, BRAKE, and any touch elsewhere on the view (which accelerates). */
const keysDown = new Set()
const pad = { steer: 0, steerId: null, pedalId: null, go: false, brake: false, anywhere: new Set() }
const keyHeld = (action) => {
  const codes = CODES[action]
  for (let i = 0; i < codes.length; i++) if (keysDown.has(codes[i])) return true
  return false
}
/** A touch screen shows the pads; a keyboard and a mouse do not need them. */
let touch = matchMedia("(pointer: coarse)").matches
const showPads = () => document.body.classList.toggle("touch-drive", touch)
showPads()

/** What the driver is asking of the car right now: one object, filled again every step. */
const INPUT = { throttle: 0, brake: 0, steer: 0, assist: 0 }
function readInput(cue) {
  const go = keyHeld("go") || pad.go || pad.anywhere.size > 0
  const brake = keyHeld("brake") || pad.brake
  INPUT.throttle = go ? 1 : 0
  INPUT.brake = brake ? 1 : 0
  /* Lift when the pit wall says LIFT and the car brakes for you: one thumb, or Space alone, still gets round. */
  if (!go && !brake && cue?.lift && mine && mine.v > 0.5) INPUT.brake = 1
  INPUT.steer = clamp((keyHeld("left") ? 1 : 0) - (keyHeld("right") ? 1 : 0) + pad.steer, -1, 1)
  /* The edge of the road eases a thumb back more firmly than a key. */
  INPUT.assist = touch ? 1 : 0.6
  return INPUT
}

const viewOpen = () => !view.classList.contains("hidden")
function steerFrom(e) {
  const box = hud.padSteer.getBoundingClientRect()
  const x = clamp((e.clientX - (box.left + box.width / 2)) / (box.width * 0.36), -1, 1)
  pad.steer = -x
  hud.padKnob.style.transform = `translateX(${(x * box.width * 0.36).toFixed(1)}px)`
}
function pedalFrom(e) {
  const box = hud.padPedals.getBoundingClientRect()
  const brake = e.clientY > box.top + box.height * 0.6
  pad.go = !brake
  pad.brake = brake
  hud.padGo.classList.toggle("on", pad.go)
  hud.padBrake.classList.toggle("on", pad.brake)
}
function releasePointer(id) {
  if (id === pad.steerId) {
    pad.steerId = null
    pad.steer = 0
    hud.padKnob.style.transform = ""
  }
  if (id === pad.pedalId) {
    pad.pedalId = null
    pad.go = false
    pad.brake = false
    hud.padGo.classList.remove("on")
    hud.padBrake.classList.remove("on")
  }
  pad.anywhere.delete(id)
}
view.addEventListener("pointerdown", (e) => {
  if (!viewOpen() || e.target.closest?.("button, a")) return
  if (e.pointerType === "touch" && !touch) {
    touch = true
    showPads()
  }
  const on = e.target.closest?.(".pad")
  if (on === hud.padSteer) {
    pad.steerId = e.pointerId
    steerFrom(e)
  } else if (on === hud.padPedals) {
    pad.pedalId = e.pointerId
    pedalFrom(e)
  } else pad.anywhere.add(e.pointerId)
  e.preventDefault()
})
window.addEventListener("pointermove", (e) => {
  if (e.pointerId === pad.steerId) steerFrom(e)
  else if (e.pointerId === pad.pedalId) pedalFrom(e)
})
for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, (e) => releasePointer(e.pointerId))
function releaseAll() {
  keysDown.clear()
  releasePointer(pad.steerId)
  releasePointer(pad.pedalId)
  pad.anywhere.clear()
}
window.addEventListener("blur", releaseAll)
window.addEventListener("keydown", (e) => {
  if (!CONTROL_KEYS.has(e.code) || !viewOpen() || e.metaKey || e.ctrlKey || e.altKey) return
  keysDown.add(e.code)
  /* The arrow keys and Space drive the car: they never scroll the page. */
  e.preventDefault()
})
window.addEventListener("keyup", (e) => keysDown.delete(e.code))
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

const keycap = (label, cls = "") => el("kbd", { class: `keycap ${cls}`.trim() }, label)
/** The controls for the device in the driver's hands: the arrow keys drawn for a keyboard, the thumb pads for a touch screen. */
function controlsCard() {
  if (touch) {
    return el("div", { class: "controls-card touch", id: "controlsTouch" },
      el("div", { class: "controls-phone", "aria-hidden": "true" },
        el("span", { class: "controls-pad steer" }, "◀  ▶"), el("span", { class: "controls-pad go" }, "GO"), el("span", { class: "controls-pad brake" }, "BRAKE")),
      el("ul", { class: "controls-list" },
        el("li", {}, el("b", {}, "Right thumb: "), "hold ", el("b", {}, "GO"), " to accelerate, slide down to ", el("b", {}, "BRAKE"), "."),
        el("li", {}, el("b", {}, "Left thumb: "), "slide left and right to steer."),
        el("li", {}, el("b", {}, "One hand? "), "GO alone gets you round: the car follows the road. Steering is what makes it fast.")))
  }
  return el("div", { class: "controls-card keys", id: "controlsKeys" },
    el("div", { class: "controls-keys", "aria-hidden": "true" },
      el("div", { class: "keys-row" }, keycap("↑")),
      el("div", { class: "keys-row" }, keycap("←"), keycap("↓"), keycap("→"))),
    el("ul", { class: "controls-list" },
      el("li", {}, keycap("↑"), " accelerate  ", keycap("↓"), " brake, and reverse from a standstill"),
      el("li", {}, keycap("←"), " ", keycap("→"), " steer"),
      el("li", { class: "muted" }, "W A S D do the same, and Space accelerates.")))
}

function renderLobby(t) {
  if (shape !== `lobby:${t.id}:${touch}`) {
    shape = `lobby:${t.id}:${touch}`
    app.replaceChildren(el("div", { class: "workspace-single" },
      el("section", { class: "panel drive-lobby", id: "driveLobby" },
        el("div", { class: "hub-team" }, carIcon({ color: t.color, mark: carMark(t), width: 92 }), el("h2", { id: "driveTeam" }, t.name),
          el("a", { class: "btn small-btn quiet link-btn", href: "/station.html", id: "backToHub" }, WORDS.teamHub)),
        el("div", { id: "seatSlot" }),
        el("h3", {}, "How to drive"),
        controlsCard(),
        el("ol", { class: "drive-how", id: "driveHow" },
          el("li", {}, "Every corner has a speed. When the pit wall says ", el("b", {}, "LIFT"), ", lift off: the car brakes for you."),
          el("li", {}, "Too fast and the car slides wide, over the kerb and into the barrier. A crash costs about four seconds; nobody is out of the race."),
          el("li", {}, "The green line on the road is the fast way round: out wide, in to the corner, out wide again. Three laps."),
          el("li", {}, "Twelve cars race: the teams, and grey computer cars that fill the grid. Go round them, or lift when the pit wall says LIFT for a car ahead: touch it and you lose speed, drive into the back of it and you crash.")),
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
  const teams = teamsOnly(state.race.result.classification).length
  app.replaceChildren(el("div", { class: "workspace-single" }, el("section", { class: "panel drive-lobby", id: "driveResult" },
    el("div", { class: "hub-team" }, carIcon({ color: t.color, mark: carMark(t), width: 92 }), el("h2", {}, t.name)),
    row ? el("div", { class: "hub-stats" },
      el("div", { class: "hub-stat big" }, el("b", { id: "resultPos" }, `P${row.teamPosition}`), el("span", {}, `of ${teams} team${teams === 1 ? "" : "s"}`)),
      row.npcs ? el("div", { class: "hub-stat" }, el("b", { id: "resultBeat" }, `${row.beat} of ${row.npcs}`), el("span", {}, "computer cars beaten")) : null,
      el("div", { class: "hub-stat" }, el("b", {}, time), el("span", {}, row.driver ? "driven" : "on autopilot")),
      el("div", { class: "hub-stat" }, el("b", {}, `P${row.grid}`), el("span", {}, "on the grid"))) : el("p", {}, "This team did not race."),
    el("a", { class: "btn primary big-btn link-btn", id: "readoutLink", href: `/race.html?team=${encodeURIComponent(t.id)}` }, "Open your readout"))))
}

/* ------------------------------------------------------------ the field: every car on the track, as this page draws it */

/** The circuit in game metres: the centreline and the racing line. */
const N = TRACK.n
const CX = Float32Array.from(TRACK.xs, (x) => x * TRACK.scale)
const CY = Float32Array.from(TRACK.ys, (y) => y * TRACK.scale)
const RX = Float32Array.from(CX, (x, i) => x + TRACK.nx[i] * RACING[i])
const RY = Float32Array.from(CY, (y, i) => y + TRACK.ny[i] * RACING[i])
const SPOT = { x: 0, y: 0, heading: 0 }
/** How far ahead of `b` on the road `a` is, in metres round the lap (negative: behind), whatever laps the two are on. */
const roadGap = (a, b) => {
  const gap = (a - b) % LAP_M
  return gap > LAP_M / 2 ? gap - LAP_M : gap < -LAP_M / 2 ? gap + LAP_M : gap
}
/** Where a car at `dist` along the lap and `lat` across the road is, in game metres (into SPOT). */
function spot(dist, lat) {
  pointAt(dist, lat, SPOT)
  SPOT.x *= TRACK.scale
  SPOT.y *= TRACK.scale
  return SPOT
}

/**
 * Every car on the track as this page draws it: its grid entry, where it is (distance, lateral
 * position), how fast, whether it has finished, crashed or is being driven. This browser's own car
 * comes from its own physics; the others glide towards where the live snapshot says they are.
 * The list is rebuilt only when the grid changes; each frame updates it in place.
 */
let field = []
let fieldKey = ""
/** The race clock at which the field was last placed: contact reads how far each car has moved on since. */
let fieldT = 0
let focus = null
function buildField() {
  const key = practising ? `practice:${teamId}` : `race:${state.race?.startsAt}:${state.race?.grid.length}`
  if (key === fieldKey) return
  fieldKey = key
  const t = team()
  const grid = practising ? [{ id: teamId, name: t?.name || "", color: t?.color || "#e10600", slot: 1, car: null, hold: 0 }] : state.race?.grid || []
  field = grid.map((g) => ({ g, id: g.id, me: g.id === teamId, mark: carMark(g), d: -g.slot * GRID_GAP_M, lat: g.slot % 2 ? GRID_LAT_M : -GRID_LAT_M, v: 0, f: null, mode: "a", crashed: false, yaw: 0, steer: 0, braking: false, line: null, base: g.slot % 2 ? GRID_LAT_M : -GRID_LAT_M, shift: 0, want: 0, wasLat: 0, wasD: 0, auto: false, passing: false }))
  focus = field.find((c) => c.me) || field[0] || null
}

/** A car on autopilot is where its own run puts it across the road: worked out one car a frame, the first time it is needed. */
function nextLine() {
  if (practising || !state.race) return
  for (const c of field) {
    if (c.line || (c.me && driving())) continue
    c.line = timelineFor(c.g)
    return
  }
}

function updateField(now) {
  buildField()
  const age = snap ? Math.min(0.8, Math.max(0, (now - snap.now) / 1000)) : 0
  /* How far a car may be moved over in this frame (five metres a second), and how much of the way to where it is reported it glides: the same in a second at any frame rate. */
  const slide = frameS * 5
  const glide = ease(0.25)
  const t = state.race ? raceT() : 0
  fieldT = t
  for (let i = 0; i < field.length; i++) {
    const c = field[i]
    if (mine && c.me && (driving() || practising)) {
      c.d = mine.dist
      c.lat = mine.lat
      c.v = mine.v
      c.f = mine.finishT
      c.yaw = mine.yaw
      c.steer = mine.steer
      c.crashed = mine.crash > 0
      c.braking = INPUT.brake > 0 || (INPUT.throttle === 0 && mine.v > 1)
      c.mode = "d"
      c.auto = false
      continue
    }
    c.wasLat = c.lat
    c.wasD = c.d
    c.want = c.base
    let own = false
    if (c.g.npc && c.line) {
      /* A computer car is exactly where its run puts it at this moment of the race: no need to wait to be told. */
      c.d = distanceAt(c.line, t)
      c.base = lateralAt(c.line, t)
      const speed = (distanceAt(c.line, t + 0.25) - c.d) / 0.25
      c.braking = speed < c.v - 0.1
      c.v = speed
      c.f = c.line.finishT !== null && t >= c.line.finishT ? c.line.finishT : null
    } else {
      const s = snap?.cars?.find((x) => x.id === c.id)
      if (!s) continue
      const target = s.f !== null ? RACE_M : Math.min(RACE_M, s.d + s.v * Math.min(1, s.m === "d" ? age + Math.max(0, snap.t - (s.at ?? snap.t)) : age))
      c.d = Math.abs(target - c.d) > 60 ? target : c.d + (target - c.d) * glide
      /* Across the road: where its driver says it is, or where its autopilot run has it at that distance. */
      own = s.l !== undefined
      const side = own ? s.l : c.line ? lateralAt(c.line, timeAt(c.line, c.d)) : c.base
      c.base += (side - c.base) * glide
      c.braking = s.v < c.v - 0.4
      c.v = s.v
      c.f = s.f
      c.mode = s.m
      c.crashed = Boolean(s.x)
    }
    c.auto = !own && c.f === null
    c.want = c.base
  }
  /* Cars on autopilot make room for each other on this screen; then each is drawn where that leaves it. */
  makeRoom()
  for (let i = 0; i < field.length; i++) {
    const c = field[i]
    if (mine && c.me && (driving() || practising)) continue
    c.shift += clamp((c.auto ? c.want - c.base : 0) - c.shift, -slide, slide)
    c.lat = c.base + c.shift
    c.yaw = c.d - c.wasD > 0.05 ? clamp((c.lat - c.wasLat) / (c.d - c.wasD), -0.5, 0.5) : 0
  }
}

/**
 * Cars on autopilot each follow their own line and know nothing of one another, so two of them can
 * want the same piece of road. On this screen they make room: cars that would be drawn in each
 * other are moved apart, each staying on the side of the other it is already on, as far as the
 * road goes, and they come back to their lines when they are clear. One that comes up behind the
 * car this page drives goes round it in the same way, and comes back once it is clear ahead. A car
 * that this driver catches holds its line: going round it, or not, is the driver's business, and
 * contact() says what touching it costs. Sets each car's `want`: where across the road it should
 * be drawn.
 */
const BESIDE_M = BASE.carWidth + 0.2
const NOSE_TO_TAIL_M = BASE.carLength + 1
const SIDE_ROOM_M = ROAD_HALF_M - 0.4
function makeRoom() {
  const me = mine && (driving() || practising) && !mine.finished && mine.crash <= 0 ? focus : null
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < field.length; i++) {
      const a = field[i]
      if (!a.auto) continue
      if (me) {
        /* It goes round this driver's car from the moment it comes up behind it until it is clear of it. */
        const gap = roadGap(a.d, me.d)
        if (pass === 0) a.passing = Math.abs(gap) < NOSE_TO_TAIL_M && (a.passing || gap < 0)
        if (a.passing) {
          const side = a.lat === me.lat ? (me.lat >= 0 ? -1 : 1) : Math.sign(a.lat - me.lat)
          const short = BESIDE_M - (a.want - me.lat) * side
          if (short > 0) a.want = clamp(a.want + side * short, -SIDE_ROOM_M, SIDE_ROOM_M)
        }
      }
      for (let j = 0; j < i; j++) {
        const b = field[j]
        if (!b.auto || Math.abs(roadGap(a.d, b.d)) >= NOSE_TO_TAIL_M) continue
        const side = a.lat === b.lat ? 1 : Math.sign(a.lat - b.lat)
        const short = BESIDE_M - (a.want - b.want) * side
        if (short <= 0) continue
        a.want = clamp(a.want + (side * short) / 2, -SIDE_ROOM_M, SIDE_ROOM_M)
        b.want = clamp(b.want - (side * short) / 2, -SIDE_ROOM_M, SIDE_ROOM_M)
      }
    }
  }
}

/* ------------------------------------------------------------ small effects: tyre marks, sparks, a shake */

/** Tyre marks: the last few, as pairs of points in game metres. */
const MARKS = 140
const marks = new Float32Array(MARKS * 4)
let markCount = 0
let markHead = 0
function addMark(x0, y0, x1, y1) {
  const i = markHead * 4
  marks[i] = x0
  marks[i + 1] = y0
  marks[i + 2] = x1
  marks[i + 3] = y1
  markHead = (markHead + 1) % MARKS
  markCount = Math.min(MARKS, markCount + 1)
}
const SPARKS = Array.from({ length: 26 }, () => ({ x: 0, y: 0, vx: 0, vy: 0, life: 0 }))
function burst(x, y, count = 18) {
  let made = 0
  for (const p of SPARKS) {
    if (p.life > 0 || made >= count) continue
    const a = (made / count) * Math.PI * 2 + made
    const speed = 6 + (made % 5) * 3
    p.x = x
    p.y = y
    p.vx = Math.cos(a) * speed
    p.vy = Math.sin(a) * speed
    p.life = 0.5 + (made % 3) * 0.12
    made += 1
  }
}
let shake = 0
let flash = 0
let lastMarkX = 0
let lastMarkY = 0
let marking = false
/** Seconds for which the screen still says CONTACT after touching another car. */
let bumped = 0
let touches = 0
/** After each step of this browser's car: what the driver should see and feel of it. `hit` is 1 when it has just touched another car. */
function feel(wasCrashed, wasSurface, hit = 0) {
  if (mine.crash > 0 && !wasCrashed) {
    const p = spot(mine.dist, mine.lat)
    burst(p.x, p.y)
    shake = 1
    flash = 1
  } else if (hit === 1) {
    /* A touch: a few sparks and a jolt, once, however long the cars stay together. */
    if (bumped <= 0.5) {
      touches += 1
      const p = spot(mine.dist + 2, mine.lat)
      burst(p.x, p.y, 6)
      shake = Math.max(shake, 0.4)
    }
    bumped = 0.9
  } else if (mine.surface === 1 && wasSurface !== 1) shake = Math.max(shake, 0.35)
  /* Sliding tyres leave their marks. */
  if (mine.slide > 0.25 && mine.crash <= 0) {
    const p = spot(mine.dist - 1.6, mine.lat)
    if (marking) addMark(lastMarkX, lastMarkY, p.x, p.y)
    lastMarkX = p.x
    lastMarkY = p.y
    marking = true
  } else marking = false
}

/* ------------------------------------------------------------ the driving view */

let miniBase = null

function sizeCanvas() {
  /* Sharp on a high-density phone, without painting more pixels than an iPad already does. */
  const ratio = Math.min(window.devicePixelRatio || 1, 3, Math.sqrt(4_200_000 / Math.max(1, road.clientWidth * road.clientHeight)))
  const w = Math.max(1, Math.round(road.clientWidth * ratio))
  const h = Math.max(1, Math.round(road.clientHeight * ratio))
  if (road.width !== w || road.height !== h) {
    road.width = w
    road.height = h
  }
  return ratio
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
  for (let i = 0; i <= N; i++) g.lineTo(TRACK.xs[i % N], TRACK.ys[i % N])
  g.strokeStyle = "#8b93a3"
  g.lineWidth = 9
  g.lineJoin = "round"
  g.stroke()
  miniBase = { canvas: c, s }
  return miniBase
}

/** A stretch of a line round the lap, as a path: points `from` to `to` counted from the point the camera is at. */
function trace(g, xs, ys, i0, from, to) {
  g.beginPath()
  for (let k = from; k <= to; k++) {
    const i = (((i0 + k) % N) + N) % N
    g.lineTo(xs[i], ys[i])
  }
}
/** Dashes that stay where they are on the road while the camera moves: the pattern is anchored to the lap, not to the stretch being drawn. */
const anchor = (g, i0, from, period) => { g.lineDashOffset = ((((i0 + from) * TRACK.ds) % period) + period) % period }

let smoothZoom = 0
function draw(now) {
  const ratio = sizeCanvas()
  const g = road.getContext("2d")
  const w = road.width
  const h = road.height
  updateField(now)
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.fillStyle = "#12261a"
  g.fillRect(0, 0, w, h)
  const me = focus
  if (!me) return null
  const at = spot(me.d, me.lat)
  const cx = at.x
  const cy = at.y
  const heading = at.heading
  /* The car sits low on the screen pointing up the road: higher where the thumb pads take the bottom of a phone. More road ahead the faster it goes. */
  const carY = h * (touch ? (h > w ? 0.56 : 0.62) : 0.7)
  const ahead = calm ? 60 : 40 + 44 * Math.min(1, Math.abs(me.v) / 88)
  const zoom = clamp(carY / ahead, 3.2 * ratio, 11 * ratio)
  smoothZoom = smoothZoom ? smoothZoom + (zoom - smoothZoom) * ease(0.08) : zoom
  const jolt = calm ? 0 : shake
  g.translate(w / 2 + (jolt ? Math.sin(now / 17) * jolt * 6 * ratio : 0), carY + (jolt ? Math.cos(now / 13) * jolt * 5 * ratio : 0))
  g.rotate(-heading - Math.PI / 2)
  g.scale(smoothZoom, smoothZoom)
  g.translate(-cx, -cy)
  const i0 = Math.floor((((me.d / TRACK.ds) % N) + N) % N)
  const from = -14
  const to = Math.min(N - 20, Math.ceil((ahead * 1.9 + 30) / TRACK.ds))
  g.lineJoin = "round"
  g.lineCap = "butt"
  /* From the outside in: the barrier, the run-off strip, the kerbs, the tarmac. */
  trace(g, CX, CY, i0, from, to)
  g.strokeStyle = "#c4cad4"
  g.lineWidth = WALL_M * 2 + 1.1
  g.stroke()
  g.strokeStyle = "#4c5340"
  g.lineWidth = WALL_M * 2
  g.stroke()
  g.strokeStyle = "#f3f4f6"
  g.lineWidth = KERB_M * 2
  g.stroke()
  g.setLineDash([4, 4])
  anchor(g, i0, from, 8)
  g.strokeStyle = "#dc2626"
  g.stroke()
  g.setLineDash([])
  g.strokeStyle = "#2b3038"
  g.lineWidth = ROAD_HALF_M * 2
  g.stroke()
  /* The pit wall's braking zone, painted on the road from the point to lift. */
  const cue = mine && !mine.finished && mine.crash <= 0 && (driving() || practising) ? brakeCue(mine, setup) : null
  if (cue) {
    const start = Math.round((cue.inS * Math.max(mine.v, 1)) / TRACK.ds)
    trace(g, CX, CY, i0, start, start + 7)
    g.strokeStyle = cue.lift ? "rgba(239,68,68,0.55)" : "rgba(239,68,68,0.3)"
    g.lineWidth = ROAD_HALF_M * 2
    g.stroke()
  }
  /* The middle of the road, and the fast way round. */
  g.setLineDash([3, 9])
  anchor(g, i0, from, 12)
  trace(g, CX, CY, i0, from, to)
  g.strokeStyle = "rgba(255,255,255,0.2)"
  g.lineWidth = 0.3
  g.stroke()
  g.setLineDash([6, 6])
  anchor(g, i0, from, 12)
  trace(g, RX, RY, i0, from, to)
  g.strokeStyle = "rgba(74,222,128,0.5)"
  g.lineWidth = 0.55
  g.stroke()
  g.setLineDash([])
  /* The start and finish line: two rows of squares across the road. */
  const line = spot(0, 0)
  g.save()
  g.translate(line.x, line.y)
  g.rotate(line.heading)
  for (let k = 0; k < 11; k++) {
    g.fillStyle = k % 2 ? "#111" : "#fff"
    g.fillRect(-1, -ROAD_HALF_M + k, 1, 1)
    g.fillStyle = k % 2 ? "#fff" : "#111"
    g.fillRect(0, -ROAD_HALF_M + k, 1, 1)
  }
  g.restore()
  /* Tyre marks. */
  if (markCount) {
    g.strokeStyle = "rgba(0,0,0,0.5)"
    g.lineWidth = 1.5
    g.beginPath()
    for (let k = 0; k < markCount; k++) {
      g.moveTo(marks[k * 4], marks[k * 4 + 1])
      g.lineTo(marks[k * 4 + 2], marks[k * 4 + 3])
    }
    g.stroke()
  }
  /* The cars: everyone else first, this one on top. */
  for (let pass = 0; pass < 2; pass++) {
    for (const c of field) {
      if ((c === me) !== (pass === 1)) continue
      /* Only what is near enough on the road to be on the screen, whatever lap it is on. */
      const gap = roadGap(c.d, me.d)
      if (c !== me && (gap > ahead * 2 + 40 || gap < -60 || c.f !== null)) continue
      const p = spot(c.d, c.lat)
      g.save()
      g.translate(p.x, p.y)
      /* A crashed car spins where it stopped, unless motion is to be kept calm. */
      const spin = c.crashed && !calm ? (c === me && mine ? (1 - mine.crash / BASE.crashS) * Math.PI * 3 : (now / 160) % (Math.PI * 2)) : 0
      g.rotate(p.heading - c.yaw + spin)
      g.scale(DRIVE_SCALE, DRIVE_SCALE)
      drawCar(g, { color: c.g.color, mark: c.mark, steer: c.steer, braking: c.braking, damaged: c === me && Boolean(mine?.damaged), outline: c === me })
      if (c.crashed) {
        g.fillStyle = "rgba(190,190,190,0.5)"
        g.beginPath()
        g.arc(-1.4, 0.4, 1.3 + ((now / 90) % 3) * 0.3, 0, Math.PI * 2)
        g.arc(0.6, -0.5, 1 + ((now / 70) % 3) * 0.3, 0, Math.PI * 2)
        g.fill()
      }
      g.restore()
    }
  }
  /* Sparks from a crash. */
  g.fillStyle = "#ffd166"
  for (const p of SPARKS) if (p.life > 0) g.fillRect(p.x - 0.25, p.y - 0.25, 0.5, 0.5)
  /* A red edge to the screen for a moment after a crash, unless flashes are to be avoided. */
  if (flash > 0.02 && !calm) {
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.strokeStyle = `rgba(239,68,68,${(flash * 0.7).toFixed(2)})`
    g.lineWidth = 26 * ratio
    g.strokeRect(0, 0, w, h)
  }
  /* The corner map: the whole circuit with every car on it. */
  const m = mini.getContext("2d")
  const base = miniTrack()
  m.clearRect(0, 0, mini.width, mini.height)
  m.drawImage(base.canvas, 0, 0)
  for (const c of field) {
    const p = pointAt(c.d, 0, SPOT)
    m.beginPath()
    m.arc(6 + p.x * base.s, 6 + p.y * base.s, c === me ? 5 : 3.5, 0, Math.PI * 2)
    m.fillStyle = c.g.color
    m.fill()
    m.lineWidth = c === me ? 2 : 1
    m.strokeStyle = c === me ? "#fff" : "#000"
    m.stroke()
  }
  return cue
}

function showLights(t) {
  const on = t < 0 && t >= -(LIGHTS + 0.5)
  hud.lights.classList.toggle("hidden", !on && !(t >= 0 && t < 1.2))
  const lit = t >= 0 ? 0 : Math.min(LIGHTS, Math.max(0, Math.floor(t + LIGHTS + 1)))
  ;[...hud.lights.children].forEach((light, i) => light.classList.toggle("on", i < lit))
  hud.lights.classList.toggle("go", t >= 0 && t < 1.2)
}

/** The position and the gaps change slowly: they are worked out a few times a second, not on every frame. */
let standingAt = 0
function showStanding(me) {
  const order = runningOrder(field)
  const row = order.find((c) => c.id === me?.id)
  setText(hud.hudPos, practising ? "Practice" : row ? `P${row.position}` : "P–")
  setText(hud.hudOf, practising ? "no one else on track" : `of ${order.length}`)
  setText(hud.hudLap, `Lap ${Math.min(RACE_LAPS, Math.max(1, Math.floor(Math.max(0, me?.d || 0) / LAP_M) + 1))}/${RACE_LAPS}`)
  const ahead = row && row.position > 1 ? order[row.position - 2] : null
  const behind = row ? order[row.position] : null
  const gapS = (a, b) => (Math.abs(a.d - b.d) / Math.max(20, me?.v || 0)).toFixed(1)
  setText(hud.hudGap, practising || !row ? " " : ahead ? `−${gapS(ahead, row)} s to P${ahead.position}` : behind ? `+${gapS(row, behind)} s ahead` : " ")
  /* Where this browser's car is, for anyone looking at the page from outside (the tests do): a few times a second, never per frame. */
  if (mine) {
    view.dataset.dist = mine.dist.toFixed(1)
    view.dataset.lat = mine.lat.toFixed(2)
    view.dataset.speed = mine.v.toFixed(1)
    view.dataset.crashes = String(mine.crashes)
    view.dataset.offs = String(mine.offs)
    view.dataset.touches = String(touches)
    view.dataset.surface = String(mine.surface)
    view.dataset.clock = mine.t.toFixed(2)
  }
}

function showHud(cue, t) {
  const me = focus
  const stamp = performance.now()
  if (stamp - standingAt > 150) {
    standingAt = stamp
    showStanding(me)
  }
  setText(hud.hudSpeed, String(Math.round(Math.abs(me?.v || 0) * KMH)))
  const active = Boolean(mine) && (driving() || practising) && !mine.finished && (practising || t >= 0)
  const crashed = active && mine.crash > 0
  const sliding = active && !crashed && mine.slide > 0.3
  const offRoad = active && !crashed && mine.surface === 2
  const stuck = active && !crashed && Math.abs(mine.lat) > WALL_M - 0.6 && Math.abs(mine.v) < 2
  /* The braking cue matters more than what has just happened: LIFT is never hidden by CONTACT. */
  const touching = active && !crashed && bumped > 0 && !cue?.lift
  const words = crashed || sliding || offRoad || stuck || touching
  hud.cue.classList.toggle("hidden", !(active && (cue || words)))
  hud.cue.classList.toggle("lift", Boolean(active && cue?.lift) && !words)
  hud.cue.classList.toggle("wide", Boolean(sliding || offRoad || stuck || touching))
  hud.cue.classList.toggle("crash", Boolean(crashed))
  if (crashed) {
    setText(hud.cueWord, "CRASH")
    setText(hud.cueSub, `Back on the track in ${Math.max(1, Math.ceil(mine.crash))}${mine.damaged ? " · front wing damaged" : ""}`)
    hud.cueBar.style.width = `${Math.round((1 - mine.crash / BASE.crashS) * 100)}%`
  } else if (stuck) {
    setText(hud.cueWord, "BARRIER")
    setText(hud.cueSub, touch ? "Steer away and GO, or hold BRAKE to back out" : "Steer away and accelerate, or hold ↓ to back out")
    hud.cueBar.style.width = "0%"
  } else if (offRoad) {
    setText(hud.cueWord, "OFF TRACK")
    setText(hud.cueSub, "Steer back on to the road")
    hud.cueBar.style.width = "0%"
  } else if (touching) {
    setText(hud.cueWord, "CONTACT")
    setText(hud.cueSub, "You lose speed: go round")
    hud.cueBar.style.width = "0%"
  } else if (sliding) {
    setText(hud.cueWord, "SLIDING")
    setText(hud.cueSub, "Too fast for the corner")
    hud.cueBar.style.width = "0%"
  } else if (active && cue) {
    setText(hud.cueWord, cue.lift ? "LIFT" : "Lift soon")
    setText(hud.cueSub, cue.ahead ? "Car ahead: go round it, or wait behind" : `${cue.left ? "◀ Left" : "Right ▶"} at ${Math.round(cue.target * KMH)} km/h`)
    hud.cueBar.style.width = cue.ahead ? "0%" : `${Math.round(Math.min(1, cue.inS / setup.cueLeadS) * 100)}%`
  }
}

/**
 * Contact is decided here, for this browser's car only, against every other car where this page
 * has it: a touch or a crash is this driver's to pay for. The others are never moved by it. They
 * were placed when the last frame was drawn and have moved on since, each at its own speed.
 */
const touchOthers = () => contactWith(mine, field, mine.t - fieldT)

/**
 * The pit wall watches the road ahead as well as the corners: closing fast on a car on this car's
 * line, it says LIFT, and lifting brakes the car as it does for a corner. Going round is the other
 * answer. `cue` is the corner's cue (or null); a corner that already says LIFT is left as it is.
 */
const AHEAD = { inS: 0, lift: true, target: 0, left: false, ahead: true }
const OTHER = { dist: 0, lat: 0, v: 0, crashed: false }
function carAhead(cue) {
  if (cue?.lift || !mine || !driving() || mine.finished) return cue
  for (const c of field) {
    if (c.me || c.f !== null || c.passing) continue
    OTHER.dist = c.d
    OTHER.lat = c.lat
    OTHER.v = c.v
    OTHER.crashed = c.crashed
    if (!closingOn(mine, OTHER)) continue
    AHEAD.target = c.v
    return AHEAD
  }
  return cue
}

/** One step of this browser's car, and what the driver sees of it. `alone` skips contact (practice, and a gap the page slept through). */
let lastCue = null
function drive(input, alone = false) {
  const wasCrashed = mine.crash > 0
  const wasSurface = mine.surface
  step(mine, setup, input)
  feel(wasCrashed, wasSurface, alone ? 0 : touchOthers())
}

/**
 * Advance this browser's car to the race clock, however many steps the frame owes: the driver's
 * hands, or the autopilot across a gap the page slept through (as the server's covers it).
 */
const driveStep = (asleep) => drive(asleep ? autopilot(mine, setup) : readInput(lastCue), asleep)
function advance(t) {
  if (mine) keepUp(mine, t, driveStep)
}

async function exchange(now) {
  const due = now - lastSend >= (driving() ? REPORT_MS : WATCH_MS)
  if (!due || practising || !state.race || state.race.result) return
  lastSend = now
  try {
    let res
    if (driving() && raceT() >= 0 && refused < 5) {
      reported = Math.max(reported, mine.dist)
      const body = { team: teamId, token, d: Math.round(reported * 10) / 10, v: Math.round(Math.max(0, mine.v) * 10) / 10, ft: mine.finishT, l: Math.round(mine.lat * 10) / 10, x: mine.crash > 0 ? 1 : 0 }
      res = await fetch("/api/race/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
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
      offset = sync(data.now - Date.now())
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
  practiceT = 0
  practising = true
  fieldKey = ""
  shape = ""
  render()
}

function stopPractice() {
  practising = false
  mine = null
  fieldKey = ""
  shape = ""
  releaseAll()
  render()
}
hud.driveExit.addEventListener("click", stopPractice)

/** One step of practice: round and round the lap, alone. */
function practiceStep() {
  drive(readInput(lastCue), true)
  if (mine.dist >= LAP_M) mine.dist -= LAP_M
}

let lastFrame = performance.now()
/** The seconds the last frame took, as they really were: everything that moves on the screen moves by time, not by frames. A page that slept counts ASLEEP_S, no more. */
let frameS = 0
/** How much of the way to its target a value eases in this frame, for one that eases `share` of it every sixtieth of a second. */
const ease = (share) => 1 - (1 - share) ** (frameS * 60)
/** The practice clock: it keeps time with the wall clock while the page is awake. */
let practiceT = 0
function frame(stamp) {
  const elapsed = Math.min(ASLEEP_S, Math.max(0, (stamp - lastFrame) / 1000))
  lastFrame = stamp
  frameS = elapsed
  try {
    if (viewOpen() && state) {
      const now = serverNow()
      shake = Math.max(0, shake - elapsed * 2.2)
      bumped = Math.max(0, bumped - elapsed)
      flash = Math.max(0, flash - elapsed * 1.6)
      for (const p of SPARKS) {
        if (p.life <= 0) continue
        p.life -= elapsed
        p.x += p.vx * elapsed
        p.y += p.vy * elapsed
      }
      if (practising) {
        /* Practice runs on its own clock, lap after lap, at the same speed on every screen: a slow one makes more steps to a frame, not a slower car. */
        practiceT += elapsed
        keepUp(mine, practiceT, practiceStep)
        lastCue = draw(now)
        showHud(lastCue, 0)
        hud.lights.classList.add("hidden")
        setText(hud.driveNote, touch ? "Practice: GO, BRAKE and steer. The race starts when the host says so." : "Practice: ↑ accelerate, ↓ brake, ← → steer. The race starts when the host says so.")
      } else if (state.race && !state.race.result && !mainHostOf(state)) {
        const t = raceT()
        if (driving()) advance(t)
        nextLine()
        exchange(Date.now())
        showLights(t)
        lastCue = carAhead(draw(now))
        showHud(lastCue, t)
        const g = entry()
        const lost = Date.now() - lastAnswer > LOST_MS && t > -6
        setText(hud.driveNote, !g ? "This team is not on the grid." : lost ? "No answer from the game: check this device's connection. The autopilot has your car until it is back." : t < 0 ? (driving() ? "Lights out and away we go: accelerate when the five red lights go out." : "Watching: the autopilot or another device drives this car.")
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
    fieldKey = ""
  }
  const showView = Boolean(t) && (racing || practising)
  if (!showView && viewOpen()) releaseAll()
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
      reported = -Infinity
      markCount = 0
      fieldKey = ""
    }
    return
  }
  if (practising) return
  mine = null
  if (state.race?.result) return renderResult(t)
  renderLobby(t)
}
