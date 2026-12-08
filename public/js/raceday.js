/**
 * Race day: the grid, the official view of every car during the race, the checks on what a
 * driver's browser reports, and the classification. Pure: the server keeps the clock and the live
 * snapshot and calls these; the projector and the driver page read the same shapes.
 *
 * The grid and the start are all that is saved. Every car has an autopilot run that follows from
 * its grid entry alone (physics.js is deterministic), so a car nobody drives, a car whose driver
 * drops out, and a server that forgot its live snapshot mid-race all still give one classification.
 */
import { standings } from "./model.js"
import { carFor } from "./car.js"
import { carSetup, simulate, distanceAt, timeAt, topSpeed, RACE_M, RACE_LAPS, GRID_GAP_M, MAX_RACE_S } from "./physics.js"
import { LAP_M, WALL_M } from "./track.js"

/** From the host's "Start race" to lights out: a moment to get ready, then five red lights a second apart. */
export const START_LEAD_MS = 8000
export const LIGHTS = 5
/** A driver whose reports stop for this long is taken over by the autopilot. */
export const DROP_S = 3
/** Once the first car has finished, the others have this long to finish. */
export const FINISH_GRACE_S = 20
/** No driver can cover more ground than the autopilot's run played this much faster, plus a few metres: the ceiling for a reported position. */
export const CEILING_PACE = 1.1
export const CEILING_M = 25
/** F1 points for the finishing order; a team's score is its table points plus four times these. */
export const POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1]
export const RACE_POINT_MULT = 4

/**
 * The grid, in ladder order: most seconds found starts on pole. Each entry carries the car as it
 * stood when the race started (the four attribute multipliers and the start hold), so the race
 * never depends on anything that could change afterwards.
 */
export function buildGrid(state) {
  const ids = state.settings.stations
  const budget = state.settings.budget
  return standings(state).map((row, i) => {
    const car = carFor(row.team, budget, ids)
    return { id: row.team.id, name: row.team.name, color: row.team.color, slot: i + 1, seconds: row.seconds, points: row.points, done: row.done, car: car.values, hold: car.hold }
  })
}

/** A grid entry's autopilot run: where it is every quarter second from lights out, and when it finishes. */
export const timelineFor = (g) => simulate(carSetup(g.car), { slot: g.slot, hold: g.hold })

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
 * distance covered. Grid order settles a tie.
 */
export function classify(grid, cars) {
  const slot = Object.fromEntries(grid.map((g) => [g.id, g.slot]))
  const order = [...cars].sort((a, b) => (a.f === null) - (b.f === null) || (a.f ?? 0) - (b.f ?? 0) || b.d - a.d || slot[a.id] - slot[b.id])
  const winner = order[0]
  return order.map((c, i) => ({
    id: c.id,
    position: i + 1,
    grid: slot[c.id],
    time: c.f === null ? null : Math.round(c.f * 1000) / 1000,
    gap: c.f === null || winner.f === null ? null : Math.round((c.f - winner.f) * 1000) / 1000,
    laps: c.f === null ? Math.max(0, Math.floor(c.d / LAP_M)) : RACE_LAPS,
    dist: Math.round(Math.max(0, c.d)),
    driver: c.m === "d",
    racePoints: POINTS[i] || 0,
  }))
}

/** The running order from a snapshot's cars (finishers first, by time; then by distance), with each car's lap. */
export function runningOrder(cars) {
  return [...cars].sort((a, b) => (a.f === null) - (b.f === null) || (a.f ?? 0) - (b.f ?? 0) || b.d - a.d).map((c, i) => ({ ...c, position: i + 1, lap: c.f !== null ? RACE_LAPS : Math.min(RACE_LAPS, Math.max(1, Math.floor(Math.max(0, c.d) / LAP_M) + 1)) }))
}
