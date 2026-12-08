/**
 * The projector: the lap-time ladder, the ticker and the grid while the room plays; then the race,
 * live, from above (every car in its team colour, the start lights, the timing tower); then the
 * podium, the readouts and What we learned. With ?team=<id> it is one team's readout.
 */
import * as C from "/js/catalog.js"
import { readoutFor, learnedFor, raceTime } from "/js/report.js"
import { readoutCard } from "/js/readoutview.js"
import { miniFit } from "/js/board.js"
import { podiumGraphic } from "/js/podium.js"
import { standings } from "/js/model.js"
import { carFor } from "/js/car.js"
import { miniBars } from "/js/carview.js"
import { TRACK, pointAt, LAP_M, ROAD_HALF_M } from "/js/track.js"
import { RACE_M, RACE_LAPS, GRID_GAP_M, GRID_LAT_M, timeAt, lateralAt } from "/js/physics.js"
import { runningOrder, timelineFor, LIGHTS, RACE_POINT_MULT, teamsOnly, computerCount, GRID_SIZE } from "/js/raceday.js"
import { carIcon, carGroup, carMark } from "/js/f1car.js"
import { phaseOf, phaseInfo, phaseRemainingMs, playOpen } from "/js/session.js"
import { COTA_PATH_D, COTA_VIEWBOX, COTA_TURNS } from "/js/cota.js"
import { el, clock, post, watchState, gameClock, installErrorLogging, instructionsButton, button, confirmDialog, patchSlot, setText, qrImage, WORDS, mainHostOf, hostLabel } from "/js/ui.js"

installErrorLogging("race")

const app = document.getElementById("app")
const lapBox = document.getElementById("lap")
const sub = document.getElementById("sub")
const params = new URLSearchParams(location.search)
const CYCLE_MS = 20_000
/** The readout cycle ends on this view: the four principles and how the room did. */
const LEARNED = "learned"
/** How many latest results the ticker shows. */
const TICKER_LINES = 5
/** How often the live race is read while it runs. */
const LIVE_MS = 300
const teamParam = params.get("team")

document.getElementById("tools").replaceChildren(instructionsButton("projector"), button(WORDS.returnHome, () => { location.href = "/" }, { small: true }))

let state = null
let offset = 0
/** The live race view while it is on screen: its DOM, the last snapshot and the animation frame. */
let live = null
let viewKey = ""
let gameId = null
let held = null
let cycleIndex = 0
let cycleAt = Date.now()

watchState((next, off) => {
  state = next
  offset = off
  if (!gameClock(state)) {
    lapBox.textContent = "--:--"
    sub.textContent = "Reconnecting to the game server"
    return
  }
  /* A restarted game: stay on the projector and start again from the empty ladder. */
  if (gameId && state.id !== gameId) {
    held = null
    cycleIndex = 0
    viewKey = ""
  }
  gameId = state.id
  render()
}, 1000)

const shortLabel = (name) => (name.length > 12 ? `${name.slice(0, 11)}…` : name)

function toast(text) {
  const node = el("div", { class: "toast" }, text)
  document.body.append(node)
  setTimeout(() => node.remove(), 2600)
}

function render() {
  if (teamParam) return renderTeamReadout()
  const phase = phaseOf(state)
  if ((phase !== "race" || mainHostOf(state)) && live) stopLive()
  /* On a linked computer the race is run, and shown live, on the main host: say where. Its result comes back here. */
  if (phase === "race" && mainHostOf(state)) return renderRaceElsewhere()
  if (phase === "race") return live?.startsAt === state.race.startsAt ? null : startLive()
  if (phase === "finish") return renderResults()
  if (phase === "readout") return renderReadouts()
  renderWaiting()
}

/* ------------------------------------------------------------ phase header */

function phaseHeader() {
  const phase = phaseOf(state)
  const ms = phaseRemainingMs(state, offset)
  /* A countdown only while a timer is running or paused; otherwise the phase's own word ("No timer" in an open session). */
  lapBox.textContent = Number.isFinite(ms) ? clock(ms) : phaseInfo(phase).idle
  lapBox.classList.toggle("idle", phase === "open")
  return phaseInfo(phase)
}

setInterval(() => {
  try {
    if (!state || !gameClock(state) || live) return
    const info = phaseHeader()
    const big = document.getElementById("phaseClock")
    if (big) big.textContent = lapBox.textContent
    if (!teamParam && phaseOf(state) === "readout" && !held && Date.now() - cycleAt > CYCLE_MS) {
      cycleIndex += 1
      cycleAt = Date.now()
      viewKey = ""
      renderReadouts()
    }
    if (info && sub.dataset.phase !== info.id) render()
  } catch (err) {
    console.error("[podium] race clock", err)
  }
}, 250)

/* ------------------------------------------------------------ before the race: phase, countdown, the ladder and the ticker */

/* The lap-time ladder: one car per team, as far right as the seconds its finished tables found. */
const LADDER_MAX = 1.5
const LANE_PX = 46
let ladder = null

function buildLadder(rows) {
  const lanes = new Map()
  const body = el("div", { class: "ladder-body", style: `height:${rows.length * LANE_PX}px` })
  for (const r of rows) {
    const sec = el("b", { class: "lane-sec" })
    const car = el("div", { class: "lane-car" }, carIcon({ color: r.team.color, mark: carMark(r.team), width: 76 }))
    const pos = el("span", { class: "lane-pos" })
    const name = el("span", { class: "lane-name" }, r.team.name)
    const gauges = el("span", { class: "fits lane-gauges", "data-team": r.team.id })
    const done = el("b", { class: "lane-done" })
    const lane = el("div", { class: "lane", "data-team": r.team.id, style: `--c:${r.team.color}` }, pos, name, el("div", { class: "lane-track" }, car), sec, gauges, done)
    body.append(lane)
    lanes.set(r.team.id, { lane, car, sec, pos, gauges, done, gaugeKey: "" })
  }
  const axis = el("div", { class: "ladder-axis" }, el("span", {}), el("span", {}),
    el("div", { class: "axis-track" }, [0, 0.5, 1, 1.5].map((v) => el("span", { style: `--p:${v / LADDER_MAX}` }, `${v.toFixed(2)} s`))), el("span", {}, "Found"), el("span", {}, "FIT per table"), el("span", {}, "Done"))
  const node = el("div", { class: "ladder", id: "lapLadder" }, axis, body)
  ladder = { node, lanes }
  updateLadder(rows)
  return node
}

/** Cars slide along their lane and lanes slide into their new place: a finished table moves the ladder at once. */
function updateLadder(rows) {
  const ids = state.settings.stations
  rows.forEach((r, i) => {
    const l = ladder.lanes.get(r.team.id)
    if (!l) return
    l.lane.style.transform = `translateY(${i * LANE_PX}px)`
    l.pos.textContent = String(i + 1)
    l.car.style.setProperty("--p", Math.min(1, r.seconds / LADDER_MAX).toFixed(3))
    l.car.dataset.seconds = r.seconds.toFixed(2)
    l.sec.textContent = r.seconds > 0 ? `−${r.seconds.toFixed(2)} s` : "0.00 s"
    const fits = ids.map((id) => r.tables[id])
    const gaugeKey = JSON.stringify(fits.map((t) => [t.finished, t.fit, t.state, t.upgrade?.id]))
    if (gaugeKey !== l.gaugeKey) {
      l.gaugeKey = gaugeKey
      l.gauges.replaceChildren(...fits.map((t) => miniFit(t.finished ? t.fit : NaN, { status: t.state, grey: !t.finished, size: 30, title: `${C.byId(C.STATIONS, t.station).name}: ${t.finished ? `FIT ${t.fit}${t.upgrade ? ` · ${C.upgradeLabel(t.upgrade)}` : ""}` : WORDS.notPlayed.toLowerCase()}` })))
    }
    l.done.textContent = `${r.done}/${ids.length}`
  })
}

/** The latest results, newest first: a table finished, a design not allowed, an upgrade earned. */
function updateTicker() {
  const list = (state.recent || []).slice(0, TICKER_LINES)
  patchSlot(document.getElementById("resultsTicker"), JSON.stringify(list.map((e) => [e.at, e.text])), () => (list.length
    ? list.map((e, i) => el("div", { class: `ev ${e.kind === "found" ? "good" : e.kind === "blocked" ? "bad" : "upgrade"}${i === 0 ? " newest" : ""}`, "data-kind": e.kind }, e.text))
    : el("p", { class: "muted small", id: "noResults" }, "Results appear here the moment a team finishes a table.")))
}

/** On a linked computer: where the race is started and shown, with the way there. */
function mainHostLinks() {
  const host = mainHostOf(state)
  return el("div", { class: "main-host-links" },
    el("a", { class: "btn primary link-btn", id: "mainHostProjector", href: `${host}/race.html` }, "Open the main host's Projector"),
    el("a", { class: "btn link-btn", id: "mainHostControls", href: `${host}/host.html` }, "Open its Host controls"))
}

function renderRaceElsewhere() {
  const key = `elsewhere-${state.race.startsAt}-${mainHostOf(state)}`
  if (viewKey === key) return
  viewKey = key
  lapBox.textContent = "RACE"
  sub.dataset.phase = "race"
  sub.textContent = `The ${C.FINALE.race} is on, on the main host.`
  app.replaceChildren(el("div", { class: "workspace-single" }, el("div", { class: "panel elsewhere", id: "raceElsewhere" },
    el("h2", {}, "The race is on"),
    el("p", {}, "This computer is linked to a main host, and the race is run and shown live there. The podium and the readouts appear here when it is classified."),
    qrImage(`${mainHostOf(state)}/race.html`, "QR code: the race on the main host"),
    el("p", { class: "muted" }, `${hostLabel(mainHostOf(state))}/race.html`),
    mainHostLinks())))
}

function runRacePanel() {
  if (mainHostOf(state)) return el("div", { class: "panel", id: "runRaceElsewhere" }, el("h3", {}, WORDS.runRace),
    el("p", { class: "small muted" }, "This computer is linked to a main host: the race is started there, from its Host controls or its Projector."), mainHostLinks())
  const password = el("input", { type: "password", id: "racePassword", placeholder: WORDS.racePassword, autocomplete: "off", maxlength: 64 })
  const go = async () => {
    if (!password.value) return toast(`Enter the ${WORDS.racePassword.toLowerCase()}`)
    if (playOpen(state) && !(await confirmDialog("Start the race now? Play ends for every table. Any team that has not entered is entered with the car it has, and a car with no driver races on autopilot.", WORDS.runRace))) return
    try {
      await post("/api/race/run", { password: password.value }, false)
    } catch (err) {
      password.value = ""
      toast(err.message)
    }
  }
  password.addEventListener("keydown", (e) => e.key === "Enter" && go())
  return el("div", { class: "panel", id: "runRacePanel" }, el("h3", {}, WORDS.runRace),
    el("div", { class: "row" }, password, el("button", { class: "btn primary", id: "runRaceBtn", onclick: go }, WORDS.runRace),
      el("span", { class: "small muted" }, "The race password is the host PIN. The race can start at any time, with or without a timer.")))
}

/** Who is on the grid: every team in ladder order with its car, whether it has entered and whether it has a driver, and where drivers go. */
function updateGrid(rows) {
  patchSlot(document.getElementById("gridSlot"), JSON.stringify([mainHostOf(state), rows.map((r) => [r.team.id, r.position, Boolean(r.team.entered), Boolean(state.seats?.[r.team.id]), r.seconds, Object.values(r.tables).map((t) => [t.state, t.fit, t.upgrade?.id])])]), () => [
    el("div", { class: "grid-chips", id: "gridChips" }, rows.map((r) => {
      const seat = Boolean(state.seats?.[r.team.id])
      return el("div", { class: `grid-chip${r.team.entered ? " entered" : ""}`, "data-team": r.team.id, style: `--c:${r.team.color}` },
        el("b", {}, carIcon({ color: r.team.color, mark: carMark(r.team), width: 44 }), `P${r.position} ${r.team.name}`), miniBars(carFor(r.team, state.settings.budget, state.settings.stations).values),
        el("span", {}, r.team.entered ? (seat ? "On the grid · driver ready" : "On the grid · no driver yet") : seat ? "Driver ready · not entered yet" : "Still at the tables"))
    }), el("div", { class: "grid-chip computer", id: "computerNote" }, el("b", {}, `+ ${computerCount(rows.length)} computer cars`), el("span", {}, `They fill the grid to ${Math.max(GRID_SIZE, rows.length + computerCount(rows.length))} and race on autopilot, behind the top three teams`))),
    el("div", { class: "drive-phone" },
      qrImage(`${mainHostOf(state) || location.origin}/drive.html`, "QR code: the driver's page"),
      el("p", { class: "drive-address", id: "driveAddress" }, "Drivers, one per team: scan this with a phone, or open ", el("b", {}, `${hostLabel(mainHostOf(state)) || location.host}/drive.html`), ", and tap your team. Or tap Drive on your team hub.")),
  ])
}

function renderWaiting() {
  const info = phaseHeader()
  sub.dataset.phase = info.id
  sub.textContent = info.line
  const rows = standings(state)
  const skeleton = JSON.stringify(["wait", info.id, mainHostOf(state), state.teams.map((t) => [t.id, t.name, t.color])])
  if (skeleton === viewKey && ladder && document.getElementById("lapLadder")) {
    updateLadder(rows)
    updateGrid(rows)
    return updateTicker()
  }
  if (document.activeElement?.id === "racePassword") return
  viewKey = skeleton
  ladder = null
  const lanes = rows.length ? buildLadder(rows) : null
  app.replaceChildren(el("div", { class: "projector" },
    el("div", { class: "projector-side" },
      el("div", { class: "panel phase-panel" }, el("div", { class: "phase-name" }, info.name),
        info.id === "open" ? null : el("div", { class: "phase-clock", id: "phaseClock" }, lapBox.textContent), el("p", { class: "muted" }, info.line)),
      el("div", { class: "panel" }, el("h2", {}, "Latest results"), el("div", { class: "ticker", id: "resultsTicker" }))),
    el("div", { class: "panel" }, el("h2", {}, "Lap-time ladder"), el("p", { class: "small muted" }, `Each car sits at the seconds per lap its finished tables have found (${WORDS.standardSetup.toLowerCase()} finds 0.00 s), and moves the moment a third choice locks. Four FIT rings per team, grey until that table is finished. The ladder is the grid: most seconds found starts on pole.`),
      lanes || el("div", { class: "empty-state", id: "noTeams" }, el("b", {}, "No teams yet"), el("p", { class: "muted" }, "Teams add themselves on the table iPads. Each one gets a car here the moment it joins.")),
      rows.length ? el("h2", { class: "grid-title" }, "The grid") : null,
      el("div", { id: "gridSlot" })),
    rows.length ? runRacePanel() : null))
  if (rows.length) updateGrid(rows)
  updateTicker()
}

/* ------------------------------------------------------------ the race, live from above */

const SVG_NS = "http://www.w3.org/2000/svg"
function svgNode(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  return node
}

/** The circuit from above: the COTA centreline as a road, the turn numbers and the start and finish line. */
function trackSvg() {
  const svg = svgNode("svg", { viewBox: COTA_VIEWBOX, class: "cota", role: "img", "aria-label": "Circuit of the Americas track map" })
  svg.append(svgNode("path", { d: COTA_PATH_D, fill: "none", stroke: "#3a404b", "stroke-width": 26, "stroke-linejoin": "round" }))
  svg.append(svgNode("path", { d: COTA_PATH_D, fill: "none", stroke: "#e6e9ef", "stroke-width": 2, "stroke-linejoin": "round", "stroke-dasharray": "2 10" }))
  for (const turn of COTA_TURNS) {
    const p = pointAt((turn.s * LAP_M))
    const label = svgNode("text", { x: p.x + 18, y: p.y - 14, fill: "#9aa3b2", "font-size": 18, "font-weight": 700 })
    label.textContent = turn.n
    svg.append(label)
  }
  const sf = pointAt(0)
  svg.append(svgNode("rect", { x: sf.x - 16, y: sf.y - 3, width: 32, height: 6, fill: "#fff" }))
  return svg
}

/** How large a car is drawn on the circuit (drawing units per metre of car), and how far across the drawn road a metre of lateral position moves it. */
const CAR_ON_MAP = 7
const LAT_ON_MAP = (13 / ROAD_HALF_M) * 0.8
const LABEL_H = 17

/** Start the live view for the race in the state: build it once, then move the cars every frame from the live snapshot. */
function startLive() {
  stopLive()
  const race = state.race
  const svg = trackSvg()
  const labels = svgNode("g", { class: "car-labels" })
  const cars = new Map(race.grid.map((g) => {
    /* The car: a ring under it when a driver is at the wheel, smoke over it when it has crashed. */
    const node = svgNode("g", { class: g.npc ? "car npc" : "car", "data-team": g.id })
    const ring = svgNode("circle", { r: 23, fill: "none", stroke: "#fff", "stroke-width": 2.5, class: "car-ring hidden" })
    const body = carGroup({ color: g.color, mark: carMark(g) })
    const smoke = svgNode("circle", { r: 17, fill: "rgba(200,200,200,0.65)", class: "car-smoke hidden" })
    node.append(ring, body, smoke)
    svg.append(node)
    /* Its name, on a plate of its own that is kept clear of the other plates. */
    const text = shortLabel(g.name)
    const width = Math.round(text.length * 7.4 + 12)
    /* A computer car's plate is quieter than a team's. */
    const plate = svgNode("g", { class: g.npc ? "car-label npc" : "car-label", "data-team": g.id })
    const lead = svgNode("line", { stroke: g.color, "stroke-width": 1.5 })
    const back = svgNode("rect", { width, height: LABEL_H, rx: 4, fill: g.npc ? "rgba(8,10,14,0.7)" : "rgba(8,10,14,0.88)", stroke: g.color, "stroke-width": g.npc ? 1 : 1.5 })
    const name = svgNode("text", { x: width / 2, y: 12.5, fill: g.npc ? "#aab2c0" : "#fff", "font-size": 12, "font-weight": g.npc ? 600 : 800, "text-anchor": "middle" })
    name.textContent = text
    plate.append(lead, back, name)
    labels.append(plate)
    return [g.id, { node, ring, body, smoke, plate, lead, width, shown: -g.slot * GRID_GAP_M, lat: g.slot % 2 ? GRID_LAT_M : -GRID_LAT_M, line: null, x: 0, y: 0, lx: 0, ly: 0 }]
  }))
  svg.append(labels)
  const lights = el("div", { class: "lights big", id: "startLights" }, Array.from({ length: LIGHTS }, () => el("i", {})))
  const tower = el("div", { class: "tower", id: "timingTower" })
  const lapLabel = el("div", { class: "race-lap", id: "raceLap" }, "Formation")
  app.replaceChildren(el("div", { class: "race-wrap", id: "liveRace" },
    el("div", { class: "panel track-panel", id: "trackPanel" }, lapLabel, lights, svg),
    el("div", { class: "panel" }, el("h3", { style: "margin-bottom:8px" }, "Timing"), tower,
      el("p", { class: "small muted", style: "margin:10px 0 0" }, "White ring: a driver at the wheel. Each car's four bars are aero grip, power, consistency and pit wall, built at the four tables. The grey cars are computer cars: they fill the grid."))))
  sub.dataset.phase = "race"
  sub.textContent = `The ${C.FINALE.race}: ${RACE_LAPS} laps, in the cars the teams built.`
  viewKey = ""
  live = { startsAt: race.startsAt, cars, lights, tower, lapLabel, snap: null, lastFetch: 0, towerKey: "", frame: 0 }
  live.frame = requestAnimationFrame(liveFrame)
}

/**
 * Keep the name plates apart: each wants to sit just above and to the right of its car; taken in
 * order down the screen, a plate that would cover one already placed is moved below it. A plate
 * that has had to move is tied to its car by a short line.
 */
function placeLabels(list) {
  list.sort((a, b) => a.y - b.y || a.x - b.x)
  for (let i = 0; i < list.length; i++) {
    const c = list[i]
    c.lx = Math.min(1000 - c.width - 2, Math.max(2, c.x + 14))
    c.ly = Math.max(2, c.y - 28)
    for (let pass = 0; pass < list.length; pass++) {
      let moved = false
      for (let j = 0; j < i; j++) {
        const o = list[j]
        if (c.lx < o.lx + o.width + 3 && o.lx < c.lx + c.width + 3 && c.ly < o.ly + LABEL_H + 2 && o.ly < c.ly + LABEL_H + 2) {
          c.ly = o.ly + LABEL_H + 2
          moved = true
        }
      }
      if (!moved) break
    }
    c.plate.setAttribute("transform", `translate(${c.lx.toFixed(1)} ${c.ly.toFixed(1)})`)
    /* The line runs from the plate's nearest edge back to the car, in the plate's own coordinates. */
    c.lead.setAttribute("x1", (c.x - c.lx).toFixed(1))
    c.lead.setAttribute("y1", (c.y - c.ly).toFixed(1))
    c.lead.setAttribute("x2", Math.min(c.width, Math.max(0, c.x - c.lx)).toFixed(1))
    c.lead.setAttribute("y2", c.ly + LABEL_H < c.y ? LABEL_H : 0)
  }
}

function stopLive() {
  if (live) cancelAnimationFrame(live.frame)
  live = null
}

async function fetchLive() {
  try {
    const res = await fetch("/api/race/live", { cache: "no-store" })
    const data = await res.json()
    if (!live || !Number.isFinite(data.now)) return
    offset = data.now - Date.now()
    if (data.cars) live.snap = { now: data.now, t: (data.now - data.startsAt) / 1000, cars: data.cars }
  } catch {
    /* The next read will do. */
  }
}

function liveFrame() {
  if (!live || !state?.race) return
  try {
    const now = Date.now()
    if (now - live.lastFetch >= LIVE_MS) {
      live.lastFetch = now
      fetchLive()
    }
    const t = (now + offset - live.startsAt) / 1000
    /* Five red lights, a second apart, then all out. */
    const lit = t >= 0 ? 0 : Math.min(LIGHTS, Math.max(0, Math.floor(t + LIGHTS + 1)))
    ;[...live.lights.children].forEach((light, i) => light.classList.toggle("on", i < lit))
    live.lights.classList.toggle("go", t >= 0 && t < 1.5)
    live.lights.classList.toggle("hidden", t >= 1.5)
    const age = live.snap ? Math.min(0.8, Math.max(0, (now + offset - live.snap.now) / 1000)) : 0
    /* A car on autopilot is where its own run puts it across the road: worked out one car a frame. */
    for (const g of state.race.grid) {
      const car = live.cars.get(g.id)
      if (car.line) continue
      car.line = timelineFor(g)
      break
    }
    const placed = []
    const rows = state.race.grid.map((g) => {
      const c = live.snap?.cars.find((x) => x.id === g.id)
      const car = live.cars.get(g.id)
      const target = !c ? -g.slot * GRID_GAP_M : c.f !== null ? RACE_M : Math.min(RACE_M, c.d + c.v * Math.min(1, c.m === "d" ? age + Math.max(0, live.snap.t - (c.at ?? live.snap.t)) : age))
      const was = car.shown
      car.shown = Math.abs(target - car.shown) > 80 ? target : car.shown + (target - car.shown) * 0.2
      const side = c && c.l !== undefined ? c.l : car.line && t > 0 ? lateralAt(car.line, timeAt(car.line, car.shown)) : car.lat
      const before = car.lat
      car.lat += (side - car.lat) * 0.2
      const yaw = car.shown - was > 0.05 ? Math.max(-0.5, Math.min(0.5, (car.lat - before) / (car.shown - was))) : 0
      const p = pointAt(car.shown, car.lat * LAT_ON_MAP * TRACK.scale)
      const crashed = Boolean(c?.x)
      car.x = p.x
      car.y = p.y
      /* A crashed car turns on the spot and smokes; otherwise it points along the road, and across it as it moves over. */
      const turn = crashed ? (now / 4) % 360 : ((p.heading - yaw) * 180) / Math.PI
      car.node.setAttribute("transform", `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`)
      car.body.setAttribute("transform", `rotate(${turn.toFixed(1)}) scale(${CAR_ON_MAP})`)
      car.ring.classList.toggle("hidden", !(c && c.m === "d"))
      car.smoke.classList.toggle("hidden", !crashed)
      placed.push(car)
      return { id: g.id, d: car.shown, v: c?.v || 0, f: c?.f ?? null, m: c?.m || "a", x: crashed, g }
    })
    placeLabels(placed)
    const order = runningOrder(rows)
    const leader = order[0]
    setText(live.lapLabel, t < 0 ? "Lights…" : leader.f !== null ? "Chequered flag" : `Lap ${leader.lap} / ${RACE_LAPS}`)
    setText(lapBox, t < 0 ? "GRID" : `LAP ${leader.lap}/${RACE_LAPS}`)
    const key = order.map((c) => `${c.id}:${c.lap}:${c.f ?? Math.round((leader.d - c.d) / 8)}:${c.m}:${c.x ? 1 : 0}`).join("|")
    if (key !== live.towerKey) {
      live.towerKey = key
      live.tower.replaceChildren(...order.map((c, i) => {
        const gap = c.f !== null ? raceTime(c.f) : i === 0 ? "Leader" : `+${((leader.d - c.d) / Math.max(25, leader.v || c.v)).toFixed(1)} s`
        return el("div", { "data-team": c.id, "data-mode": c.g.npc ? "n" : c.m, class: `${c.x ? "crashed" : ""}${c.g.npc ? " npc" : ""}`.trim() }, el("span", {}, i + 1), el("i", { style: `background:${c.g.color}` }), el("span", { class: "tname" }, el("b", {}, c.g.name), el("small", {}, c.g.npc ? `computer car ${c.g.number}` : c.x ? "CRASH: back on the track in a moment" : c.m === "d" ? "driver" : "autopilot")), miniBars(c.g.car), el("span", { class: "tlap" }, c.f !== null ? "🏁" : `L${c.lap}`), el("span", { class: "tgap" }, gap))
      }))
    }
  } catch (err) {
    console.error("[podium] live race frame", err)
  }
  if (live) live.frame = requestAnimationFrame(liveFrame)
}

/* ------------------------------------------------------------ podium and classification */

function renderResults() {
  const race = state.race
  const key = `results-${race.startsAt}`
  if (viewKey === key) return
  viewKey = key
  lapBox.textContent = "FLAG"
  sub.dataset.phase = "finish"
  sub.textContent = `Chequered flag at the ${C.FINALE.race}. Readouts are next.`
  const classification = el("table", { class: "grid", id: "classification" },
    el("thead", {}, el("tr", {}, ["Pos", "Car", "Time", "Gap", "Grid", "Built", "Among the teams", "Computer cars beaten", "Found per lap", "Points"].map((h) => el("th", {}, h)))),
    el("tbody", {}, race.result.classification.map((r) => {
      const g = race.grid.find((x) => x.id === r.id)
      /* Every car is in the classification; the places among the teams, the points and the podium are the teams' own. */
      return el("tr", { "data-team": r.id, class: r.npc ? "npc" : "" },
        el("td", {}, el("b", {}, r.position)), el("td", {}, el("b", { style: `color:${g.color}` }, g.name), el("small", { class: "muted" }, r.npc ? ` · computer car ${g.number}` : r.driver ? " · driven" : " · autopilot")),
        el("td", {}, raceTime(r.time)), el("td", {}, r.position === 1 ? "First home" : r.gap === null ? `${r.laps} lap${r.laps === 1 ? "" : "s"}` : `+${r.gap.toFixed(2)} s`),
        el("td", {}, `P${r.grid}`), el("td", {}, miniBars(g.car)),
        el("td", {}, r.npc ? "–" : el("b", {}, `P${r.teamPosition}`)), el("td", {}, r.npc || !r.npcs ? "–" : `${r.beat} of ${r.npcs}`),
        el("td", {}, r.npc ? "–" : `${g.seconds.toFixed(2)} s`), el("td", {}, r.npc ? "–" : el("b", {}, g.points + r.racePoints * RACE_POINT_MULT)))
    })))
  app.replaceChildren(el("div", { class: "race-report" }, podiumGraphic(race),
    el("div", { class: "panel" }, el("h2", { style: "margin-bottom:8px" }, `${C.FINALE.race} classification`), el("div", { class: "table-scroll" }, classification),
      el("p", { class: "small muted", id: "classificationNote" }, `Every car is classified. The podium and the points are the teams': table points plus race points × ${RACE_POINT_MULT}, by the order the teams finished in among themselves. Computer cars score nothing.`))))
}

/* ------------------------------------------------------------ readouts, ending on What we learned */

/** The views the projector cycles through: every team's readout in championship order, then What we learned. */
const cycleIds = () => [...teamsOnly(state.race.result.classification).map((c) => c.id), LEARNED]

function readoutChooser(active) {
  const hold = (id) => { held = id; viewKey = ""; renderReadouts() }
  return el("div", { class: "readout-chooser", id: "readoutChooser" },
    teamsOnly(state.race.result.classification).map((c) => state.race.grid.find((g) => g.id === c.id)).map((g) => el("button", { class: `chooser-chip${g.id === active ? " on" : ""}`, "data-team": g.id, style: `--c:${g.color}`, onclick: () => hold(g.id) }, g.name)),
    el("button", { class: `chooser-chip${active === LEARNED ? " on" : ""}`, id: "learnedChip", style: "--c:#22c55e", onclick: () => hold(LEARNED) }, "What we learned"),
    held ? button("Cycle", () => { held = null; cycleAt = Date.now(); viewKey = ""; renderReadouts() }, { small: true }) : el("span", { class: "muted small" }, `Cycling every ${CYCLE_MS / 1000} s · tap one to hold`))
}

/** The four principles, each with how the room did on it. */
function learnedView() {
  return el("div", { class: "learned", id: "learned" },
    el("h2", {}, "What we learned"),
    el("div", { class: "learned-grid" }, learnedFor(state).map((l) => el("section", { class: "learned-card", "data-station": l.station, style: `--table:${l.color}` },
      el("span", { class: "problem-tag" }, l.name),
      el("p", { class: "learned-why" }, l.why),
      el("p", { class: "learned-provider" }, l.provider),
      el("p", { class: "learned-room" }, l.room, l.upgrades ? ` ${l.upgrades} upgrade${l.upgrades === 1 ? "" : "s"} earned from the Solutions Architect.` : "")))))
}

function renderReadouts() {
  const ids = cycleIds()
  const id = held || ids[cycleIndex % ids.length]
  const team = state.teams.find((t) => t.id === id)
  const key = `readout-${state.race.startsAt}-${id}-${Boolean(held)}`
  if ((!team && id !== LEARNED) || viewKey === key) return
  viewKey = key
  sub.dataset.phase = "readout"
  sub.textContent = id === LEARNED ? "What we learned: the four principles, and how the room did" : "Readouts: what went well and what to do differently"
  app.replaceChildren(el("div", { class: "readout-page" }, readoutChooser(id), id === LEARNED ? learnedView() : readoutCard(readoutFor(team, state.race, state.settings.stations, state.settings.budget))))
}

/** race.html?team=<id>: one team's readout on one screen, for a screenshot. */
function renderTeamReadout() {
  const team = state.teams.find((t) => t.id === teamParam)
  const phase = phaseOf(state)
  const info = phaseHeader()
  sub.dataset.phase = info.id
  const key = JSON.stringify(["team", teamParam, state.race?.startsAt, Boolean(team), phase])
  if (viewKey === key) return
  viewKey = key
  if (!team) {
    sub.textContent = "Readout"
    return app.replaceChildren(el("div", { class: "workspace-single" }, el("div", { class: "state-banner info" }, "That team is not in this game.")))
  }
  if (!state.race?.result) {
    sub.textContent = `${team.name} readout`
    return app.replaceChildren(el("div", { class: "workspace-single" }, el("div", { class: "state-banner info" }, `${team.name}: your readout appears here after the race. Now: ${info.name}.`)))
  }
  sub.textContent = `${team.name} readout · ${C.FINALE.race}`
  app.replaceChildren(el("div", { class: "readout-page single" }, readoutCard(readoutFor(team, state.race, state.settings.stations, state.settings.budget))))
}
