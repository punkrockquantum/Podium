/**
 * Race day: the grid, the official view of every car during the race, the checks on what a
 * driver's browser reports, and the classification. Pure: the server keeps the clock and the live
 * snapshot and calls these; the projector and the driver page read the same shapes.
 *
 * The grid and the start are all that is saved. Every car has an autopilot run that follows from
 * its grid entry alone (physics.js is deterministic), so a car nobody drives, a car whose driver
 * drops out, and a server that forgot its live snapshot mid-race all still give one classification.
 *
 * The teams do not race alone: computer cars fill the grid. They are grid entries like any other
 * (marked `npc`), always on autopilot, and they are in the running order and the classification;
 * the podium, the points and the readouts are the teams' own.
 */
import { standings } from "./model.js"
import { carFor } from "./car.js"
import { BASE, carSetup, simulate, distanceAt, timeAt, topSpeed, RACE_M, RACE_LAPS, GRID_GAP_M, MAX_RACE_S } from "./physics.js"
import { LAP_M, WALL_M } from "./track.js"

/** From the host's "Start race" to lights out: a moment to get ready, then five red lights a second apart. */
export const START_LEAD_MS = 8000
export const LIGHTS = 5
/** A driver whose reports stop for this long is taken over by the autopilot. */
export const DROP_S = 3
/**
 * The game's clock as a device reads it. Every answer from the game carries the game's time, and a
 * `sample` is that time less the device's own at the moment the page got to the answer. A slow
 * link or a busy page (a frame that took long) gets to it late, which makes the game's clock look
 * earlier than it is, never later. So of the last `keep` answers, the one that puts the game's
 * clock latest is the nearest to the truth: the race clock does not stutter, step back or fall
 * behind because the page was slow. A clock that really has changed (the device's was set) is
 * followed once `keep` answers have said so. Returns the offset to add to the device's clock.
 */
export function clockSync(keep = 8) {
  const recent = []
  return (sample) => {
    if (Number.isFinite(sample)) {
      recent.push(sample)
      if (recent.length > keep) recent.shift()
    }
    return recent.length ? Math.max(...recent) : 0
  }
}
/** Once the first car has finished, the others have this long to finish. */
export const FINISH_GRACE_S = 20
/** No driver can cover more ground than the autopilot's run played this much faster, plus a few metres: the ceiling for a reported position. */
export const CEILING_PACE = 1.1
export const CEILING_M = 25
/** F1 points for the finishing order; a team's score is its table points plus four times these. */
export const POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1]
export const RACE_POINT_MULT = 4

/** Computer cars fill the grid to this many cars, and there are never fewer than COMPUTER_MIN of them. */
export const GRID_SIZE = 12
export const COMPUTER_MIN = 2
/** This many of the best teams start ahead of every computer car; behind them the grid is mixed. */
export const FRONT_TEAMS = 3
/**
 * The computer cars: invented teams, a number each, a muted livery, and how each likes to drive
 * (`share` of the racing line, and `wide` metres to its own side of it: the grid is two files, and
 * each computer car keeps to the side it started on). No real team is meant by any of them.
 */
export const COMPUTER_CARS = Object.freeze([
  { name: "Biscuit Tin GP", number: 52, color: "#8b95a7", share: 0.66, wide: 1.5 },
  { name: "Turnip Racing", number: 57, color: "#a2917f", share: 0.61, wide: 1.35 },
  { name: "Lawnmower GP", number: 61, color: "#7f9a8b", share: 0.72, wide: 1.6 },
  { name: "Soggy Bottom", number: 64, color: "#9887a6", share: 0.6, wide: 1.45 },
  { name: "Plan B Racing", number: 68, color: "#8f9c7c", share: 0.7, wide: 1.3 },
  { name: "Spare Parts", number: 73, color: "#a78d8d", share: 0.63, wide: 1.55 },
  { name: "Wobbly Wheel", number: 76, color: "#7d93a8", share: 0.58, wide: 1.4 },
  { name: "Gravel Hunters", number: 79, color: "#a89c84", share: 0.7, wide: 1.65 },
  { name: "Late Brakers", number: 82, color: "#88a09c", share: 0.68, wide: 1.35 },
  { name: "Bold Strategy", number: 86, color: "#a08a9b", share: 0.62, wide: 1.5 },
  { name: "Pit Lane Pigeons", number: 91, color: "#9aa0a8", share: 0.71, wide: 1.4 },
  { name: "Teapot Racing", number: 95, color: "#93907d", share: 0.59, wide: 1.6 },
])
/** Each computer car leaves its slot this many seconds after the car in the slot ahead could: a field that gets away in order, not on top of itself. */
export const REACTION_S = 0.12
/** Their pace, as all four attributes at once: from a little slower than the standard car to about the reference build (four tables in the zone, no upgrades), which still beats them all. */
export const COMPUTER_PACE = Object.freeze([0.994, 1.037])

/** How many computer cars a grid of `teams` teams gets. */
export const computerCount = (teams) => Math.max(COMPUTER_MIN, GRID_SIZE - teams)

/** A small seeded generator (mulberry32): the same seed always gives the same numbers. */
function seeded(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * The computer cars for one race, fastest first: which of them turn up, and how quick each is,
 * follow from `seed` (the race's start time) alone. Their pace is spread evenly over COMPUTER_PACE.
 */
export function computerCars(count, seed = 0) {
  const random = seeded(Math.floor(seed) % 4294967296)
  random()
  const pool = COMPUTER_CARS.map((c) => c)
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  const [slow, fast] = COMPUTER_PACE
  return pool.slice(0, Math.min(count, pool.length)).map((c, i, all) => {
    const pace = Math.round((fast - ((fast - slow) * i) / Math.max(1, all.length - 1)) * 1000) / 1000
    return { id: `n${i + 1}`, npc: true, name: c.name, number: c.number, color: c.color, car: { aero: pace, power: pace, consistency: pace, pitwall: pace }, hold: 0, share: c.share, bias: c.wide }
  })
}

/**
 * The grid. The teams are in ladder order (most seconds found starts on pole) and the best
 * FRONT_TEAMS of them start at the front; behind them the other teams and the computer cars are
 * mixed, each kind in its own order. Each entry carries the car as it stood when the race started
 * (the four attribute multipliers and the start hold; a computer car's line too), so the race never
 * depends on anything that could change afterwards. `seed` chooses the computer cars.
 */
export function buildGrid(state, seed = 0) {
  const ids = state.settings.stations
  const budget = state.settings.budget
  const teams = standings(state).map((row) => {
    const car = carFor(row.team, budget, ids)
    return { id: row.team.id, name: row.team.name, color: row.team.color, seconds: row.seconds, points: row.points, done: row.done, car: car.values, hold: car.hold }
  })
  const computers = computerCars(computerCount(teams.length), seed)
  const front = teams.slice(0, FRONT_TEAMS)
  const rest = teams.slice(FRONT_TEAMS)
  /* Behind the front, the other teams are spread evenly through the computer cars. */
  const places = rest.length + computers.length
  const teamAt = new Set(rest.map((_, j) => Math.floor(((j + 0.5) * places) / rest.length)))
  const mixed = Array.from({ length: places }, (_, i) => (teamAt.has(i) ? rest.shift() : computers.shift()))
  /* A computer car keeps to its own side of the grid (odd slots are on the left), and gets away a moment after the slot ahead. */
  const placed = (g, slot) => (g.npc ? { ...g, slot, bias: (slot % 2 ? 1 : -1) * Math.abs(g.bias), hold: Math.round(REACTION_S * (slot - 1) * 100) / 100 } : { ...g, slot })
  return [...front, ...mixed].map((g, i) => placed(g, i + 1))
}

/** A grid entry's autopilot run: where it is every quarter second from lights out, and when it finishes. */
export const timelineFor = (g) => simulate(carSetup(g.car, { share: Number.isFinite(g.share) ? g.share : BASE.share, bias: Number.isFinite(g.bias) ? g.bias : 0 }), { slot: g.slot, hold: g.hold })

/** The teams' own entries on a grid (or rows of a classification): everything but the computer cars. */
export const teamsOnly = (list) => (list || []).filter((x) => !x.npc)

const gridDist = (g) => -g.slot * GRID_GAP_M

/**
 * One car as the race officials see it `t` seconds after lights out.
 * `live` is the driver's last accepted report ({ d, v, at, ft, l?, x? }) or undefined; `line` the
 * car's autopilot run (null while it is still being worked out: the car is then shown on its grid
 * slot). Returns { id, d, v, f, m }: distance, speed, finishing time (or null) and who is driving
 * ("d" a driver, "a" the autopilot); for a driven car also `l`, where it is across the road, and
 * `x` when it has crashed and is being put back (both as its driver last said).
 */
export function carAt(g, line, live, t) {
  if (live && live.ft !== null && live.ft !== undefined) return { id: g.id, d: RACE_M, v: 0, f: live.ft, m: "d" }
  if (t <= 0) return { id: g.id, d: gridDist(g), v: 0, f: null, m: "a" }
  if (live && t - live.at <= DROP_S) return { id: g.id, d: Math.min(RACE_M, live.d), v: live.v, f: null, m: "d", at: live.at, ...(live.l === undefined ? {} : { l: live.l }), ...(live.x ? { x: 1 } : {}) }
  if (!line) return { id: g.id, d: live ? live.d : gridDist(g), v: 0, f: null, m: "a" }
  /* The autopilot: from the start, or from where the driver's reports stopped. */
  const shift = live ? timeAt(line, live.d) - live.at : 0
  const finish = line.finishT === null ? null : line.finishT - shift
  if (finish !== null && t >= finish) return { id: g.id, d: RACE_M, v: 0, f: finish, m: "a" }
  const d = distanceAt(line, Math.max(0, t + shift))
  const v = (distanceAt(line, Math.max(0, t + shift) + 0.25) - d) / 0.25
  return { id: g.id, d, v, f: null, m: "a" }
}

/**
 * Why a driver's report cannot be accepted, or null. A report is { d, v, ft?, l?, x? }: distance
 * and speed now, the finishing time once the car has finished, and optionally where the car is
 * across the road (metres, between the barriers) and whether it has crashed (0 or 1). It must move
 * forward, stay under the ceiling of what that car could possibly have covered, and finish no
 * earlier than that allows. A finished car may say so again later (its first word may have been
 * lost): the same ceiling applies. The officials referee progress, not contact: a crash is the
 * driver's word, and costs only the driver.
 */
export function reportProblem(g, line, last, report, t) {
  const { d, v, ft, l, x } = report
  if (![d, v].every(Number.isFinite) || (ft !== undefined && ft !== null && !Number.isFinite(ft))) return "A report is a distance and a speed"
  if (l !== undefined && !(Number.isFinite(l) && Math.abs(l) <= WALL_M + 0.5)) return "That is not on the circuit"
  if (x !== undefined && x !== 0 && x !== 1) return "A crash is 0 or 1"
  if (t < 0) return d <= gridDist(g) + 1 && v === 0 ? null : "The lights are still on"
  if (v < 0 || v > topSpeed(g.car) * 1.05) return "No car is that fast"
  if (d < gridDist(g) - 1 || d > RACE_M + 60) return "That is not on the circuit"
  if (last && d < last.d - 0.5) return "A car cannot go backwards"
  if (d > distanceAt(line, t * CEILING_PACE) + CEILING_M) return "No driver could have got that far yet"
  if (d >= RACE_M) {
    if (!Number.isFinite(ft)) return "A finished car reports its finishing time"
    if (ft > t + 0.5 || distanceAt(line, ft * CEILING_PACE) + CEILING_M < RACE_M) return "No driver could have finished by then"
  }
  return null
}

/**
 * When the race is over, in seconds after lights out, or null while it is still running: when
 * every car has finished, or FINISH_GRACE_S after the first one did, or at the latest MAX_RACE_S.
 * `cars` are every car's carAt() for the same `t`.
 */
export function raceOver(cars, t) {
  const finished = cars.filter((c) => c.f !== null).map((c) => c.f)
  if (finished.length === cars.length) return Math.max(...finished)
  if (finished.length && t >= Math.min(...finished) + FINISH_GRACE_S) return Math.min(...finished) + FINISH_GRACE_S
  return t >= MAX_RACE_S ? MAX_RACE_S : null
}

/**
 * The classification from every car's state at the end: finishers by time, then the rest by
 * distance covered. Grid order settles a tie. Every car is in it, computer cars marked `npc`.
 * The teams are ranked among themselves (`teamPosition`), and that is what the podium and the race
 * points go by; each team's row also says how many of the computer cars it beat (`beat` of `npcs`).
 */
export function classify(grid, cars) {
  const entry = Object.fromEntries(grid.map((g) => [g.id, g]))
  const order = [...cars].sort((a, b) => (a.f === null) - (b.f === null) || (a.f ?? 0) - (b.f ?? 0) || b.d - a.d || entry[a.id].slot - entry[b.id].slot)
  const winner = order[0]
  const npcs = order.filter((c) => entry[c.id].npc).length
  let teams = 0
  let passed = 0
  return order.map((c, i) => {
    const npc = Boolean(entry[c.id].npc)
    if (npc) passed += 1
    else teams += 1
    return {
      id: c.id,
      position: i + 1,
      grid: entry[c.id].slot,
      time: c.f === null ? null : Math.round(c.f * 1000) / 1000,
      gap: c.f === null || winner.f === null ? null : Math.round((c.f - winner.f) * 1000) / 1000,
      laps: c.f === null ? Math.max(0, Math.floor(c.d / LAP_M)) : RACE_LAPS,
      dist: Math.round(Math.max(0, c.d)),
      driver: c.m === "d",
      ...(npc ? { npc: true, racePoints: 0 } : { teamPosition: teams, racePoints: POINTS[teams - 1] || 0, beat: npcs - passed, npcs }),
    }
  })
}

/** "Beat 7 of 9 computer cars", or "" for a race that had none. */
export const beatLine = (row) => (row?.npcs ? `Beat ${row.beat} of ${row.npcs} computer car${row.npcs === 1 ? "" : "s"}` : "")

/** The running order from a snapshot's cars (finishers first, by time; then by distance), with each car's lap. */
export function runningOrder(cars) {
  return [...cars].sort((a, b) => (a.f === null) - (b.f === null) || (a.f ?? 0) - (b.f ?? 0) || b.d - a.d).map((c, i) => ({ ...c, position: i + 1, lap: c.f !== null ? RACE_LAPS : Math.min(RACE_LAPS, Math.max(1, Math.floor(Math.max(0, c.d) / LAP_M) + 1)) }))
}
