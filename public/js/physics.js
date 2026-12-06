/**
 * The race's physics: one car on the circuit's centreline, one control. Hold to accelerate, release
 * to brake; the car steers itself. Every point of the lap has a speed it can be taken at, set by the
 * car's aero grip: arrive faster and the car runs wide, scrubs speed and is slow away from the
 * corner. Pure and deterministic, with a fixed time step, so the driver's browser, the autopilot, the
 * server's sanity checks and the tests all compute exactly the same race.
 *
 * A car's four attributes (car.js) enter through `carSetup`:
 *   aero grip    how fast it can take corners
 *   power        acceleration and top speed
 *   consistency  how much grip and power fade with every lap completed
 *   pit wall     how early and how accurately the braking cue shows (and how early the autopilot,
 *                which drives to that cue, has to brake to be safe)
 */
import { TRACK, LAP_M, indexAt } from "./track.js"

/** The fixed time step, the race distance and the grid. */
export const DT = 1 / 60
export const RACE_LAPS = 3
export const RACE_M = RACE_LAPS * LAP_M
export const GRID_GAP_M = 8
/** A timeline keeps a car's distance every this many seconds (what the server and the projector read). */
export const SAMPLE_S = 0.25
/** Nothing is simulated past this many seconds: a car that is never driven still ends its race. */
export const MAX_RACE_S = 300

/** The standard car (every attribute 1.00). Tuned for a lap of about half a minute on autopilot. */
export const BASE = Object.freeze({
  vmax: 88, // m/s, about 315 km/h
  accel: 18, // m/s² from rest; falls with (v / vmax)² like an engine reaching its drag limit
  brake: 36, // m/s² when the driver lifts
  grip: 60, // m/s² of cornering: a corner of radius r can be taken at √(grip × r)
  fade: 0.033, // share of grip and power lost with each lap completed
  margin: 0.24, // seconds before the last moment at which the autopilot brakes
  care: 0.97, // the share of a corner's speed the autopilot dares to use
  overspeed: 1.03, // above this multiple of a point's speed the car runs wide
  scrub: 28, // m/s² lost while running wide, whatever the driver does
  regain: 0.85, // the car is back under control once it is down to this share of the point's speed
  wideProgress: 0.7, // share of its speed a car running wide turns into progress: the wide line is the long way round
  recoverS: 0.8, // seconds of weak acceleration after running wide
  recoverPower: 0.3,
})

/** How strongly one unit of each attribute (1.00 → 2.00) moves the car. Tuned so a +6% car is about 7% faster. */
const GAIN = Object.freeze({ grip: 1.25, accel: 3, vmax: 1.2, fade: 0.55, margin: 3.2 })

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
/** A car's top speed from its power attribute, without building the whole car. */
export const topSpeed = ({ power = 1 } = {}) => BASE.vmax * (1 + GAIN.vmax * (power - 1))
const lapOf = (dist) => clamp(Math.floor(dist / LAP_M), 0, RACE_LAPS - 1)

/**
 * A car ready to race, from its four attributes (multipliers around 1.00). For each lap it holds
 * `limits` (the speed each point can be taken at) and `envelope` (the fastest speed from which the
 * car can still brake for everything ahead): the autopilot and the braking cue both read the envelope.
 */
export function carSetup({ aero = 1, power = 1, consistency = 1, pitwall = 1 } = {}) {
  const grip = BASE.grip * (1 + GAIN.grip * (aero - 1))
  const accel = BASE.accel * (1 + GAIN.accel * (power - 1))
  const vmax = topSpeed({ power })
  const fade = clamp(BASE.fade - GAIN.fade * (consistency - 1), 0, 0.08)
  const margin = clamp(BASE.margin - GAIN.margin * (pitwall - 1), 0.04, 0.5)
  const { n, ds, curv } = TRACK
  const factors = Array.from({ length: RACE_LAPS }, (_, lap) => 1 - fade * lap)
  const limits = factors.map((f) => Float32Array.from(curv, (k) => Math.min(vmax, Math.sqrt((grip * f) / Math.max(k, 1e-5)))))
  const envelope = limits.map((limit) => {
    const v = Float32Array.from(limit)
    for (let pass = 0; pass < 2; pass++) for (let i = n - 1; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[(i + 1) % n] ** 2 + 2 * BASE.brake * ds))
    return v
  })
  return {
    attributes: { aero, power, consistency, pitwall },
    grip, accel, vmax, fade, margin, factors, limits, envelope,
    /* The braking cue a human driver gets: how many seconds ahead it shows, how late it is, and whether some corners get none. */
    cueLeadS: clamp(0.8 + 14 * (pitwall - 1), 0.3, 2),
    cueLateS: clamp(8 * (1 - pitwall), 0, 0.5),
    cueDrops: pitwall < 0.99,
  }
}

/** The speed the circuit allows at `dist`, between the two points either side of it. */
function limitAt(limits, dist) {
  const f = dist / TRACK.ds
  const i = indexAt(dist)
  return limits[i] + (limits[(i + 1) % TRACK.n] - limits[i]) * (f - Math.floor(f))
}

/** A car on the grid: `slot` 1 is pole. `hold` seconds after lights out it may move (an FIA start penalty). */
export function createCar({ slot = 1, hold = 0 } = {}) {
  return { dist: -slot * GRID_GAP_M, v: 0, t: 0, hold, recover: 0, wide: false, offs: 0, finished: false, finishT: null }
}

/** Advance one car by one time step. `throttle` is the one control: true accelerates, false brakes. */
export function step(car, setup, throttle) {
  if (car.finished) return car
  car.t += DT
  if (car.t <= car.hold) return car
  const lap = lapOf(car.dist)
  const limit = limitAt(setup.limits[lap], car.dist)
  let a = -BASE.brake
  if (throttle) {
    a = setup.accel * setup.factors[lap] * (1 - (car.v / setup.vmax) ** 2)
    if (car.recover > 0) a *= BASE.recoverPower
  }
  car.v = Math.max(0, car.v + a * DT)
  if (car.recover > 0) car.recover -= DT
  if (!car.wide && car.v > limit * BASE.overspeed) {
    car.wide = true
    car.offs += 1
  }
  if (car.wide) {
    /* Too fast for this point: the car runs wide. Until it has scrubbed down to a speed it can gather itself at, the driver is a passenger; then it is slow to pick up again. */
    car.v = Math.max(0, car.v - (throttle ? BASE.scrub + a : BASE.scrub - BASE.brake) * DT)
    car.recover = BASE.recoverS
    if (car.v <= limit * BASE.regain) car.wide = false
  }
  const moved = car.v * DT * (car.wide ? BASE.wideProgress : 1)
  car.dist += moved
  if (car.dist >= RACE_M) {
    car.finished = true
    car.finishT = car.t - (moved > 0 ? ((car.dist - RACE_M) / moved) * DT : 0)
  }
  return car
}

/**
 * The autopilot: full throttle until the car is `margin` seconds from the last moment it could
 * brake for what is ahead, and never more than `care` of a corner's speed. Competent, and beatable
 * by a driver who brakes on the cue.
 */
export function autopilot(car, setup, { margin = setup.margin, care = BASE.care } = {}) {
  const env = setup.envelope[lapOf(car.dist)]
  const reach = Math.max(TRACK.ds, car.v * margin)
  /* The lowest speed the envelope asks for between here and where the car will be `margin` seconds from now. */
  let target = Infinity
  for (let x = 0; ; x += TRACK.ds) {
    target = Math.min(target, env[indexAt(car.dist + Math.min(x, reach))])
    if (x >= reach) break
  }
  return car.v < target * care
}

/** A driver nobody can beat: brakes at the last moment and uses every corner's full speed. The server's ceiling for a reported position. */
export const perfect = (car, setup) => autopilot(car, setup, { margin: 0, care: 1 })

/**
 * A whole race for one car under `control(car, setup)`: its distance every SAMPLE_S seconds from
 * lights out (to the finish, or to `untilS`), its finishing time and how often it ran wide.
 */
export function simulate(setup, { slot = 1, hold = 0, control = autopilot, untilS = MAX_RACE_S } = {}) {
  const car = createCar({ slot, hold })
  const every = Math.round(SAMPLE_S / DT)
  const samples = [car.dist]
  for (let i = 1; !car.finished && car.t < untilS; i++) {
    step(car, setup, control(car, setup))
    if (i % every === 0) samples.push(car.dist)
  }
  if (car.finished) samples.push(RACE_M)
  return { samples: Float32Array.from(samples), finishT: car.finishT, offs: car.offs, dist: car.dist }
}

/** Where a timeline's car is `t` seconds after lights out (it waits on its grid slot before, and stays at the finish after). */
export function distanceAt(timeline, t) {
  const { samples, finishT } = timeline
  if (t <= 0) return samples[0]
  if (finishT !== null && t >= finishT) return RACE_M
  const f = t / SAMPLE_S
  const i = Math.floor(f)
  if (i >= samples.length - 1) return samples[samples.length - 1]
  /* The last stretch of a finished race ends at the finishing time, not on a sample. */
  if (finishT !== null && i === samples.length - 2) return samples[i] + (RACE_M - samples[i]) * clamp((t - i * SAMPLE_S) / Math.max(finishT - i * SAMPLE_S, 1e-6), 0, 1)
  return samples[i] + (samples[i + 1] - samples[i]) * (f - i)
}

/** The first time a timeline reaches `dist` (seconds after lights out), for handing a car over to the autopilot mid-race. */
export function timeAt(timeline, dist) {
  const { samples } = timeline
  if (dist <= samples[0]) return 0
  let lo = 0
  let hi = samples.length - 1
  if (dist >= samples[hi]) return timeline.finishT ?? hi * SAMPLE_S
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (samples[mid] <= dist) lo = mid
    else hi = mid
  }
  const span = samples[hi] - samples[lo]
  /* The last stretch of a finished race ends at the finishing time, not on a sample. */
  const until = hi === samples.length - 1 && timeline.finishT !== null ? timeline.finishT : hi * SAMPLE_S
  return lo * SAMPLE_S + (span > 0 ? (dist - samples[lo]) / span : 0) * (until - lo * SAMPLE_S)
}

/**
 * The braking cue for a driver: `inS` seconds until the moment to lift (0 when it is now), `lift`
 * when the car should be braking, and `target`, the speed of the corner ahead. Null when there is
 * nothing to brake for within the cue's reach. A weak pit wall shows the cue late, and for some
 * corners not at all.
 */
export function brakeCue(car, setup) {
  const lap = lapOf(car.dist)
  const env = setup.envelope[lap]
  const { ds, n } = TRACK
  const v = Math.max(car.v, 1)
  /* A slow link reports late: the cue works from where the car was `cueLateS` ago, so its moment to lift comes that much after the right one. */
  const from = car.dist - setup.cueLateS * v
  const reach = Math.ceil(((setup.cueLeadS + setup.cueLateS) * v) / ds) + 1
  for (let k = 0; k <= reach; k++) {
    const i = indexAt(from + k * ds)
    if (env[i] > v) continue
    /* The first point ahead where the car is too fast: find the corner it is braking for (the envelope's next low). */
    let j = i
    while (env[(j + 1) % n] < env[j]) j = (j + 1) % n
    if (setup.cueDrops && j % 2 === 1) return null
    /* One point of warning: the moment to lift is just before the car reaches the point it is too fast for. */
    const inS = Math.max(0, ((k - 1) * ds) / v)
    return { inS, lift: inS <= 0, target: env[j] }
  }
  return null
}

/** The lap a car is on (1-based, capped at the race's last lap) and its share of that lap, for a timing screen. */
export function lapInfo(dist) {
  const lap = lapOf(dist)
  return { lap: lap + 1, of: RACE_LAPS, share: clamp((dist - lap * LAP_M) / LAP_M, 0, 1) }
}
