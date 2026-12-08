/**
 * The drivable race, without a browser or a server: the circuit, the physics (one pure, fixed-step
 * module), the car each team's tables build, and the race-day rules (the grid, the official view
 * of every car, the checks on a driver's reports, the classification).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import * as C from "../public/js/catalog.js"
import { allBoards, tableResult } from "../public/js/model.js"
import { TRACK, LAP_M, SPACING_M, ROAD_HALF_M, KERB_M, WALL_M, RACING, indexAt, pointAt, along, bendOf, computeRacingLine } from "../public/js/track.js"
import { RACING_LINE } from "../public/js/line.js"
import { BASE, DT, RACE_LAPS, RACE_M, GRID_GAP_M, GRID_LAT_M, carSetup, createCar, step, crash, surfaceAt, autopilot, perfect, simulate, distanceAt, lateralAt, timeAt, brakeCue, topSpeed } from "../public/js/physics.js"
import { ATTRIBUTES, attributeFor, carFor, carLine, startHold, ZONE_PCT, OFF_PCT_MAX, BREACH_PCT } from "../public/js/car.js"
import { buildGrid, timelineFor, carAt, reportProblem, raceOver, classify, runningOrder, POINTS, START_LEAD_MS, LIGHTS, DROP_S, FINISH_GRACE_S, CEILING_PACE, CEILING_M } from "../public/js/raceday.js"
import { podium, readoutFor } from "../public/js/report.js"
import { GOOD, IDS, pick, finishedAt } from "./routes.js"

const standard = carSetup()
const standardRun = simulate(standard)
const faster = (run) => ((standardRun.finishT - run.finishT) / standardRun.finishT) * 100
const BREACH_ALL = { link: "single", path: "darkfibre", garage: "wifi", vendor: "dgx", payment: "buy", support: "basic", location: "cheap", cooling: "air", power: "boost", size: "large", chips: "gpu", storage: "cache" }
/** The best car the game allows: the highest-FIT answer at every table, with the largest upgrade on each. */
function bestTeam() {
  const choices = {}
  const upgrades = {}
  for (const s of C.STATIONS) {
    Object.assign(choices, allBoards(s.id).filter((b) => b.inZone).sort((a, b) => b.fit - a.fit)[0].choices)
    upgrades[s.id] = { id: [...C.UPGRADES[s.id]].sort((a, b) => b.gain - a.gain)[0].id }
  }
  return { id: "best", name: "Best", choices, upgrades }
}

test("the circuit: COTA's centreline as a closed loop of equally spaced points with a bend at each", () => {
  assert.equal(TRACK.n, Math.round(LAP_M / SPACING_M))
  assert.ok(Math.abs(TRACK.ds - SPACING_M) < 0.01)
  assert.equal(TRACK.xs.length, TRACK.n)
  assert.ok([...TRACK.curv].every((k) => Number.isFinite(k) && k >= 0), "a bend at every point")
  const straight = [...TRACK.curv].filter((k) => k < 1 / 400).length
  assert.ok(straight > TRACK.n * 0.25 && straight < TRACK.n * 0.75, `straights and corners both (${straight} of ${TRACK.n} points are straight)`)
  assert.ok(1 / Math.max(...TRACK.curv) > 8, "no corner is tighter than a hairpin")
  assert.deepEqual([Math.round(pointAt(0).x), Math.round(pointAt(0).y)], [860, 290], "the lap starts at the drawing's start and finish line")
  const again = pointAt(LAP_M * 2)
  assert.ok(Math.abs(again.x - 860) < 0.5 && Math.abs(again.y - 290) < 0.5, "and comes back to it every lap")
  assert.ok(Math.abs(pointAt(-GRID_GAP_M).y - 290) > 1, "a grid slot sits behind the line")
  assert.equal(indexAt(0), 0)
  assert.equal(indexAt(-1), TRACK.n - 1)
  assert.equal(indexAt(LAP_M + 1), 0)
  assert.equal(TRACK.turns.length, 18)
  /* The point spacing on the drawing matches the game's scale. */
  const step0 = Math.hypot(TRACK.xs[1] - TRACK.xs[0], TRACK.ys[1] - TRACK.ys[0]) * TRACK.scale
  assert.ok(Math.abs(step0 - TRACK.ds) < 0.05, `${step0} m between points`)
})

/** What a driver's hands are doing: throttle and brake (0 to 1), steering (−1 right to 1 left) and how much the road's edge eases the car back. */
const hands = (throttle = 0, brake = 0, steer = 0, assist = 0) => ({ throttle, brake, steer, assist })
const GO = hands(1)
const IDLE = hands()
/** One thumb on GO: no steering, off the throttle the moment the pit wall says LIFT (which brakes the car), `late` seconds after it for a driver who is slow to react. */
const oneThumb = (late = 0) => {
  let since = 0
  return (car, setup) => {
    const cue = brakeCue(car, setup)
    since = cue?.lift ? since + DT : 0
    const lift = Boolean(cue?.lift) && since >= late
    return hands(lift ? 0 : 1, lift ? 1 : 0, 0, 1)
  }
}
/** A driver on the arrow keys: taps left and right towards the green line (the keys are all or nothing), and lifts on the cue. `slack` is how far off the line the car gets before a tap. */
const onKeys = (slack = 0.8, late = 0) => {
  const pedals = oneThumb(late)
  return (car, setup) => {
    const feet = pedals(car, setup)
    const off = along(RACING, car.dist + car.v * 0.25) - car.lat
    return hands(feet.throttle, feet.brake, Math.abs(off) > slack ? Math.sign(off) : 0, 0.6)
  }
}
/** Step a car for `seconds` with the same hands. */
const run = (car, setup, input, seconds) => {
  for (let i = 0; i < Math.round(seconds / DT); i++) step(car, setup, typeof input === "function" ? input(car, setup) : input)
  return car
}
/** A car placed on the lap: at `dist`, `lat` across the road, doing `v`. */
const carAtSpot = (dist, lat = 0, v = 0) => Object.assign(createCar(), { dist, lat, v })
/** The long straight after turn 11: nothing to steer round for 300 m. */
const BACK_STRAIGHT = 0.53 * LAP_M

test("the road has a width: tarmac, a kerb, a run-off strip and the barrier; the racing line is kept as data and bends less than the middle of the road", () => {
  assert.ok(ROAD_HALF_M < KERB_M && KERB_M < WALL_M, "from the centreline out: the edge of the tarmac, the kerb, the barrier")
  assert.deepEqual([0, ROAD_HALF_M, -ROAD_HALF_M - 0.1, KERB_M, KERB_M + 0.1, -WALL_M].map(surfaceAt), [0, 0, 1, 1, 2, 2])
  assert.ok([...TRACK.kappa].some((k) => k > 0.02) && [...TRACK.kappa].some((k) => k < -0.02), "the lap bends both ways")
  assert.ok([...TRACK.kappa].every((k, i) => Math.abs(k) <= TRACK.curv[i] + 1e-9), "the bend with its direction is never more than the bend without")
  assert.ok(Math.abs(Math.max(...[...TRACK.kappa].map(Math.abs)) - Math.max(...TRACK.curv)) < 1e-9, "and the tightest corner is as tight either way")
  for (const turn of TRACK.turns.filter((t) => [1, 12].includes(t.n))) assert.equal(TRACK.kappa[turn.i] > 0, turn.hand === "L", `${turn.label} is a ${turn.hand === "L" ? "left" : "right"}-hander`)
  /* Positive lateral position is the driver's left: on the start straight the car heads up the drawing, so left is towards smaller x. */
  assert.ok(pointAt(0, 3).x < pointAt(0, 0).x && Math.abs(pointAt(0, 3).y - pointAt(0, 0).y) < 0.5)
  assert.ok(Math.abs(Math.hypot(pointAt(0, 3).x - pointAt(0, -3).x, pointAt(0, 3).y - pointAt(0, -3).y) * TRACK.scale - 6) < 0.05, "a metre across the road is a metre")
  const into = {}
  assert.equal(pointAt(100, 1, into), into, "a caller can give the object to fill")

  assert.equal(RACING_LINE.length, TRACK.n)
  assert.deepEqual(computeRacingLine(), RACING_LINE, "line.js holds what computeRacingLine() works out (see the top of that file to make it again)")
  assert.ok([...RACING].every((lat) => Math.abs(lat) <= ROAD_HALF_M - 1.3), "the line stays on the tarmac, clear of the kerb")
  assert.ok(Math.max(...RACING) > 3.5 && Math.min(...RACING) < -3.5, "and uses the road's width, both sides")
  const bending = (lat) => [...bendOf(lat)].reduce((sum, k) => sum + k * k, 0)
  assert.ok(bending(RACING) < bending(new Float32Array(TRACK.n)) * 0.8, "it bends less than the middle of the road")
})

test("the physics is one fixed-step, deterministic simulation: a lap completes, and a race is three laps in about 90 to 120 seconds", () => {
  assert.equal(DT, 1 / 60)
  assert.equal(RACE_LAPS, 3)
  assert.equal(RACE_M, 3 * LAP_M)
  assert.deepEqual(simulate(carSetup()), standardRun, "the same car gives the same race, sample for sample")
  assert.ok(standardRun.finishT > 90 && standardRun.finishT < 120, `the standard car's race lasts ${standardRun.finishT.toFixed(1)} s`)
  assert.deepEqual([standardRun.offs, standardRun.crashes], [0, 0], "the autopilot never leaves the road")
  assert.deepEqual([standardRun.samples[0], standardRun.lats[0]], [-GRID_GAP_M, Math.fround(GRID_LAT_M)], "pole starts one slot behind the line, on the left of the grid")
  assert.equal(createCar({ slot: 2 }).lat, -GRID_LAT_M, "the grid is two wide")
  assert.equal(standardRun.samples.at(-1), RACE_M)
  assert.equal(standardRun.lats.length, standardRun.samples.length, "where across the road, for every sample of how far")
  assert.ok(standardRun.samples.every((d, i) => i === 0 || d >= standardRun.samples[i - 1]), "the autopilot only goes forward")
  assert.ok([...standardRun.lats].every((lat) => Math.abs(lat) < ROAD_HALF_M - 0.9), "and stays on the tarmac")
  assert.ok(Math.max(...standardRun.lats) > 2 && Math.min(...standardRun.lats) < -2, "moving across it for the corners")
  const lapTimes = [1, 2, 3].map((lap) => timeAt(standardRun, lap * LAP_M))
  assert.ok(lapTimes[0] > 30 && lapTimes[0] < 42, `the first lap takes ${lapTimes[0].toFixed(1)} s`)
  assert.ok(Math.abs(lapTimes[2] - standardRun.finishT) < 0.01, "three laps are the race")
  assert.ok(lapTimes[2] - lapTimes[1] > lapTimes[1] - lapTimes[0] - 2.5, "laps are of similar length")

  /* A timeline answers "where at t", "where across the road at t" and "when at d", and they agree. */
  assert.equal(distanceAt(standardRun, -3), -GRID_GAP_M, "before lights out the car waits on its slot")
  assert.equal(distanceAt(standardRun, standardRun.finishT + 5), RACE_M)
  for (const t of [1, 7.3, 40, 77.77, standardRun.finishT - 0.1]) assert.ok(Math.abs(timeAt(standardRun, distanceAt(standardRun, t)) - t) < 0.02, `time and distance agree at ${t} s`)
  assert.equal(lateralAt(standardRun, -1), standardRun.lats[0])
  assert.equal(lateralAt(standardRun, 10), standardRun.lats[40], "a sample every quarter of a second")
  assert.ok(Math.abs(lateralAt(standardRun, 10.125) - (standardRun.lats[40] + standardRun.lats[41]) / 2) < 1e-6)
  assert.equal(lateralAt(standardRun, 999), standardRun.lats.at(-1))

  /* Stepping a car by hand is the same simulation. */
  const car = createCar({ slot: 1 })
  for (let i = 0; i < 600; i++) step(car, standard, autopilot(car, standard))
  assert.ok(Math.abs(car.dist - distanceAt(standardRun, 10)) < 0.01, "ten seconds of steps match the timeline")
  assert.ok(Math.abs(car.lat - lateralAt(standardRun, 10)) < 0.01)
  assert.ok(Math.abs(car.t - 10) < 1e-9)
  const idle = createCar({ slot: 3, hold: 1.5 })
  run(idle, standard, GO, 1)
  assert.equal(idle.dist, -3 * GRID_GAP_M, "a car held by a start penalty does not move, whatever the driver does")
  run(idle, standard, GO, 1)
  assert.ok(idle.dist > -3 * GRID_GAP_M && idle.v > 3, "and goes once the hold is over")
  const parked = run(createCar(), standard, IDLE, 5)
  assert.deepEqual([parked.dist, parked.v, parked.lat], [-GRID_GAP_M, 0, GRID_LAT_M], "a car nobody touches stays where it is")

  /* The same hands give the same race, to the last digit: every screen works out the same thing. */
  const once = simulate(carSetup(), { control: onKeys() })
  const twice = simulate(carSetup(), { control: onKeys() })
  assert.deepEqual(once, twice)
  const a = run(createCar(), standard, onKeys(1.5, 0.1), 30)
  const b = run(createCar(), standard, onKeys(1.5, 0.1), 30)
  assert.deepEqual(a, b)
})

test("every attribute alone makes the autopilot faster, a breach makes it slower, and the best car is 6 to 8% faster than the standard one", () => {
  const gains = {}
  for (const a of ATTRIBUTES) {
    const up = simulate(carSetup({ [a.id]: 1.06 }))
    const down = simulate(carSetup({ [a.id]: 1 + BREACH_PCT / 100 }))
    gains[a.id] = faster(up)
    assert.ok(faster(up) > 1 && faster(up) < 3.5, `${a.name} +6% alone is ${faster(up).toFixed(2)}% faster`)
    assert.ok(faster(down) < -0.4, `${a.name} −3% alone is ${(-faster(down)).toFixed(2)}% slower`)
    assert.ok(faster(simulate(carSetup({ [a.id]: 1.03 }))) > 0.3 && faster(simulate(carSetup({ [a.id]: 1.03 }))) < faster(up), `${a.name} scales: +3% is between the standard car and +6%`)
    assert.equal(up.offs + down.offs + up.crashes + down.crashes, 0)
  }
  const car = carFor(bestTeam())
  for (const a of car.attributes) assert.ok(a.pct >= 5.5 && a.pct <= 7, `${a.name} of the best car: ${a.pct}%`)
  const best = simulate(carSetup(car.values))
  const reference = simulate(carSetup(carFor({ choices: GOOD }).values))
  console.log(`[race] standard ${standardRun.finishT.toFixed(2)} s · reference build ${reference.finishT.toFixed(2)} s (${faster(reference).toFixed(2)}% faster) · best possible ${best.finishT.toFixed(2)} s (${faster(best).toFixed(2)}% faster) · one attribute at +6%: ${ATTRIBUTES.map((a) => `${a.id} ${gains[a.id].toFixed(2)}%`).join(", ")}`)
  assert.ok(faster(best) >= 6 && faster(best) <= 8, `the best possible car is ${faster(best).toFixed(2)}% faster than the standard car`)
  assert.ok(faster(reference) > 4 && faster(reference) < faster(best), "four in-zone tables without upgrades sit between the two")
  const worstCar = carFor({ choices: BREACH_ALL })
  const worst = simulate(carSetup(worstCar.values), { hold: worstCar.hold })
  assert.ok(faster(worst) < -4 && faster(worst) > -9, `four breaches are ${(-faster(worst)).toFixed(2)}% slower: a real disadvantage, still a race`)
  assert.ok(Math.abs(simulate(standard, { hold: 2 }).finishT - standardRun.finishT - 2) < 0.05, "a start hold costs exactly its seconds")
  /* Consistency is the fade: the standard car's third lap is slower than its second, a consistent car's hardly at all. */
  const lapTime = (race, lap) => timeAt(race, lap * LAP_M) - timeAt(race, (lap - 1) * LAP_M)
  const steady = simulate(carSetup({ consistency: 1.06 }))
  assert.ok(lapTime(standardRun, 3) - lapTime(standardRun, 2) > 0.25, "the standard car fades each lap")
  assert.ok(Math.abs(lapTime(steady, 3) - lapTime(steady, 2)) < 0.08, "a consistent car keeps its pace")
  assert.equal(topSpeed({ power: 1 }), BASE.vmax)
  assert.ok(topSpeed({ power: 1.06 }) > BASE.vmax)
})

test("the car is really steered: left and right move it across the road, with no steering it follows the road, and the racing line is faster than the middle", () => {
  /* On the straight at speed: half a second of left moves the car left; let go and it runs on parallel to the road. */
  const car = carAtSpot(BACK_STRAIGHT, 0, 50)
  run(car, standard, hands(1, 0, 1), 0.5)
  assert.ok(car.lat > 1.5 && car.lat < ROAD_HALF_M, `half a second of left: ${car.lat.toFixed(2)} m to the left`)
  assert.ok(car.yaw > 0.05, "the car points left of the road")
  run(car, standard, GO, 0.6)
  const held = car.lat
  assert.ok(Math.abs(car.yaw) < 0.01, "let go of the wheel and the car lines up with the road")
  run(car, standard, GO, 0.5)
  assert.ok(Math.abs(car.lat - held) < 0.05, "and holds its place across it")
  run(car, standard, hands(1, 0, -1), 1.2)
  assert.ok(car.lat < held - 4, "right goes right, as far as the driver holds it")
  /* The wheel follows the key in a moment, not at once: taps are smooth. */
  const tap = carAtSpot(BACK_STRAIGHT, 0, 50)
  step(tap, standard, hands(1, 0, 1))
  assert.ok(tap.steer > 0 && tap.steer < 0.2)
  run(tap, standard, hands(1, 0, 1), 0.3)
  assert.equal(tap.steer, 1)
  /* Full steering asks for about the same sideways speed however fast the car goes: quick enough to pass, slow enough to place. */
  for (const v of [25, 50, 80]) {
    const mover = carAtSpot(BACK_STRAIGHT, -3, v)
    run(mover, standard, hands(0, 0, 1), 0.35)
    const before = mover.lat
    run(mover, standard, hands(0, 0, 1), 0.2)
    assert.ok((mover.lat - before) / 0.2 > 5 && (mover.lat - before) / 0.2 < 9, `${v} m/s: ${((mover.lat - before) / 0.2).toFixed(1)} m/s sideways`)
  }

  /* Round a corner with no steering the car follows the road, on the tarmac, where it was across it. */
  const follower = simulate(standard, { control: oneThumb() })
  assert.deepEqual([follower.offs, follower.crashes], [0, 0], "one thumb, lifting on the cue: three laps without leaving the road")
  assert.ok([...follower.lats].every((lat) => Math.abs(lat) < ROAD_HALF_M - 1), "on the tarmac all the way, wherever the corners nudge it across the road")

  /* The same car and the same care on three lines: the middle of the road, the autopilot's line, the whole racing line. */
  const middle = simulate(carSetup({}, { share: 0 }))
  const whole = simulate(carSetup({}, { share: 1 }))
  assert.ok(whole.finishT < standardRun.finishT && standardRun.finishT < middle.finishT, "the more of the racing line, the faster")
  assert.ok(faster(middle) < -5, `the middle of the road is ${(-faster(middle)).toFixed(1)}% slower than the autopilot's line`)
  assert.ok((middle.finishT - whole.finishT) / middle.finishT > 0.06, `and the racing line ${(((middle.finishT - whole.finishT) / middle.finishT) * 100).toFixed(1)}% faster than the middle`)
  assert.equal(middle.offs + whole.offs + middle.crashes + whole.crashes, 0)
  /* Through the slowest corner, the racing line can be taken faster than the middle. */
  const slowest = [...standard.cueSpeeds().centre[0]].indexOf(Math.min(...standard.cueSpeeds().centre[0]))
  assert.ok(Math.min(...[-2, -1, 0, 1, 2].map((k) => standard.cueSpeeds().racing[0][slowest + k])) > standard.cueSpeeds().centre[0][slowest] * 1.02)

  /* A driver on the keys who taps towards the green line beats the car's own autopilot by a few per cent; one thumb with no steering does not. */
  const driven = simulate(standard, { control: onKeys() })
  const sloppy = simulate(standard, { control: onKeys(2) })
  console.log(`[race] driven on the keys ${driven.finishT.toFixed(2)} s (${faster(driven).toFixed(2)}% faster than its autopilot) · sloppy on the keys ${faster(sloppy).toFixed(2)}% · one thumb, no steering ${faster(follower).toFixed(2)}% · racing line against the middle of the road ${(((middle.finishT - whole.finishT) / middle.finishT) * 100).toFixed(2)}%`)
  assert.ok(faster(driven) > 2 && faster(driven) < 8, `driven well: ${faster(driven).toFixed(2)}% faster than the autopilot`)
  assert.ok(faster(sloppy) > 0 && faster(sloppy) < faster(driven), "less tidily, less of a gain")
  assert.ok(faster(follower) < 0, "no steering loses to the autopilot")
  assert.ok(follower.finishT > driven.finishT + 4, `and is clearly slower than a car driven well (${(follower.finishT - driven.finishT).toFixed(1)} s over the race)`)
  assert.equal(driven.crashes + sloppy.crashes, 0)
  /* The fastest anyone could go stays under the officials' ceiling for a report. */
  const ideal = simulate(carSetup({}, { share: 1 }), { control: perfect })
  assert.ok(faster(ideal) > faster(driven) - 0.5 && faster(ideal) < (CEILING_PACE - 1) * 100 - 2, `a perfect drive is ${faster(ideal).toFixed(2)}% faster: under the ${(CEILING_PACE - 1) * 100}% ceiling`)
})

test("leaving the road: the kerb and the run-off strip slow the car, the assist eases it back from the edge, and a car that is too fast for a corner slides to the outside", () => {
  /* The same throttle for a second on the tarmac, on the kerb and on the run-off strip. */
  const after = (lat) => run(carAtSpot(BACK_STRAIGHT, lat, 40), standard, GO, 1)
  const tarmac = after(0)
  const kerb = after((ROAD_HALF_M + KERB_M) / 2)
  const runoff = after((KERB_M + WALL_M) / 2)
  assert.ok(tarmac.v > 45, "the car accelerates on the tarmac")
  assert.ok(kerb.v < tarmac.v - 2 && kerb.v > 40, `the kerb costs a little (${kerb.v.toFixed(1)} against ${tarmac.v.toFixed(1)} m/s)`)
  assert.ok(runoff.v < 28, `the run-off strip slows the car hard (${runoff.v.toFixed(1)} m/s)`)
  assert.deepEqual([tarmac.surface, kerb.surface, runoff.surface, runoff.offs, kerb.offs], [0, 1, 2, 1, 0], "leaving the road is counted on the run-off strip, not on the kerb")
  assert.ok(run(carAtSpot(BACK_STRAIGHT, (KERB_M + WALL_M) / 2, 0), standard, GO, 2).v > 3, "a car stopped on the run-off strip can still pull away")

  /* The assist: near the edge with no steering the car comes back towards the road; without it, it stays where it is. */
  const eased = run(carAtSpot(BACK_STRAIGHT, ROAD_HALF_M - 0.2, 40), standard, hands(1, 0, 0, 1), 1.5)
  const alone = run(carAtSpot(BACK_STRAIGHT, ROAD_HALF_M - 0.2, 40), standard, hands(1, 0, 0, 0), 1.5)
  assert.ok(eased.lat < ROAD_HALF_M - 0.9 && Math.abs(alone.lat - (ROAD_HALF_M - 0.2)) < 0.05, `eased back ${(ROAD_HALF_M - 0.2 - eased.lat).toFixed(2)} m`)
  /* It resists a wheel held towards the edge more firmly for a thumb than for a key, and it never takes the wheel away in the middle of the road. */
  const thumb = run(carAtSpot(BACK_STRAIGHT, 0, 60), standard, hands(1, 0, 1, 1), 1.2)
  const key = run(carAtSpot(BACK_STRAIGHT, 0, 60), standard, hands(1, 0, 1, 0.6), 1.2)
  const none = run(carAtSpot(BACK_STRAIGHT, 0, 60), standard, hands(1, 0, 1, 0), 1.2)
  assert.ok(thumb.lat < key.lat && key.lat < none.lat, "the same wheel held left for the same time: least far with a thumb's assist, furthest with none")
  assert.ok(none.lat > KERB_M, "with no assist the wheel alone takes the car off the tarmac")
  const centre = run(carAtSpot(BACK_STRAIGHT, 0, 60), standard, hands(1, 0, 0.5, 1), 0.3)
  const free = run(carAtSpot(BACK_STRAIGHT, 0, 60), standard, hands(1, 0, 0.5, 0), 0.3)
  assert.equal(centre.lat, free.lat)

  /* Too fast into the slowest corner: grip runs out, the car cannot follow the road, and it goes off on the outside. */
  const limits = standard.cueSpeeds().centre[0]
  const slowest = [...limits].indexOf(Math.min(...limits))
  const car = carAtSpot((slowest - 1) * TRACK.ds, 0, limits[slowest] * 1.5)
  const outside = -Math.sign(TRACK.kappa[slowest])
  step(car, standard, hands(1, 0, 0, 1))
  assert.ok(car.slide > 0.5, "the tyres slide")
  /* Arriving flat out from the straight, with the throttle still down: off the road on the outside of the corner. */
  const flat = carAtSpot((slowest - 30) * TRACK.ds, 0, 80)
  let steps = 0
  while (surfaceAt(flat.lat) === 0 && steps++ < 300) step(flat, standard, hands(1, 0, 0, 1))
  assert.ok(steps < 300 && Math.sign(flat.lat) === outside, `flat out into the corner: off the road on the outside after ${(steps * DT).toFixed(2)} s`)
  /* A driver who lifts at once is carried wide too, scrubbing speed, but the road is wide enough to catch it. */
  const lifted = carAtSpot((slowest - 1) * TRACK.ds, 0, limits[slowest] * 1.5)
  run(lifted, standard, hands(0, 0, 0, 1), 0.7)
  assert.ok(lifted.lat * outside > 0.8 && surfaceAt(lifted.lat) === 0, `lifting: ${(lifted.lat * outside).toFixed(1)} m wide, still on the tarmac`)
  assert.ok(lifted.v < limits[slowest] * 1.5 - 8, "having scrubbed its speed")
  /* At the corner's own speed, on the same line, nothing slides. */
  const tidy = carAtSpot((slowest - 1) * TRACK.ds, 0, limits[slowest] * 0.97)
  let slid = 0
  for (let i = 0; i < 60; i++) {
    step(tidy, standard, hands(0, 0, 0, 1))
    slid = Math.max(slid, tidy.slide)
  }
  assert.ok(slid < 0.2 && surfaceAt(tidy.lat) === 0)
})

test("crashes: the barrier at speed is a crash, slowly it just stops the car; a crash costs a few seconds, the car is put back on the track, and nobody retires", () => {
  /* Flat out on the straight with the wheel held left and no assist: over the kerb, across the run-off strip, into the barrier. */
  const fast = carAtSpot(BACK_STRAIGHT, 0, 70)
  let t = 0
  while (fast.crash <= 0 && t++ < 600) step(fast, standard, hands(1, 0, 1, 0))
  assert.ok(fast.crash > 0, "a fast hit is a crash")
  assert.deepEqual([fast.crashes, fast.v, fast.heavy, fast.damaged], [1, 0, true, true], "the car stops, and a hit that hard damages the front wing")
  assert.ok(Math.abs(fast.lat) > KERB_M, "it stops where it hit")
  const where = fast.dist
  /* For three seconds nothing the driver does moves it. */
  run(fast, standard, hands(1, 0, -1, 1), BASE.crashS - 0.1)
  assert.ok(fast.crash > 0 && fast.dist === where && fast.v === 0, "the car sits for about three seconds")
  run(fast, standard, IDLE, 0.2)
  assert.deepEqual([fast.crash, fast.v, fast.yaw, fast.steer], [0, 0, 0, 0], "then it is back: stopped, facing the right way")
  assert.ok(Math.abs(fast.lat) <= ROAD_HALF_M - 1.5 && fast.lat > 0 && fast.dist === where, "on the tarmac at that point, on the side it went off")
  assert.ok(fast.grace > BASE.graceS - 0.3, "and for a moment no other car can touch it")
  run(fast, standard, GO, 2)
  assert.ok(fast.v > 20 && fast.dist > where + 20, "it pulls away from a standstill")
  assert.ok(fast.grace < 1.2)

  /* What a crash costs: against the same car that did not crash, to a point 500 m up the road. */
  const reach = (crashed) => {
    const car = carAtSpot(BACK_STRAIGHT - 300, 0, 60)
    if (crashed) crash(car)
    let seconds = 0
    while (car.dist < BACK_STRAIGHT + 200 && seconds < 60) {
      step(car, standard, autopilot(car, standard))
      seconds += DT
    }
    return seconds
  }
  const cost = reach(true) - reach(false)
  console.log(`[race] a crash costs ${cost.toFixed(2)} s: ${BASE.crashS} s stopped, then away from a standstill`)
  assert.ok(cost > BASE.crashS + 0.5 && cost < BASE.crashS + 4, `a crash costs ${cost.toFixed(1)} s`)
  assert.equal(crash(Object.assign(createCar(), { crash: 1, crashes: 1 })).crashes, 1, "a car that is already being recovered cannot crash again")

  /* A lighter crash leaves the car whole; a heavy one costs a little grip to the end of the race. */
  const light = carAtSpot(BACK_STRAIGHT, WALL_M - 0.3, 25)
  run(light, standard, hands(0, 0, 1, 0), 0.5)
  assert.deepEqual([light.crashes, light.heavy, light.damaged], [1, false, false], "a crash below the heavy speed does no lasting damage")
  const whole = carAtSpot(TRACK.turns[0].at - 40, 0, 30)
  const hurt = Object.assign(carAtSpot(TRACK.turns[0].at - 40, 0, 30), { damaged: true })
  const lap = (car) => {
    let seconds = 0
    const from = car.dist
    while (car.dist < from + LAP_M && seconds < 80) {
      step(car, standard, autopilot(car, standard))
      seconds += DT
    }
    return seconds
  }
  const lost = lap(hurt) - lap(whole)
  assert.ok(lost > 0.2 && lost < 2, `a damaged front wing costs ${lost.toFixed(2)} s a lap`)
  /* The pit wall allows for it: the same corner is called a little slower. */
  const cueFor = (damaged) => brakeCue(Object.assign(carAtSpot(1000, 0, 80), { damaged }), standard)
  assert.ok(cueFor(true).target < cueFor(false).target)

  /* A slow touch: the car stops against the barrier, undamaged, and can drive or back away. */
  const slow = carAtSpot(BACK_STRAIGHT, WALL_M - 0.25, 8)
  let touching = 0
  while (slow.v > 0 && touching++ < 200) step(slow, standard, hands(1, 0, 1, 0))
  assert.deepEqual([slow.crashes, slow.crash, slow.v, slow.yaw], [0, 0, 0, 0], "a slow touch is not a crash: the car just stops")
  assert.ok(slow.lat > WALL_M - 0.1 && slow.lat < WALL_M, "against the barrier")
  const away = structuredClone(slow)
  run(away, standard, hands(1, 0, -1, 0), 1.5)
  assert.ok(away.lat < WALL_M - 1.5 && away.dist > slow.dist, "steer away and accelerate")
  /* Reverse: from a standstill, holding the brake backs the car up slowly; letting go stops it; the throttle goes forward again. */
  const back = structuredClone(slow)
  run(back, standard, hands(0, 1, 0, 0), 2)
  assert.ok(back.v < -3 && back.v >= -BASE.reverseV - 1e-9 && back.dist < slow.dist - 4, `backing out at ${(-back.v).toFixed(1)} m/s`)
  run(back, standard, IDLE, 1.5)
  assert.equal(back.v, 0, "letting go stops it")
  const stopped = back.dist
  run(back, standard, GO, 1)
  assert.ok(back.v > 2 && back.dist > stopped + 1, "and the throttle goes forward again, slowly on the run-off strip")
  const moving = run(carAtSpot(BACK_STRAIGHT, 0, 30), standard, hands(0, 1), 3)
  assert.ok(moving.v <= 0 && moving.v > -BASE.reverseV - 1e-9, "braking from speed stops the car before it backs up")
  const braked = run(carAtSpot(BACK_STRAIGHT, 0, 60), standard, hands(0, 1), 0.5)
  const coasted = run(carAtSpot(BACK_STRAIGHT, 0, 60), standard, IDLE, 0.5)
  assert.ok(braked.v < coasted.v - 8 && coasted.v < 60, "the brake slows the car far more than lifting off")

  /* Nobody retires: a driver who never lifts and never steers crashes at corner after corner, and still finishes. */
  const reckless = simulate(standard, { control: () => hands(1, 0, 0, 1) })
  assert.ok(reckless.crashes > 10, `never lifting: ${reckless.crashes} crashes`)
  assert.ok(reckless.finishT !== null && reckless.finishT > standardRun.finishT + 30, `and a finish all the same, ${(reckless.finishT - standardRun.finishT).toFixed(0)} s after the autopilot`)
  /* A clumsy drive (a third of a second late on every cue, no steering) loses to the car's own autopilot. */
  const clumsy = simulate(standard, { control: oneThumb(0.3) })
  assert.ok(clumsy.crashes >= 1 && clumsy.finishT > standardRun.finishT + 5, `late on the brakes: ${clumsy.crashes} crashes, ${(clumsy.finishT - standardRun.finishT).toFixed(1)} s behind the autopilot`)
})

test("the braking cue: lift on it and the lap is clean; it knows the racing line; a strong pit wall shows it early, a weak one late or not at all", () => {
  const onCue = simulate(standard, { control: oneThumb() })
  assert.equal(onCue.offs + onCue.crashes, 0, "a driver who lifts exactly on the cue never leaves the road")
  assert.ok(Math.abs(faster(onCue)) < 4, "and is about as quick as the autopilot, without steering at all")
  const strong = carSetup({ pitwall: 1.06 })
  const weak = carSetup({ pitwall: 0.97 })
  assert.ok(strong.cueLeadS > standard.cueLeadS && standard.cueLeadS > weak.cueLeadS, "the better the pit wall, the earlier the cue shows")
  assert.deepEqual([standard.cueLateS, strong.cueLateS, standard.cueDrops, strong.cueDrops], [0, 0, false, false])
  assert.ok(weak.cueLateS > 0.1 && weak.cueDrops, "a weak pit wall is late, and misses corners")
  const blind = simulate(weak, { control: oneThumb() })
  assert.ok(blind.offs + blind.crashes > 5 && blind.finishT > onCue.finishT + 5, `trusting a weak pit wall: off the road ${blind.offs} times, ${blind.crashes} crashes, ${(blind.finishT - onCue.finishT).toFixed(1)} s slower`)
  assert.ok(strong.margin < standard.margin && standard.margin < weak.margin, "the autopilot, which drives to the cue, brakes earlier the weaker the pit wall")

  /* Down the back straight at full speed: nothing, then a countdown, then LIFT, with the corner's speed and its direction. */
  const car = carAtSpot(BACK_STRAIGHT, 0, standard.vmax * 0.98)
  assert.equal(brakeCue(car, standard), null, "nothing to brake for yet")
  const seen = []
  for (let i = 0; i < 400 && seen.at(-1)?.lift !== true; i++) {
    step(car, standard, GO)
    const cue = brakeCue(car, standard)
    if (cue) seen.push(cue)
  }
  assert.ok(seen.length > 5 && seen[0].inS > 0.3 && seen[0].inS <= standard.cueLeadS + 0.05, `the cue first shows ${seen[0].inS.toFixed(2)} s ahead`)
  assert.ok(seen.every((c, i) => i === 0 || c.inS <= seen[i - 1].inS + 0.05), "and counts down")
  assert.equal(seen.at(-1).lift, true)
  assert.ok(seen.at(-1).target < car.v * 0.8, "to a corner much slower than the straight")
  assert.equal(seen.at(-1).left, true, "turn 12 is a left-hander")
  const sooner = carAtSpot(BACK_STRAIGHT, 0, standard.vmax * 0.98)
  let first = null
  let at = 0
  for (let i = 0; i < 400 && !first; i++) {
    step(sooner, strong, GO)
    first = brakeCue(sooner, strong)
    at = sooner.dist
  }
  assert.ok(first.inS > seen[0].inS, "a strong pit wall gives more warning of the same corner")
  assert.ok(at > BACK_STRAIGHT && at < car.dist, "by showing it further up the straight")
  /* On the racing line the corner can be taken faster than from the middle of the road, and the cue says so. */
  const middle = brakeCue(carAtSpot(180, 0, 60), standard)
  const onLine = brakeCue(carAtSpot(180, along(RACING, 180), 60), standard)
  assert.deepEqual([middle.lift, middle.left, onLine], [true, false, null], "into turn 2 at 216 km/h: LIFT from the middle of the road, nothing to brake for on the line")
  const before = brakeCue(carAtSpot(600, 0, 50), standard)
  const wide = brakeCue(carAtSpot(600, along(RACING, 600), 50), standard)
  assert.ok(wide.target > before.target + 3, `the same corner: ${(wide.target * 3.6).toFixed(0)} km/h on the line, ${(before.target * 3.6).toFixed(0)} from the middle`)
})

test("the car: each table sets one attribute from its result, an upgrade adds its percentage, and a breach also holds the car at the start", () => {
  assert.deepEqual(ATTRIBUTES.map((a) => [a.station, a.id]), [["compute", "aero"], ["dc", "power"], ["oem", "consistency"], ["network", "pitwall"]])
  assert.deepEqual([ZONE_PCT, OFF_PCT_MAX, BREACH_PCT], [[3, 5], 1.5, -3])
  const blank = carFor({ choices: {} })
  assert.deepEqual(blank.values, { aero: 1, power: 1, consistency: 1, pitwall: 1 }, "a table not played is the standard car")
  assert.equal(blank.hold, 0)
  assert.ok(blank.attributes.every((a) => a.pct === 0 && / not played$/.test(a.reason)))
  assert.match(carFor({ choices: { size: "medium" } }).attributes[0].reason, /^CFD Supercomputer not finished \(1 of 3\)$/)

  /* In the zone: a clear advantage that scales with FIT, +3% at FIT 80 to +5% at FIT 100. */
  for (const s of C.STATIONS) {
    const zone = allBoards(s.id).filter((b) => b.inZone)
    const pcts = zone.map((b) => attributeFor(tableResult({ choices: b.choices }, s.id)).pct)
    assert.ok(pcts.every((p) => p >= 3 && p <= 5), `${s.id}: in the zone is +3% to +5% (${pcts})`)
    const [hi, lo] = [zone.sort((a, b) => b.fit - a.fit)[0], zone.at(-1)]
    assert.ok(attributeFor(tableResult({ choices: hi.choices }, s.id)).pct >= attributeFor(tableResult({ choices: lo.choices }, s.id)).pct, "more FIT, more advantage")
    for (const b of allBoards(s.id).filter((x) => !x.inZone)) {
      const a = attributeFor(tableResult({ choices: b.choices }, s.id))
      if (b.allowed) assert.ok(a.pct >= 0 && a.pct <= OFF_PCT_MAX && !a.breach, `${s.id}: off target is a small advantage or none (${a.pct})`)
      else assert.deepEqual([a.pct, a.breach], [BREACH_PCT, true], `${s.id}: a breach is a disadvantage`)
    }
  }
  const zone = attributeFor(tableResult({ choices: pick("compute") }, "compute"))
  assert.deepEqual([zone.id, zone.pct, zone.value, zone.line], ["aero", 4.1, 1.041, "Aero grip +4.1%: CFD Supercomputer in the zone"])
  const off = attributeFor(tableResult({ choices: { link: "redundant", path: "public", garage: "umbilical" } }, "network"))
  assert.deepEqual([off.id, off.pct, off.reason], ["pitwall", 1, "Connectivity off target"])

  /* An upgrade adds its 1–2% to that attribute. */
  const u = C.UPGRADES.dc[0]
  const upgraded = carFor({ choices: pick("dc"), upgrades: { dc: { id: u.id } } })
  const plain = carFor({ choices: pick("dc") })
  const power = (car) => car.attributes.find((a) => a.id === "power")
  assert.equal(power(upgraded).pct, Math.round((power(plain).pct + u.gain) * 10) / 10)
  assert.equal(power(upgraded).line, `Power +${power(upgraded).pct.toFixed(1)}%: Datacenter & Power in the zone, plus ${u.name}`)

  /* A breach: −3% on that attribute and a short hold at the start. */
  const breach = carFor({ choices: { ...GOOD, location: "cheap" } })
  assert.equal(power(breach).line, "Power −3.0%: Datacenter & Power not allowed")
  assert.equal(breach.values.power, 0.97)
  assert.deepEqual([breach.hold, breach.breaches], [1.5, 1])
  assert.deepEqual([0, 1, 2, 3, 4].map(startHold), [0, 1.5, 2, 2, 2], "held a second or two, never more")
  assert.equal(carFor({ choices: BREACH_ALL }).hold, 2)
  assert.deepEqual(carFor({ choices: GOOD }, "standard", ["network", "dc"]).attributes.map((a) => a.id), ["power", "pitwall"], "a table that is not in play leaves its attribute standard")
})

test("the grid is the ladder, and every car has an autopilot run that follows from its grid entry alone", () => {
  const state = { settings: { budget: "standard", stations: IDS }, teams: [
    { id: "t1", name: "Half", color: "#111111", choices: finishedAt(["network", "dc"]) },
    { id: "t2", name: "Full", color: "#222222", choices: GOOD, upgrades: { dc: { id: C.UPGRADES.dc[0].id } } },
    { id: "t3", name: "None", color: "#333333", choices: {} },
    { id: "t4", name: "Breach", color: "#444444", choices: { ...finishedAt(["compute"]), location: "cheap", cooling: "air", power: "boost" } },
  ] }
  const grid = buildGrid(state)
  assert.deepEqual(grid.map((g) => [g.id, g.slot]), [["t2", 1], ["t1", 2], ["t4", 3], ["t3", 4]], "most seconds found starts on pole")
  assert.deepEqual(Object.keys(grid[0]).sort(), ["car", "color", "done", "hold", "id", "name", "points", "seconds", "slot"])
  assert.deepEqual(grid[3].car, { aero: 1, power: 1, consistency: 1, pitwall: 1 })
  assert.equal(grid[2].hold, 1.5, "a breach is held at the start")
  assert.ok(grid[0].car.power > grid[1].car.power, "the upgrade is in the car")
  assert.deepEqual(JSON.parse(JSON.stringify(grid)), grid, "the grid is plain data: it is what is saved")
  const lines = Object.fromEntries(grid.map((g) => [g.id, timelineFor(g)]))
  assert.deepEqual(timelineFor(JSON.parse(JSON.stringify(grid[0]))), lines.t2, "a saved grid entry gives the same run again")
  assert.ok(lines.t2.finishT < lines.t1.finishT && lines.t1.finishT < lines.t3.finishT, "the better the car, the sooner it finishes")
  assert.equal(lines.t3.samples[0], -4 * GRID_GAP_M, "each car starts from its own slot")

  /* The official view of a car: the autopilot from the start, a driver's report while it is fresh, the autopilot again from where a driver went quiet. */
  const [pole] = grid
  const line = lines.t2
  assert.deepEqual(carAt(pole, null, undefined, 5), { id: "t2", d: -GRID_GAP_M, v: 0, f: null, m: "a" }, "a car whose run is not worked out yet waits on its slot")
  const auto = carAt(pole, line, undefined, 30)
  assert.deepEqual([auto.m, auto.f], ["a", null])
  assert.ok(Math.abs(auto.d - distanceAt(line, 30)) < 1e-6 && auto.v > 10)
  const driven = carAt(pole, line, { d: 900, v: 60, at: 29, ft: null }, 30)
  assert.deepEqual([driven.m, driven.d, driven.v, driven.at], ["d", 900, 60, 29])
  const dropped = carAt(pole, line, { d: 900, v: 60, at: 29, ft: null }, 29 + DROP_S + 0.01)
  assert.equal(dropped.m, "a", "no report for three seconds: the autopilot has the car")
  assert.ok(dropped.d > 900 + 60 && dropped.d < 900 + 100 * (DROP_S + 0.01), "and carries on from where the driver was, not from where it would have been itself")
  const later = carAt(pole, line, { d: 900, v: 60, at: 29, ft: null }, 400)
  assert.equal(later.d, RACE_M)
  assert.ok(Math.abs(later.f - (29 + line.finishT - timeAt(line, 900))) < 1e-6, "it finishes as late as the rest of the autopilot's run takes")
  assert.deepEqual(carAt(pole, line, { d: RACE_M, v: 0, at: 95, ft: 94.2 }, 200), { id: "t2", d: RACE_M, v: 0, f: 94.2, m: "d" }, "a driver's finish stands")
  assert.equal(carAt(pole, line, undefined, 500).f, line.finishT)
})

test("a driver's reports are checked against the clock and what the car could possibly have done", () => {
  const g = { id: "t1", name: "A", color: "#fff", slot: 2, seconds: 0.3, points: 25, done: 1, car: { aero: 1.04, power: 1, consistency: 1, pitwall: 1 }, hold: 0 }
  const line = timelineFor(g)
  /* The best anyone could do in this car: the whole racing line, every corner at its full speed, braking at the last moment. */
  const setup = carSetup(g.car, { share: 1 })
  /* A perfect driver, reporting four times a second, is never refused: the ceiling leaves room for the best a human could do. */
  const car = createCar({ slot: g.slot })
  let last = null
  let reports = 0
  while (!car.finished) {
    step(car, setup, perfect(car, setup))
    if (Math.round(car.t / DT) % 15 === 0 || car.finished) {
      const report = { d: car.dist, v: car.v, ft: car.finishT, l: car.lat, x: 0 }
      assert.equal(reportProblem(g, line, last, report, car.t + 0.05), null, `a perfect driver at ${car.t.toFixed(2)} s`)
      last = report
      reports += 1
    }
  }
  assert.ok(reports > 300 && car.finishT < line.finishT, "the perfect driver finished ahead of the autopilot")
  assert.ok(car.finishT * CEILING_PACE > line.finishT, "and still well inside the ceiling")

  const ok = { d: 500, v: 50, ft: null }
  const t = timeAt(line, 500)
  assert.equal(reportProblem(g, line, null, ok, t), null)
  assert.match(reportProblem(g, line, null, { ...ok, d: distanceAt(line, t * CEILING_PACE) + CEILING_M + 1 }, t), /No driver could have got that far/)
  assert.match(reportProblem(g, line, null, { ...ok, d: distanceAt(line, t * 1.3) }, t), /No driver could have got that far/, "30% faster than the autopilot is not driving")
  assert.match(reportProblem(g, line, { d: 520, v: 50 }, ok, t), /cannot go backwards/)
  assert.equal(reportProblem(g, line, { d: 500.3, v: 50 }, ok, t), null, "rounding is not going backwards")
  assert.match(reportProblem(g, line, null, { ...ok, v: topSpeed(g.car) * 1.2 }, t), /No car is that fast/)
  assert.match(reportProblem(g, line, null, { ...ok, v: -1 }, t), /No car is that fast/)
  assert.match(reportProblem(g, line, null, { ...ok, d: -500 }, t), /not on the circuit/)
  assert.match(reportProblem(g, line, null, { ...ok, d: RACE_M + 500 }, 200), /not on the circuit/)
  for (const junk of [{ d: NaN, v: 1 }, { d: 1, v: Infinity }, { d: "1", v: 1 }, { d: 1, v: 1, ft: "soon" }, {}]) assert.match(reportProblem(g, line, null, junk, t), /a distance and a speed/)
  /* Where the car is across the road, and whether it has crashed: optional, and bounded when given. */
  for (const l of [0, 3.2, -WALL_M, WALL_M]) assert.equal(reportProblem(g, line, null, { ...ok, l }, t), null, `${l} m across the road`)
  for (const l of [WALL_M + 1, -40, 1e9, NaN, Infinity, "left", null, {}]) assert.match(reportProblem(g, line, null, { ...ok, l }, t), /not on the circuit/, `a lateral position of ${JSON.stringify(l)}`)
  for (const x of [0, 1]) assert.equal(reportProblem(g, line, null, { ...ok, l: 8.8, x }, t), null)
  for (const x of [2, -1, 0.5, "yes", null, NaN, []]) assert.match(reportProblem(g, line, null, { ...ok, x }, t), /A crash is 0 or 1/, `a crash flag of ${JSON.stringify(x)}`)
  assert.equal(reportProblem(g, line, null, ok, t), null, "a report from a page that knows neither still stands")
  /* The officials' view carries both for a driven car, and neither for one on autopilot. */
  assert.deepEqual(carAt(g, line, { d: 500, v: 50, at: t, ft: null, l: 3.2, x: 1 }, t + 0.2), { id: "t1", d: 500, v: 50, f: null, m: "d", at: t, l: 3.2, x: 1 })
  assert.deepEqual(Object.keys(carAt(g, line, { d: 500, v: 50, at: t, ft: null }, t + 0.2)).sort(), ["at", "d", "f", "id", "m", "v"], "an old-style report shows as before")
  assert.deepEqual(Object.keys(carAt(g, line, { d: 500, v: 50, at: t, ft: null, l: 3.2, x: 1 }, t + DROP_S + 1)).sort(), ["d", "f", "id", "m", "v"], "once the autopilot has the car it holds its own line, and is not crashed")
  /* Before lights out a car reports from its slot, standing still, or not at all. */
  assert.equal(reportProblem(g, line, null, { d: -2 * GRID_GAP_M, v: 0 }, -2), null)
  assert.match(reportProblem(g, line, null, { d: 5, v: 20 }, -2), /lights are still on/)
  /* A finish: with its time, no earlier than the ceiling allows, and it may be said again later. */
  assert.match(reportProblem(g, line, null, { d: RACE_M, v: 40 }, 100), /finishing time/)
  assert.match(reportProblem(g, line, null, { d: RACE_M, v: 40, ft: 60 }, 100), /could have finished by then|got that far/)
  assert.match(reportProblem(g, line, null, { d: RACE_M, v: 40, ft: 120 }, 100), /could have finished by then/, "nor a finish in the future")
  assert.equal(reportProblem(g, line, null, { d: RACE_M, v: 40, ft: car.finishT }, car.finishT + 0.2), null)
  assert.equal(reportProblem(g, line, null, { d: RACE_M, v: 0, ft: car.finishT }, car.finishT + 15), null, "a finish repeated later is still that finish")
})

test("the race ends when every car has finished or the first finisher's grace has passed, and is classified by time, then distance", () => {
  const grid = [1, 2, 3, 4].map((slot) => ({ id: `t${slot}`, name: `T${slot}`, color: "#fff", slot, seconds: 1 - slot / 10, points: 20 * (5 - slot), done: 2, car: { aero: 1, power: 1, consistency: 1, pitwall: 1 }, hold: 0 }))
  const racing = (d) => ({ d, v: 50, f: null, m: "a" })
  const cars = [{ id: "t1", ...racing(4000) }, { id: "t2", ...racing(4100), m: "d" }, { id: "t3", ...racing(3000) }, { id: "t4", ...racing(100) }]
  assert.equal(raceOver(cars, 50), null, "nobody has finished: the race is on")
  cars[1] = { id: "t2", d: RACE_M, v: 0, f: 100, m: "d" }
  assert.equal(raceOver(cars, 105), null, "the first car is home: the others have a short time to finish")
  assert.equal(raceOver(cars, 100 + FINISH_GRACE_S), 100 + FINISH_GRACE_S)
  assert.equal(raceOver(cars, 500), 100 + FINISH_GRACE_S, "the race ended then, whenever it is noticed")
  const all = cars.map((c, i) => ({ ...c, d: RACE_M, f: 100 + i }))
  assert.equal(raceOver(all, 104), 103, "every car home ends it at once")
  assert.equal(raceOver(cars.map((c) => ({ ...c, f: null })), 301), 300, "and a race nobody finishes still ends")

  cars[0] = { id: "t1", d: RACE_M, v: 0, f: 103.4567, m: "a" }
  const result = classify(grid, cars)
  assert.deepEqual(result.map((r) => r.id), ["t2", "t1", "t3", "t4"], "finishers by time, then the rest by distance")
  assert.deepEqual(result[0], { id: "t2", position: 1, grid: 2, time: 100, gap: 0, laps: 3, dist: RACE_M, driver: true, racePoints: 25 })
  assert.deepEqual(result[1], { id: "t1", position: 2, grid: 1, time: 103.457, gap: 3.457, laps: 3, dist: RACE_M, driver: false, racePoints: 18 })
  assert.deepEqual(result[2], { id: "t3", position: 3, grid: 3, time: null, gap: null, laps: 1, dist: 3000, driver: false, racePoints: 15 })
  assert.deepEqual([result[3].laps, result[3].racePoints], [0, 12])
  assert.deepEqual(POINTS, [25, 18, 15, 12, 10, 8, 6, 4, 2, 1])
  assert.deepEqual(classify(grid, grid.map((g) => ({ id: g.id, d: -g.slot * GRID_GAP_M, v: 0, f: null, m: "a" }))).map((r) => r.id), ["t1", "t2", "t3", "t4"], "level cars are classified in grid order")
  assert.deepEqual(runningOrder(cars).map((c) => [c.id, c.position, c.lap]), [["t2", 1, 3], ["t1", 2, 3], ["t3", 3, 2], ["t4", 4, 1]])
  assert.deepEqual([START_LEAD_MS, LIGHTS, DROP_S], [8000, 5, 3], "eight seconds from the host's start to lights out: get ready, then five red lights")

  /* The podium and a readout come from the saved race alone. */
  const race = { grid, result: { finishedAt: 1, classification: result } }
  assert.deepEqual(podium(race).map((p) => [p.place, p.id]), [[2, "t1"], [1, "t2"], [3, "t3"]], "second, first, third: podium order")
  const readout = readoutFor({ id: "t2", name: "T2", color: "#fff", choices: finishedAt(["network", "dc"]) }, race, IDS)
  assert.equal(readout.summary, "You found 0.80 s per lap and started P2; you finished P1 of 4, a win.")
  assert.deepEqual([readout.result.position, readout.result.grid, readout.result.time, readout.result.driver, readout.result.points], [1, 2, 100, true, 60 + 25 * 4])
  assert.equal(readout.car.attributes.length, 4)
  assert.equal(readoutFor({ id: "t3", name: "T3", color: "#fff", choices: {} }, race, IDS).summary, "You found 0.70 s per lap and started P3; you finished P3 of 4 on autopilot.")
})

test("one line on the car for a readout: the best attribute on the grid, a breach that cost the team, or the standard car", () => {
  const entry = (id, car) => ({ id, car: { aero: 1, power: 1, consistency: 1, pitwall: 1, ...car } })
  const grid = [entry("a", { aero: 1.061, power: 1.04 }), entry("b", { aero: 1.041, power: 1.04 }), entry("c", { power: 0.97 }), entry("d", {})]
  assert.equal(carLine("a", grid), "Your CFD Supercomputer result gave you the best aero grip on the grid (+6.1%).")
  assert.equal(carLine("b", grid), "Your Datacenter & Power result gave you the joint best power on the grid (+4.0%).")
  assert.equal(carLine("c", grid), "Your Datacenter & Power result cost you power (−3.0%) and held you on the grid at the start.")
  assert.equal(carLine("d", grid), "You raced the standard car: no table was finished in time to change it.")
  assert.equal(carLine("b", [entry("a", { aero: 1.061, power: 1.05 }), entry("b", { aero: 1.041, power: 1.04 })]), "Your strongest attribute was aero grip (+4.1%), from CFD Supercomputer.")
  assert.equal(carLine("zz", grid), null)
})

test("a full grid of ten cars on autopilot: a race of about two minutes, classified in the order the cars deserve, cheap enough for a cloud host", () => {
  const designs = [GOOD, finishedAt(["network", "dc", "compute"]), finishedAt(["network", "oem"]), finishedAt(["compute"]), {}, BREACH_ALL, { ...GOOD, location: "cheap" }, finishedAt(["dc"]), finishedAt(["oem", "dc"]), { link: "redundant" }]
  const state = { settings: { budget: "standard", stations: IDS }, teams: designs.map((choices, i) => ({ id: `t${i + 1}`, name: `Team ${i + 1}`, color: C.TEAM_COLORS[i], choices })) }
  const grid = buildGrid(state)
  const started = performance.now()
  const lines = new Map(grid.map((g) => [g.id, timelineFor(g)]))
  const ms = performance.now() - started
  console.log(`[race] ten autopilot runs worked out in ${ms.toFixed(1)} ms (${(ms / 10).toFixed(2)} ms a car)`)
  assert.ok(ms < 250, "ten runs are a few milliseconds of work")
  const at = (t) => grid.map((g) => carAt(g, lines.get(g.id), undefined, t))
  let over = null
  let t = 0
  while (over === null && t < 400) over = raceOver(at((t += 0.5)), t)
  assert.ok(over > 95 && over < 135, `the race is over ${over.toFixed(1)} s after lights out`)
  const result = classify(grid, at(over))
  assert.equal(result[0].id, "t1", "the best car wins on autopilot")
  assert.equal(result.at(-1).id, "t6", "four breaches come last")
  assert.ok(result.filter((r) => r.time !== null).length >= 9, "nearly every car finishes inside the grace")
  assert.ok(result.every((r, i) => i === 0 || r.time === null || r.time >= result[i - 1].time))
  assert.ok(result[1].gap > 0.5, "the cars are spread out by what their teams built")
  assert.deepEqual(classify(grid, at(over)), result, "and the same grid always gives the same classification")
})
