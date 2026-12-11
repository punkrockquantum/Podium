/**
 * The race's physics: one car on a road with a width, really steered. The car is placed in track
 * coordinates: its distance along the centreline, its lateral position across the road (metres,
 * positive to the driver's left) and its heading relative to the road. Up accelerates, down brakes
 * (and reverses from a standstill), left and right steer.
 *
 * Steering sets the car's heading relative to the road: with no steering the car follows the
 * road's direction, holding its place across it. Grip limits how fast the car can turn. Arrive at a
 * corner faster than the line being driven allows and the car cannot follow the road: it drifts to
 * the outside, over the kerb, across the run-off strip and, if it is still quick, into the barrier.
 * A line that bends less than the road (out wide, in to the apex, out wide) can be taken faster,
 * so steering well is rewarded.
 *
 * Pure and deterministic, with a fixed time step, so the driver's browser, the autopilot, the
 * server's sanity checks and the tests all compute exactly the same race.
 *
 * A car's four attributes (car.js) enter through `carSetup`:
 *   aero grip    how fast it can take corners
 *   power        acceleration and top speed
 *   consistency  how much grip and power fade with every lap completed
 *   pit wall     how early and how accurately the braking cue shows (and how early the autopilot,
 *                which drives to that cue, has to brake to be safe)
 */
import { TRACK, LAP_M, RACING, ROAD_HALF_M, KERB_M, WALL_M, indexAt, along, bendOf } from "./track.js"

/** The fixed time step, the race distance and the grid. */
export const DT = 1 / 60
export const RACE_LAPS = 3
export const RACE_M = RACE_LAPS * LAP_M
export const GRID_GAP_M = 8
/** The grid is two cars wide: odd slots (pole first) to the left of the centreline, even slots to the right. */
export const GRID_LAT_M = 2.4
/** A timeline keeps a car's distance and lateral position every this many seconds (what the server and the projector read). */
export const SAMPLE_S = 0.25
/** Nothing is simulated past this many seconds: a car that is never driven still ends its race. */
export const MAX_RACE_S = 300

/** The standard car (every attribute 1.00). Tuned for a lap of about half a minute on autopilot. */
export const BASE = Object.freeze({
  vmax: 88, // m/s, about 315 km/h
  accel: 18, // m/s² from rest; falls with (v / vmax)² like an engine reaching its drag limit
  brake: 36, // m/s² on the brake
  coast: 8, // m/s² lost with neither pedal down
  grip: 56, // m/s² of cornering: a line of radius r can be taken at √(grip × r)
  fade: 0.033, // share of grip and power lost with each lap completed
  margin: 0.24, // seconds before the last moment at which the autopilot brakes
  care: 0.96, // the share of a corner's speed the autopilot dares to use
  share: 0.65, // how much of the racing line the autopilot uses: 0 is the middle of the road, 1 the whole line
  steerRate: 6, // per second: how quickly the steering follows the key or the thumb (full lock in a sixth of a second)
  sideways: 7.5, // m/s of sideways speed that full steering asks for
  yawMax: 0.5, // rad: the most the car points away from the road's direction, at low speed
  yawRate: 7, // per second: how quickly the heading follows the steering
  yawSpin: 3, // rad/s: the fastest the car's heading may change
  edgeEase: 0.07, // rad per metre past the edge margin: the assist's nudge back towards the road
  edgeMargin: 1.3, // metres inside the edge of the tarmac where that nudge starts
  slideScrub: 16, // m/s² lost while the tyres slide, in full when grip is exceeded by a quarter
  kerbGrip: 0.9, // share of grip left on the kerb
  kerbDrag: 3, // m/s² lost on the kerb
  runoffGrip: 0.6, // share of grip left on the run-off strip
  runoffDrag: 20, // m/s² lost on the run-off strip at speed
  runoffPower: 0.35, // share of acceleration left on the run-off strip
  crashV: 15, // m/s: reaching the barrier faster than this is a crash; slower just stops the car
  heavyV: 40, // m/s: a crash faster than this damages the front wing
  crashS: 3, // seconds the car sits after a crash before it is put back on the track
  graceS: 3, // seconds after a recovery during which other cars cannot touch this one
  damageGrip: 0.94, // share of grip left with a damaged front wing, to the end of the race
  reverseV: 5, // m/s backwards, from a standstill with the brake held
  reverseAccel: 7, // m/s² towards that
  carLength: 7.2, // metres: two cars closer than this along the road, and
  carWidth: 2.5, // closer than this across it, are touching (a little inside the car as the driver's screen draws it)
  startGraceS: 4, // seconds after a car may leave the grid during which no other car can touch it
  hitV: 12, // m/s: driving into the back of a car this much faster than it is a crash; slower is a touch
  heavyHitV: 25, // m/s: and this much faster damages the front wing
  touchLoss: 2, // m/s slower than the car ahead after touching the back of it
  rubDrag: 12, // m/s² lost while leaning on a car alongside
  aheadLeadS: 0.35, // seconds of warning the pit wall gives of a slower car ahead on this car's line
})

/** How strongly one unit of each attribute (1.00 → 2.00) moves the car. Tuned so a +6% car is about 7% faster. */
const GAIN = Object.freeze({ grip: 1.15, accel: 3, vmax: 1.2, fade: 0.55, margin: 3.2 })

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
/** A car's top speed from its power attribute, without building the whole car. */
export const topSpeed = ({ power = 1 } = {}) => BASE.vmax * (1 + GAIN.vmax * (power - 1))
const lapOf = (dist) => clamp(Math.floor(dist / LAP_M), 0, RACE_LAPS - 1)
/** The most the car may point away from the road's direction at a speed: less the faster it goes, so full steering always asks for about the same sideways speed. */
const yawLimit = (v) => Math.min(BASE.yawMax, BASE.sideways / Math.max(Math.abs(v), 1))
/** A damaged front wing takes this much off every corner's speed: the pit wall's cue and the autopilot both allow for it. */
const DAMAGED_PACE = Math.sqrt(BASE.damageGrip)
/** Where the autopilot may place the car: on the tarmac, clear of the kerb. */
const LINE_MAX_M = ROAD_HALF_M - 1.2

/** The bend of the middle of the road and of the racing line: what the braking cue is worked out from, the same for every car. */
const CENTRE_BEND = bendOf(new Float32Array(TRACK.n))
const RACING_BEND = bendOf(RACING)

/** The speed each point of a line can be taken at, lap by lap, and the fastest speed from which the car can still brake for everything ahead. */
function speedsFor(bend, lat, grip, vmax, factors) {
  const { n, ds, kappa } = TRACK
  const limits = factors.map((f) => Float32Array.from(bend, (k) => Math.min(vmax, Math.sqrt((grip * f) / Math.max(Math.abs(k), 1e-5)))))
  const envelope = limits.map((limit) => {
    const v = Float32Array.from(limit)
    /* The inside of a corner is the short way round: there is that much less road to brake on. */
    for (let pass = 0; pass < 2; pass++) for (let i = n - 1; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[(i + 1) % n] ** 2 + 2 * BASE.brake * ds * Math.max(0.3, 1 - lat[i] * kappa[i])))
    return v
  })
  return { limits, envelope }
}

/**
 * A car ready to race, from its four attributes (multipliers around 1.00) and, for a car on
 * autopilot, how it likes to drive: `share` of the racing line (0 the middle of the road, 1 all of
 * it) and `bias` metres to one side. It holds the line the autopilot follows (`lineLat`, and its
 * slope `lineSlope`), and for each lap `limits` (the speed each point of that line can be taken at)
 * and `envelope` (the fastest speed from which the car can still brake for everything ahead).
 */
export function carSetup({ aero = 1, power = 1, consistency = 1, pitwall = 1 } = {}, { share = BASE.share, bias = 0 } = {}) {
  const grip = BASE.grip * (1 + GAIN.grip * (aero - 1))
  const accel = BASE.accel * (1 + GAIN.accel * (power - 1))
  const vmax = topSpeed({ power })
  const fade = clamp(BASE.fade - GAIN.fade * (consistency - 1), 0, 0.08)
  const margin = clamp(BASE.margin - GAIN.margin * (pitwall - 1), 0.04, 0.5)
  const { n, ds } = TRACK
  const factors = Array.from({ length: RACE_LAPS }, (_, lap) => 1 - fade * lap)
  const lineLat = Float32Array.from(RACING, (r) => clamp(r * share + bias, -LINE_MAX_M, LINE_MAX_M))
  const lineSlope = Float32Array.from(lineLat, (_, i) => (lineLat[(i + 1) % n] - lineLat[(i - 1 + n) % n]) / (2 * ds))
  const { limits, envelope } = speedsFor(bendOf(lineLat), lineLat, grip, vmax, factors)
  let cue = null
  return {
    attributes: { aero, power, consistency, pitwall },
    grip, accel, vmax, fade, margin, factors, share, bias, lineLat, lineSlope, limits, envelope,
    /* The braking cue a human driver gets: how many seconds ahead it shows, how late it is, and whether some corners get none. */
    cueLeadS: clamp(0.8 + 14 * (pitwall - 1), 0.3, 2),
    cueLateS: clamp(8 * (1 - pitwall), 0, 0.5),
    cueDrops: pitwall < 0.99,
    /** What the braking cue reads, worked out the first time a driver needs it: the envelopes for the middle of the road and for the racing line. */
    cueSpeeds() {
      cue ||= { centre: speedsFor(CENTRE_BEND, new Float32Array(n), grip, vmax, factors).envelope, racing: speedsFor(RACING_BEND, RACING, grip, vmax, factors).envelope }
      return cue
    },
  }
}

/** A car on the grid: `slot` 1 is pole. `hold` seconds after lights out it may move (an FIA start penalty). */
export function createCar({ slot = 1, hold = 0 } = {}) {
  return { dist: -slot * GRID_GAP_M, lat: slot % 2 ? GRID_LAT_M : -GRID_LAT_M, yaw: 0, v: 0, steer: 0, t: 0, hold, slide: 0, surface: 0, crash: 0, grace: 0, heavy: false, damaged: false, crashes: 0, offs: 0, finished: false, finishT: null }
}

/** The surface under a lateral position: 0 the tarmac, 1 the kerb, 2 the run-off strip. */
export const surfaceAt = (lat) => (Math.abs(lat) <= ROAD_HALF_M ? 0 : Math.abs(lat) <= KERB_M ? 1 : 2)

/**
 * The car has crashed: it stops where it is, sits for `crashS` seconds, and is then put back on the
 * tarmac at that point, facing the right way, from a standstill. A heavy one damages the front
 * wing for the rest of the race. Nobody retires.
 */
export function crash(car, heavy = false) {
  if (car.crash > 0 || car.finished) return car
  car.crash = BASE.crashS
  car.crashes += 1
  car.heavy = heavy
  car.v = 0
  car.slide = 0
  if (heavy) car.damaged = true
  return car
}

/**
 * Advance one car by one time step. `input` is what the driver is doing: `throttle` and `brake`
 * (0 to 1), `steer` (−1 full right to 1 full left) and `assist` (0 to 1: how strongly the car is
 * eased back from the edge of the road; the autopilot uses none).
 */
export function step(car, setup, input) {
  if (car.finished) return car
  car.t += DT
  if (car.t <= car.hold) return car
  if (car.grace > 0) car.grace = Math.max(0, car.grace - DT)
  if (car.crash > 0) {
    car.crash -= DT
    if (car.crash <= 0) {
      /* Back on the track where it left it: on the tarmac on that side, straight, stopped; and for a moment nobody can touch it. */
      car.crash = 0
      car.lat = Math.sign(car.lat || 1) * Math.min(Math.abs(car.lat), ROAD_HALF_M - 1.6)
      car.yaw = 0
      car.steer = 0
      car.v = 0
      car.grace = BASE.graceS
    }
    return car
  }
  const lap = lapOf(car.dist)
  const k = along(TRACK.kappa, car.dist)
  const off = Math.abs(car.lat)
  const surface = surfaceAt(car.lat)
  if (surface === 2 && car.surface !== 2) car.offs += 1
  car.surface = surface
  const grip = setup.grip * setup.factors[lap] * (surface === 2 ? BASE.runoffGrip : surface === 1 ? BASE.kerbGrip : 1) * (car.damaged ? BASE.damageGrip : 1)

  /* Steering: the wheel follows the key or the thumb, and sets where the car points relative to the road. */
  const want = clamp(input.steer || 0, -1, 1)
  car.steer += clamp(want - car.steer, -BASE.steerRate * DT, BASE.steerRate * DT)
  const most = yawLimit(car.v)
  let aim = car.steer * most
  /* The assist: near the edge the car is eased back towards the road, against the wheel if need be. It cannot hold a car that is going too fast for the corner. */
  const assist = input.assist || 0
  const past = off - (ROAD_HALF_M - BASE.edgeMargin)
  if (assist > 0 && past > 0) aim -= Math.sign(car.lat) * Math.min(most, past * BASE.edgeEase * assist)
  const turn = clamp((clamp(aim, -most, most) - car.yaw) * BASE.yawRate, -BASE.yawSpin, BASE.yawSpin)

  /* Grip: following the road and turning across it both take cornering force. What the tyres cannot give, the car does not turn. */
  const speed = Math.abs(car.v)
  const forward = (car.v * Math.cos(car.yaw)) / Math.max(0.3, 1 - car.lat * k)
  let spin = k * forward + turn
  const need = speed * Math.abs(spin)
  car.slide = 0
  if (need > grip && speed > 1) {
    spin = (Math.sign(spin) * grip) / speed
    car.slide = Math.min(1, (need / grip - 1) * 4)
  }
  car.yaw = clamp(car.yaw + (spin - k * forward) * DT, -1.2, 1.2)

  /* Speed: the pedals, the surface and any sliding. */
  const throttle = clamp(input.throttle || 0, 0, 1)
  const brake = clamp(input.brake || 0, 0, 1)
  let a
  if (brake > 0 && throttle === 0 && car.v <= 0.2) a = car.v > -BASE.reverseV ? -BASE.reverseAccel * brake : 0
  else if (brake > 0) a = -BASE.brake * brake
  else if (throttle > 0) a = setup.accel * setup.factors[lap] * (1 - (car.v / setup.vmax) ** 2) * throttle * (surface === 2 ? BASE.runoffPower : 1)
  else a = -Math.sign(car.v) * BASE.coast
  if (car.v > 0) a -= (surface === 2 ? BASE.runoffDrag * Math.min(1, car.v / 12) : surface === 1 ? BASE.kerbDrag : 0) + BASE.slideScrub * car.slide
  const next = Math.max(car.v + a * DT, -BASE.reverseV)
  /* Braking and coasting stop at a standstill; only holding the brake from there backs the car up. */
  car.v = (car.v > 0 && next < 0) || (car.v < 0 && next > 0 && throttle === 0) ? 0 : next

  const moved = ((car.v * Math.cos(car.yaw)) / Math.max(0.3, 1 - car.lat * k)) * DT
  car.dist += moved
  car.lat += car.v * Math.sin(car.yaw) * DT

  /* The barrier: at speed it is a crash; slowly, the car just stops against it. */
  if (Math.abs(car.lat) >= WALL_M) {
    car.lat = Math.sign(car.lat) * WALL_M
    if (Math.abs(car.v) >= BASE.crashV) crash(car, Math.abs(car.v) >= BASE.heavyV)
    else {
      car.v = 0
      car.yaw = 0
      car.lat = Math.sign(car.lat) * (WALL_M - 0.05)
    }
  }
  if (car.dist >= RACE_M) {
    car.finished = true
    car.finishT = car.t - (moved > 0 ? ((car.dist - RACE_M) / moved) * DT : 0)
  }
  return car
}

/**
 * A page this far behind its clock was asleep (a hidden tab, a locked phone), not slow: for the
 * time before that nobody was at the wheel. Dropped frames and a slow device stay well inside it.
 */
export const ASLEEP_S = 1
/** No page is asked for more steps than this in one frame: five minutes of them, the longest race there is. */
const MOST_STEPS = Math.ceil(MAX_RACE_S / DT)

/**
 * Bring `car` up to `clock` (seconds, on the car's own clock `car.t`) in whole steps, however long
 * ago the page drew its last frame: the car keeps time with the clock, not with the screen, so at
 * 20 frames a second, or with frames dropped, it covers the same road in the same time as at 60,
 * and a crash lasts as long. `drive(asleep)` makes one step (it must call step() once). The steps
 * within ASLEEP_S of the clock are the driver's, whose hands are where they were; when the gap is
 * longer the page slept, and `asleep` is true for the part before that: the caller decides who
 * drives a car nobody was watching. Returns the number of steps made.
 */
export function keepUp(car, clock, drive) {
  let steps = 0
  while (car.t + DT <= clock && !car.finished && steps < MOST_STEPS) {
    drive(clock - car.t > ASLEEP_S)
    steps += 1
  }
  return steps
}

/**
 * Contact with one other car, decided for `car` alone and applied to it: call it after each step,
 * for every other car on the track. Each driver's page decides for its own car; a car on autopilot
 * holds its line and is never moved, so `other` ({ dist, lat, v, crashed }) is only read.
 *
 * Driving into the back of a slower car is the follower's doing: a touch costs speed (the car
 * drops in behind, a little slower), and arriving `hitV` faster is a crash. Leaning on a car
 * alongside pushes this car back off it and scrubs speed while it lasts. A car that is run into
 * from behind, or squeezed by a car that moves over on it, loses nothing: that is the other
 * car's doing. No car can be touched just after the start or just after it has been put back on
 * the track, and a car that has crashed is not there to be hit.
 *
 * Returns 0 for no contact, 1 for a touch, 2 for a crash.
 */
export function contact(car, other) {
  if (car.finished || car.crash > 0 || car.grace > 0 || car.t < car.hold + BASE.startGraceS || other.crashed) return 0
  /* Cars a lap apart are side by side on the road all the same. */
  let gap = (other.dist - car.dist) % LAP_M
  if (gap > LAP_M / 2) gap -= LAP_M
  else if (gap < -LAP_M / 2) gap += LAP_M
  const side = car.lat - other.lat
  const deep = BASE.carLength - Math.abs(gap)
  const wide = BASE.carWidth - Math.abs(side)
  if (deep <= 0 || wide <= 0) return 0
  const away = side >= 0 ? 1 : -1
  if (wide / BASE.carWidth < deep / BASE.carLength) {
    /* Alongside (the cars overlap more along the road than across it): back off it, and pay for leaning on it. */
    const leaning = -away * car.v * Math.sin(car.yaw) > 0.3
    car.lat += away * wide
    if (!leaning) return 0
    car.yaw = 0
    car.v = Math.max(0, car.v - BASE.rubDrag * DT)
    return 1
  }
  if (gap > 0) {
    const closing = car.v - other.v
    if (closing <= 0) return 0
    if (closing >= BASE.hitV) {
      crash(car, closing >= BASE.heavyHitV)
      return 2
    }
    car.v = Math.max(0, other.v - BASE.touchLoss)
    car.dist -= deep
    return 1
  }
  /* Run into from behind: not this car's doing. */
  return 0
}

const OTHER = { dist: 0, lat: 0, v: 0, crashed: false }

/**
 * Contact with every other car on the road, after one step of `car`: the worst of it (0, 1 or 2,
 * as contact() says). `others` are the cars where the driver's page last placed them ({ d, lat, v,
 * crashed, f: its finishing time or null, me: this car itself }), and `since` is how long ago that
 * was on the car's clock, in seconds: each has moved on at its own speed since. A page that draws
 * few frames makes many steps between two of them; without this its car would close on cars that
 * stood still meanwhile, and touch them from several metres further back than a page drawing sixty.
 * Cars placed longer ago than ASLEEP_S are not where anyone knows (the page slept): no contact.
 */
export function contactWith(car, others, since = 0) {
  let worst = 0
  if (since > ASLEEP_S) return worst
  for (let i = 0; i < others.length; i++) {
    const c = others[i]
    /* A car that has finished is off the road. */
    if (c.me || c.f !== null) continue
    OTHER.dist = c.d + c.v * since
    OTHER.lat = c.lat
    OTHER.v = c.v
    OTHER.crashed = c.crashed
    worst = Math.max(worst, contact(car, OTHER))
  }
  return worst
}

/**
 * Whether the pit wall should tell `car`'s driver to lift for `other`: a car ahead of it, on its
 * piece of road, that it is closing on fast enough to hit unless it brakes about now. The cue comes
 * `aheadLeadS` before the last moment at which braking still keeps the two apart. Going round is
 * the other answer: a car that is not on this car's line is no reason to lift.
 */
export function closingOn(car, other) {
  if (car.finished || car.crash > 0 || car.grace > 0 || car.t < car.hold + BASE.startGraceS || other.crashed) return false
  let gap = (other.dist - car.dist) % LAP_M
  if (gap > LAP_M / 2) gap -= LAP_M
  else if (gap < -LAP_M / 2) gap += LAP_M
  if (gap <= 0 || Math.abs(car.lat - other.lat) >= BASE.carWidth + 0.3) return false
  const closing = car.v - other.v
  return closing > 1.5 && gap - BASE.carLength < closing * BASE.aheadLeadS + (closing * closing) / (2 * BASE.brake) + 1
}

/** What an autopilot asks of the car: one object, filled again every step, so a race makes no garbage. */
const AUTO = { throttle: 0, brake: 0, steer: 0, assist: 0 }

/**
 * The autopilot: it follows its line across the road (part of the racing line, see carSetup), at
 * full throttle until the car is `margin` seconds from the last moment it could brake for what is
 * ahead, and never at more than `care` of a corner's speed. Competent, and beatable by a driver
 * who uses the whole road and brakes on the cue.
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
  const go = car.v < target * care * (car.damaged ? DAMAGED_PACE : 1)
  AUTO.throttle = go ? 1 : 0
  AUTO.brake = go ? 0 : 1
  /* Point along the line, and a little towards it when the car is off it. */
  const aim = along(setup.lineSlope, car.dist) + clamp((along(setup.lineLat, car.dist + car.v * 0.1) - car.lat) * 0.12, -0.25, 0.25)
  AUTO.steer = clamp(aim / yawLimit(car.v), -1, 1)
  return AUTO
}

/** A driver nobody can beat: brakes at the last moment and uses every corner's full speed. Give it a car set up for the whole racing line. */
export const perfect = (car, setup) => autopilot(car, setup, { margin: 0, care: 1 })

/**
 * A whole race for one car under `control(car, setup)`: its distance and its lateral position every
 * SAMPLE_S seconds from lights out (to the finish, or to `untilS`), its finishing time, how often
 * it left the road and how often it crashed.
 */
export function simulate(setup, { slot = 1, hold = 0, control = autopilot, untilS = MAX_RACE_S } = {}) {
  const car = createCar({ slot, hold })
  const every = Math.round(SAMPLE_S / DT)
  const samples = [car.dist]
  const lats = [car.lat]
  for (let i = 1; !car.finished && car.t < untilS; i++) {
    step(car, setup, control(car, setup))
    if (i % every === 0) {
      samples.push(car.dist)
      lats.push(car.lat)
    }
  }
  if (car.finished) {
    samples.push(RACE_M)
    lats.push(car.lat)
  }
  return { samples: Float32Array.from(samples), lats: Float32Array.from(lats), finishT: car.finishT, offs: car.offs, crashes: car.crashes, dist: car.dist }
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

/** Where across the road a timeline's car is `t` seconds after lights out. */
export function lateralAt(timeline, t) {
  const { lats } = timeline
  if (t <= 0) return lats[0]
  const f = Math.min(t / SAMPLE_S, lats.length - 1)
  const i = Math.min(Math.floor(f), lats.length - 2)
  return lats[i] + (lats[i + 1] - lats[i]) * (f - i)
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
 * when the car should be braking, `target`, the speed of the corner ahead, and `left`, which way
 * that corner goes. Null when there is nothing to brake for within the cue's reach. The cue knows
 * where the car is on the road: on the racing line the corner can be taken faster than from the
 * middle, so the moment to lift comes later. A weak pit wall shows the cue late, and for some
 * corners not at all.
 */
export function brakeCue(car, setup) {
  const lap = lapOf(car.dist)
  const { centre, racing } = setup.cueSpeeds()
  const { ds, n, kappa } = TRACK
  const v = Math.max(car.v, 1)
  /* How much of the racing line's extra speed this car can count on: all of it on the line, none three metres off it. */
  const on = clamp(1 - Math.abs(car.lat - along(RACING, car.dist)) / 3, 0, 1)
  const pace = car.damaged ? DAMAGED_PACE : 1
  const env = (i) => (centre[lap][i] + on * (racing[lap][i] - centre[lap][i])) * pace
  /* A slow link reports late: the cue works from where the car was `cueLateS` ago, so its moment to lift comes that much after the right one. */
  const from = car.dist - setup.cueLateS * v
  const reach = Math.ceil(((setup.cueLeadS + setup.cueLateS) * v) / ds) + 1
  for (let k = 0; k <= reach; k++) {
    const i = indexAt(from + k * ds)
    if (env(i) > v) continue
    /* The first point ahead where the car is too fast: find the corner it is braking for (the envelope's next low). */
    let j = i
    while (env((j + 1) % n) < env(j)) j = (j + 1) % n
    if (setup.cueDrops && j % 2 === 1) return null
    /* One point of warning: the moment to lift is just before the car reaches the point it is too fast for. */
    const inS = Math.max(0, ((k - 1) * ds) / v)
    return { inS, lift: inS <= 0, target: env(j), left: kappa[j] > 0 }
  }
  return null
}
