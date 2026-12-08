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
import { CAR_LENGTH, CAR_WIDTH, DRIVE_SCALE } from "../public/js/f1car.js"
import { BASE, DT, RACE_LAPS, RACE_M, GRID_GAP_M, GRID_LAT_M, carSetup, createCar, step, crash, contact, closingOn, surfaceAt, autopilot, perfect, simulate, distanceAt, lateralAt, timeAt, brakeCue, topSpeed } from "../public/js/physics.js"
import { ATTRIBUTES, attributeFor, carFor, carLine, startHold, ZONE_PCT, OFF_PCT_MAX, BREACH_PCT } from "../public/js/car.js"
import { buildGrid, timelineFor, carAt, reportProblem, raceOver, classify, runningOrder, computerCars, computerCount, teamsOnly, beatLine, COMPUTER_CARS, COMPUTER_PACE, GRID_SIZE, COMPUTER_MIN, FRONT_TEAMS, REACTION_S, POINTS, START_LEAD_MS, LIGHTS, DROP_S, FINISH_GRACE_S, CEILING_PACE, CEILING_M } from "../public/js/raceday.js"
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

test("contact between cars is decided for the car that is driven: a touch costs speed, driving into the back of a car is a crash, and the other car is never moved", () => {
  const racing = (dist, lat = 0, v = 0) => Object.assign(createCar(), { dist, lat, v, t: 30 })
  const ahead = (dist, lat = 0, v = 0, crashed = false) => ({ dist, lat, v, crashed })
  const frozen = (other) => JSON.stringify(other)
  /* Two cars touch when they are closer than the car is long and wide: a little inside the car as the driver's screen draws it, so what looks like a touch is one. */
  for (const [box, drawn] of [[BASE.carLength, CAR_LENGTH * DRIVE_SCALE], [BASE.carWidth, CAR_WIDTH * DRIVE_SCALE]]) assert.ok(box <= drawn && box >= drawn * 0.88, `${box} m against ${drawn.toFixed(2)} m drawn`)
  assert.ok(GRID_GAP_M > BASE.carLength && 2 * GRID_LAT_M > BASE.carWidth, "cars on the grid do not touch")

  /* Clear of each other: nothing. */
  for (const [dd, dl] of [[BASE.carLength + 0.1, 0], [-BASE.carLength - 0.1, 0], [0, BASE.carWidth + 0.1], [3, -BASE.carWidth - 0.1], [200, 0]]) {
    const car = racing(BACK_STRAIGHT, 0, 60)
    assert.equal(contact(car, ahead(BACK_STRAIGHT + dd, dl, 40)), 0)
    assert.deepEqual([car.v, car.dist, car.lat, car.crashes], [60, BACK_STRAIGHT, 0, 0])
  }

  /* A light touch on the car ahead: this car drops in behind it, a little slower, and the car ahead knows nothing of it. */
  const touch = racing(BACK_STRAIGHT, 0.3, 58)
  const slower = ahead(BACK_STRAIGHT + BASE.carLength - 0.8, 0, 50)
  const before = frozen(slower)
  assert.equal(contact(touch, slower), 1)
  assert.equal(touch.v, 50 - BASE.touchLoss, "it loses its extra speed and a little more")
  assert.ok(Math.abs(slower.dist - touch.dist - BASE.carLength) < 1e-9, "and is no longer in the other car")
  assert.equal(touch.crashes + touch.crash, 0)
  assert.equal(frozen(slower), before, "the car ahead holds its line: it is not moved, slowed or told")
  assert.equal(contact(touch, slower), 0, "once behind it and slower, the two are apart")

  /* Driving into the back of it much faster is a crash for the car that did it: stopped, three seconds, back on the track. */
  const hit = racing(BACK_STRAIGHT, 0, 50 + BASE.hitV)
  assert.equal(contact(hit, slower), 2)
  assert.deepEqual([hit.v, hit.crash, hit.crashes, hit.damaged], [0, BASE.crashS, 1, false])
  assert.equal(frozen(slower), before)
  assert.equal(contact(racing(BACK_STRAIGHT, 0, 49 + BASE.hitV), slower), 1, "a little slower than that is still only a touch")
  const wreck = racing(BACK_STRAIGHT, 0, 50 + BASE.heavyHitV)
  assert.equal(contact(wreck, slower), 2)
  assert.equal(wreck.damaged, true, "a very heavy one costs the front wing as well")
  /* No contact with a car that is being recovered, in either direction; then a grace period before it can be touched again. */
  assert.equal(contact(hit, ahead(hit.dist + 2, 0, 0)), 0, "a crashed car cannot hit anything")
  assert.equal(contact(racing(BACK_STRAIGHT, 0, 70), ahead(BACK_STRAIGHT + 5, 0, 0, true)), 0, "and a car that has crashed is not there to be hit")
  run(hit, standard, IDLE, BASE.crashS + DT)
  assert.deepEqual([hit.crash, hit.grace > BASE.graceS - 0.1], [0, true], "back on the track, with a moment's grace")
  hit.v = 30
  assert.equal(contact(hit, ahead(hit.dist + 5, hit.lat, 0)), 0, "during the grace nothing touches it")
  run(hit, standard, IDLE, BASE.graceS + DT)
  hit.v = 30
  assert.equal(contact(hit, ahead(hit.dist + 5, hit.lat, 25)), 1, "after it, contact counts again")
  /* The start: nobody can be touched for the first seconds, counted from when the car may leave its slot. */
  assert.equal(BASE.startGraceS, 4)
  assert.equal(contact(Object.assign(racing(10, 0, 30), { t: 3.9 }), ahead(15, 0, 5)), 0)
  assert.equal(contact(Object.assign(racing(10, 0, 30), { t: 4.1 }), ahead(15, 0, 5)), 2)
  assert.equal(contact(Object.assign(racing(10, 0, 30), { t: 5, hold: 1.5 }), ahead(15, 0, 5)), 0, "a car held by a start penalty gets its grace from when it is let go")
  assert.equal(contact(Object.assign(racing(RACE_M, 0, 30), { finished: true }), ahead(RACE_M + 5, 0, 5)), 0, "a finished car is out of it")

  /* Alongside: leaning on the other car pushes this one back off it and scrubs its speed for as long as it leans. */
  const lean = Object.assign(racing(BACK_STRAIGHT, BASE.carWidth - 0.4, 60), { yaw: -0.2 })
  const beside = ahead(BACK_STRAIGHT + 1, 0, 60)
  assert.equal(contact(lean, beside), 1)
  assert.ok(Math.abs(lean.lat - BASE.carWidth) < 1e-9 && lean.yaw === 0, "it is put back beside the other car, pointing along the road")
  assert.ok(Math.abs(lean.v - (60 - BASE.rubDrag * DT)) < 1e-9)
  assert.equal(frozen(beside), frozen(ahead(BACK_STRAIGHT + 1, 0, 60)))
  const rubbing = Object.assign(racing(BACK_STRAIGHT, BASE.carWidth + 0.05, 60), { yaw: 0 })
  let touches = 0
  for (let i = 0; i < 60; i++) {
    step(rubbing, standard, hands(1, 0, -1))
    touches += contact(rubbing, ahead(rubbing.dist, 0, rubbing.v)) ? 1 : 0
  }
  const free = run(Object.assign(racing(BACK_STRAIGHT, BASE.carWidth + 0.05, 60), { yaw: 0 }), standard, GO, 1)
  assert.ok(touches > 20 && rubbing.lat >= BASE.carWidth - 0.2, `steering into a car alongside does not get through it (${touches} touches, ${rubbing.lat.toFixed(2)} m)`)
  assert.ok(rubbing.v < free.v - 3, `and leaning on it for a second costs speed (${rubbing.v.toFixed(1)} against ${free.v.toFixed(1)} m/s)`)
  /* A car drifting into this one from the side moves it over without a penalty. */
  const squeezed = racing(BACK_STRAIGHT, BASE.carWidth - 0.7, 60)
  assert.equal(contact(squeezed, beside), 0)
  assert.deepEqual([squeezed.v, Math.round(squeezed.lat * 100) / 100], [60, BASE.carWidth])

  /* Run into from behind by a faster car: nothing happens to this car. It is the other car's doing, and the other driver's page that pays for it. */
  const slow = racing(BACK_STRAIGHT, 0.4, 40)
  assert.equal(contact(slow, ahead(BACK_STRAIGHT - 6, 0, 60)), 0)
  assert.equal(contact(slow, ahead(BACK_STRAIGHT - 6, 0, 40 + BASE.heavyHitV)), 0)
  assert.deepEqual([slow.v, slow.dist, slow.lat, slow.crashes], [40, BACK_STRAIGHT, 0.4, 0], "it is not this driver's doing")
  assert.equal(contact(racing(BACK_STRAIGHT, 0, 60), ahead(BACK_STRAIGHT - 6, 0, 40)), 0, "a slower car behind is just being left behind")

  /* Cars a lap apart are on the same piece of road. */
  assert.equal(contact(racing(BACK_STRAIGHT + LAP_M, 0, 70), ahead(BACK_STRAIGHT + 5, 0, 30)), 2, "a backmarker can be hit")
  assert.equal(contact(racing(5, 0, 55), ahead(LAP_M * 2 + 5 + BASE.carLength - 1.5, 0, 50)), 1)

  /* The pit wall warns of a car ahead: closing fast on a car on this car's line, it says LIFT in time to brake; not for a car alongside, a car pulling away, or one it is barely gaining on. */
  const reach = (closing) => BASE.carLength + 1 + closing * BASE.aheadLeadS + (closing * closing) / (2 * BASE.brake)
  for (const closing of [5, 12, 25, 40]) {
    const chaser = racing(BACK_STRAIGHT, 0, 30 + closing)
    assert.equal(closingOn(chaser, ahead(BACK_STRAIGHT + reach(closing) - 0.5, 0.5, 30)), true, `closing at ${closing} m/s, the cue comes ${reach(closing).toFixed(0)} m back`)
    assert.equal(closingOn(chaser, ahead(BACK_STRAIGHT + reach(closing) + 0.5, 0.5, 30)), false, "and not before")
    /* A driver who lifts on it (the car brakes for a lift) sheds the speed without touching the car ahead. */
    const lead = ahead(BACK_STRAIGHT + reach(closing) - 0.2, 0, 30)
    let hits = 0
    for (let i = 0; i < 180; i++) {
      step(chaser, standard, closingOn(chaser, lead) ? hands(0, 1) : hands(0, 0))
      lead.dist += lead.v * DT
      hits += contact(chaser, lead)
    }
    assert.equal(hits, 0, `lifting on the cue at ${closing} m/s of closing speed keeps the cars apart`)
  }
  const level = racing(BACK_STRAIGHT, 0, 60)
  assert.equal(closingOn(level, ahead(BACK_STRAIGHT + 9, BASE.carWidth + 0.4, 30)), false, "a car to one side is not in the way")
  assert.equal(closingOn(level, ahead(BACK_STRAIGHT + 9, 0, 65)), false, "nor is one that is pulling away")
  assert.equal(closingOn(level, ahead(BACK_STRAIGHT + 9, 0, 59)), false, "nor one it is barely gaining on")
  assert.equal(closingOn(level, ahead(BACK_STRAIGHT - 9, 0, 30)), false, "nor one behind")
  assert.equal(closingOn(level, ahead(BACK_STRAIGHT + 9, 0, 0, true)), false, "nor one that has crashed")
  assert.equal(closingOn(Object.assign(racing(10, 0, 30), { t: 2 }), ahead(19, 0, 5)), false, "and nothing is said in the first seconds, when no car can be touched")

  /* A whole race in traffic: a driver in a faster car who sits on the line of a slower car ahead, and never goes round, is held up by it for three laps, and still finishes. */
  const leader = simulate(carSetup({ aero: 0.97, power: 0.97 }), { slot: 1 })
  const follower = createCar({ slot: 2 })
  const pedals = oneThumb()
  const OTHER = ahead(0)
  let crashes = 0
  let bumps = 0
  while (!follower.finished && follower.t < 200) {
    OTHER.dist = distanceAt(leader, follower.t)
    OTHER.lat = lateralAt(leader, follower.t)
    OTHER.v = (distanceAt(leader, follower.t + 0.25) - OTHER.dist) / 0.25
    const feet = pedals(follower, standard)
    const off = OTHER.lat - follower.lat
    step(follower, standard, hands(feet.throttle, feet.brake, Math.abs(off) > 0.3 ? Math.sign(off) : 0, 0.6))
    const c = contact(follower, OTHER)
    bumps += c === 1 ? 1 : 0
    crashes += c === 2 ? 1 : 0
  }
  console.log(`[race] a faster car that stays behind a slower one for three laps: ${bumps} touches, ${crashes} crashes from contact, finished in ${follower.finishT?.toFixed(1)} s (the slower car ${leader.finishT.toFixed(1)} s; alone it takes ${standardRun.finishT.toFixed(1)} s)`)
  assert.ok(follower.finished, "nobody retires, in traffic either")
  assert.ok(bumps > 5, "it touches the car ahead again and again")
  assert.ok(follower.finishT > leader.finishT - 0.5 && follower.finishT < leader.finishT + 15, "and cannot get through it: the place is won by going round")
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
  const grid = buildGrid(state, 1_800_000_000_000)
  assert.deepEqual(teamsOnly(grid).map((g) => [g.id, g.slot]), [["t2", 1], ["t1", 2], ["t4", 3], ["t3", 8]], "most seconds found starts on pole; behind the top three, the teams are mixed with the computer cars")
  assert.equal(grid.length, GRID_SIZE, "computer cars fill the grid")
  assert.deepEqual(grid.map((g) => g.slot), grid.map((_, i) => i + 1))
  assert.deepEqual(Object.keys(grid[0]).sort(), ["car", "color", "done", "hold", "id", "name", "points", "seconds", "slot"])
  assert.deepEqual(Object.keys(grid[3]).sort(), ["bias", "car", "color", "hold", "id", "name", "npc", "number", "share", "slot"], "a computer car is a grid entry too, with its line")
  /* The grid is two files, and a computer car keeps to its own side of the racing line; each gets away a moment after the slot ahead could, so the field leaves in order. */
  for (const g of grid.filter((x) => x.npc)) {
    assert.ok(Math.sign(g.bias) === (g.slot % 2 ? 1 : -1) && Math.abs(g.bias) >= 1.3 && Math.abs(g.bias) <= 1.7, `${g.name} in slot ${g.slot} keeps ${g.bias} m to its side`)
    assert.equal(g.hold, Math.round(REACTION_S * (g.slot - 1) * 100) / 100)
  }
  assert.ok(REACTION_S > 0.05 && REACTION_S < 0.2)
  assert.deepEqual(grid[7].car, { aero: 1, power: 1, consistency: 1, pitwall: 1 })
  assert.equal(grid[2].hold, 1.5, "a breach is held at the start")
  assert.ok(grid[0].car.power > grid[1].car.power, "the upgrade is in the car")
  assert.deepEqual(JSON.parse(JSON.stringify(grid)), grid, "the grid is plain data: it is what is saved")
  const lines = Object.fromEntries(grid.map((g) => [g.id, timelineFor(g)]))
  assert.deepEqual(timelineFor(JSON.parse(JSON.stringify(grid[0]))), lines.t2, "a saved grid entry gives the same run again")
  assert.ok(lines.t2.finishT < lines.t1.finishT && lines.t1.finishT < lines.t3.finishT, "the better the car, the sooner it finishes")
  assert.equal(lines.t3.samples[0], -8 * GRID_GAP_M, "each car starts from its own slot")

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
  assert.deepEqual(result[0], { id: "t2", position: 1, grid: 2, time: 100, gap: 0, laps: 3, dist: RACE_M, driver: true, teamPosition: 1, racePoints: 25, beat: 0, npcs: 0 })
  assert.deepEqual(result[1], { id: "t1", position: 2, grid: 1, time: 103.457, gap: 3.457, laps: 3, dist: RACE_M, driver: false, teamPosition: 2, racePoints: 18, beat: 0, npcs: 0 })
  assert.deepEqual(result[2], { id: "t3", position: 3, grid: 3, time: null, gap: null, laps: 1, dist: 3000, driver: false, teamPosition: 3, racePoints: 15, beat: 0, npcs: 0 })
  assert.deepEqual([result[3].laps, result[3].racePoints], [0, 12])
  assert.deepEqual(POINTS, [25, 18, 15, 12, 10, 8, 6, 4, 2, 1])
  assert.deepEqual(classify(grid, grid.map((g) => ({ id: g.id, d: -g.slot * GRID_GAP_M, v: 0, f: null, m: "a" }))).map((r) => r.id), ["t1", "t2", "t3", "t4"], "level cars are classified in grid order")
  assert.deepEqual(runningOrder(cars).map((c) => [c.id, c.position, c.lap]), [["t2", 1, 3], ["t1", 2, 3], ["t3", 3, 2], ["t4", 4, 1]])
  assert.deepEqual([START_LEAD_MS, LIGHTS, DROP_S], [8000, 5, 3], "eight seconds from the host's start to lights out: get ready, then five red lights")

  /* The podium and a readout come from the saved race alone. */
  const race = { grid, result: { finishedAt: 1, classification: result } }
  assert.deepEqual(podium(race).map((p) => [p.place, p.id]), [[2, "t1"], [1, "t2"], [3, "t3"]], "second, first, third: podium order")
  const readout = readoutFor({ id: "t2", name: "T2", color: "#fff", choices: finishedAt(["network", "dc"]) }, race, IDS)
  assert.equal(readout.summary, "You found 0.80 s per lap and started P2; you finished P1 of 4 teams, a win.")
  assert.deepEqual([readout.result.position, readout.result.grid, readout.result.time, readout.result.driver, readout.result.points], [1, 2, 100, true, 60 + 25 * 4])
  assert.equal(readout.car.attributes.length, 4)
  assert.equal(readoutFor({ id: "t3", name: "T3", color: "#fff", choices: {} }, race, IDS).summary, "You found 0.70 s per lap and started P3; you finished P3 of 4 teams on autopilot.")
  assert.equal(beatLine(result[0]), "", "a race with no computer cars says nothing about them")
})

test("computer cars fill the grid to twelve: invented names, a pace from a little under the standard car to about the reference build, the same cars again from the same start time", () => {
  const stateOf = (n) => ({ settings: { budget: "standard", stations: IDS }, teams: Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}`, name: `Team ${i + 1}`, color: C.TEAM_COLORS[i], choices: i % 2 ? finishedAt(["network", "dc"]) : GOOD })) })
  /* How many: twelve cars on the grid, and never fewer than two computer cars. */
  assert.deepEqual([GRID_SIZE, COMPUTER_MIN, FRONT_TEAMS], [12, 2, 3])
  assert.deepEqual([1, 2, 3, 5, 9, 10].map(computerCount), [11, 10, 9, 7, 3, 2], "ten teams get two, three teams get nine")
  const shape = (n) => buildGrid(stateOf(n), 1_800_000_000_000).map((g) => (g.npc ? "c" : "T")).join("")
  assert.equal(shape(1), "Tccccccccccc")
  assert.equal(shape(3), "TTTccccccccc", "the top three teams start ahead of every computer car")
  assert.equal(shape(5), "TTTccTcccTcc", "behind them the grid is mixed")
  assert.equal(shape(10), "TTTTTcTTTcTT")
  for (const n of [1, 3, 10]) {
    const grid = buildGrid(stateOf(n), 1_800_000_000_000)
    assert.equal(grid.length, 12, `${n} teams`)
    assert.equal(grid.filter((g) => g.npc).length, computerCount(n))
    assert.deepEqual(teamsOnly(grid).map((g) => g.id).sort(), stateOf(n).teams.map((t) => t.id).sort(), "every team is on it")
    assert.equal(new Set(grid.map((g) => g.id)).size, 12)
    assert.deepEqual(grid.map((g) => g.slot), Array.from({ length: 12 }, (_, i) => i + 1))
    const order = teamsOnly(grid).map((g) => g.seconds)
    assert.deepEqual(order, [...order].sort((a, b) => b - a), "the teams keep their ladder order")
  }

  /* Who they are: invented, with a number and a muted livery, and nobody real. */
  assert.ok(COMPUTER_CARS.length >= 11)
  assert.equal(new Set(COMPUTER_CARS.map((c) => c.name)).size, COMPUTER_CARS.length)
  assert.equal(new Set(COMPUTER_CARS.map((c) => c.number)).size, COMPUTER_CARS.length)
  for (const c of COMPUTER_CARS) {
    assert.ok(!/ferrari|mercedes|red ?bull|mclaren|williams|alpine|haas|sauber|aston|audi|cadillac|racing bulls|alpha|toro|renault|lotus|honda|porsche/i.test(c.name), `${c.name} is no real team`)
    assert.ok(c.name.length <= 18 && Number.isInteger(c.number) && c.number > 9 && c.number < 100)
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.color.slice(i, i + 2), 16))
    assert.ok(/^#[0-9a-f]{6}$/.test(c.color) && Math.max(r, g, b) - Math.min(r, g, b) < 60, `${c.name}'s livery is muted`)
    assert.ok(!C.TEAM_COLORS.includes(c.color))
    assert.ok(c.share >= 0.5 && c.share <= 0.8 && c.wide >= 1.3 && c.wide <= 1.7, "each has its own line, on the road")
  }

  /* The same start time gives the same cars; another race gives others. */
  const cars = computerCars(9, 1_800_000_000_000)
  assert.deepEqual(computerCars(9, 1_800_000_000_000), cars)
  assert.deepEqual(JSON.parse(JSON.stringify(cars)), cars, "plain data: saved with the grid")
  assert.deepEqual(cars.map((c) => c.id), ["n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9"])
  assert.ok(cars.every((c) => c.npc === true && c.hold === 0))
  const others = [1, 2, 3, 4, 5].map((k) => computerCars(9, 1_800_000_000_000 + k * 61_000).map((c) => c.name).join())
  assert.ok(new Set(others).size >= 4, "which cars turn up changes from race to race")
  assert.deepEqual(computerCars(2, 7).map((c) => c.car.aero), [COMPUTER_PACE[1], COMPUTER_PACE[0]], "two cars: the quickest and the slowest")

  /* Their pace: spread evenly, fastest first; from a little slower than the standard car to about the reference build, which still beats them. */
  const paces = cars.map((c) => c.car.aero)
  assert.deepEqual(paces, [...paces].sort((a, b) => b - a))
  assert.ok(cars.every((c) => new Set(Object.values(c.car)).size === 1))
  const reference = simulate(carSetup(carFor({ choices: GOOD }).values))
  /* Every computer car, on either side of the grid, at either end of the pace range: three clean laps, never off the road. */
  const clean = (run, c) => {
    assert.equal(run.offs + run.crashes, 0, `${c.name} stays on the road`)
    return run
  }
  const spread = COMPUTER_CARS.flatMap((c) => [1, -1].flatMap((side) => COMPUTER_PACE.map((pace) => faster(clean(timelineFor({ ...c, bias: side * c.wide, car: { aero: pace, power: pace, consistency: pace, pitwall: pace }, hold: 0, slot: 1 }), c)))))
  const slowest = spread.filter((_, i) => i % 2 === 0)
  const fastest = spread.filter((_, i) => i % 2 === 1)
  console.log(`[race] computer cars, from pole: slowest ${Math.min(...slowest).toFixed(2)}% to ${Math.max(...slowest).toFixed(2)}%, fastest ${Math.min(...fastest).toFixed(2)}% to ${Math.max(...fastest).toFixed(2)}% against the standard car (reference build ${faster(reference).toFixed(2)}%)`)
  assert.ok(Math.min(...slowest) > -2.5 && Math.max(...slowest) < 0, "the slowest is a little slower than the standard car")
  assert.ok(Math.min(...fastest) > faster(reference) - 2 && Math.max(...fastest) < faster(reference), "the fastest is about the reference build, and never quicker than it")
  for (const c of cars) {
    const line = timelineFor({ ...c, slot: 6 })
    assert.equal(line.offs + line.crashes, 0, `${c.name} stays on the road`)
    assert.ok(Math.max(...line.lats.map(Math.abs)) <= ROAD_HALF_M - 0.5, `${c.name} keeps off the kerbs (${Math.max(...line.lats.map(Math.abs)).toFixed(2)} m)`)
    assert.deepEqual(timelineFor(JSON.parse(JSON.stringify({ ...c, slot: 6 }))), line, "a saved computer car gives the same run again")
  }
  const [a, b] = [timelineFor({ ...cars[0], slot: 6 }), timelineFor({ ...cars[1], slot: 6 })]
  assert.ok(Math.abs(lateralAt(a, 20) - lateralAt(b, 20)) > 0.05 || Math.abs(lateralAt(a, 40) - lateralAt(b, 40)) > 0.05, "they do not all drive the same line")
})

test("the results with computer cars: every car is classified, the podium, the points and the readouts are the teams', and each team is told how many computer cars it beat", () => {
  const team = (id, slot) => ({ id, name: id.toUpperCase(), color: "#ffffff", slot, seconds: 1, points: 40, done: 2, car: { aero: 1, power: 1, consistency: 1, pitwall: 1 }, hold: 0 })
  const computers = computerCars(3, 42)
  const grid = [team("t1", 1), team("t2", 2), { ...computers[0], slot: 3 }, team("t3", 4), { ...computers[1], slot: 5 }, { ...computers[2], slot: 6 }]
  const home = (id, f, m = "a") => ({ id, d: RACE_M, v: 0, f, m })
  const cars = [home("n1", 99), home("t2", 100, "d"), home("n2", 101), home("t1", 102), home("n3", 103), { id: "t3", d: 4000, v: 40, f: null, m: "a" }]
  const result = classify(grid, cars)
  assert.deepEqual(result.map((r) => [r.id, r.position]), [["n1", 1], ["t2", 2], ["n2", 3], ["t1", 4], ["n3", 5], ["t3", 6]], "every car is classified, in the order it finished")
  assert.deepEqual(result.map((r) => Boolean(r.npc)), [true, false, true, false, true, false], "computer cars are marked")
  assert.deepEqual(teamsOnly(result).map((r) => [r.id, r.teamPosition, r.racePoints, r.beat, r.npcs]), [["t2", 1, 25, 2, 3], ["t1", 2, 18, 1, 3], ["t3", 3, 15, 0, 3]], "the teams are ranked among themselves, and the points go by that")
  assert.ok(result.filter((r) => r.npc).every((r) => r.racePoints === 0 && r.teamPosition === undefined && r.beat === undefined), "a computer car scores nothing")
  assert.deepEqual(teamsOnly(result).map(beatLine), ["Beat 2 of 3 computer cars", "Beat 1 of 3 computer cars", "Beat 0 of 3 computer cars"])
  assert.equal(beatLine({ beat: 1, npcs: 1 }), "Beat 1 of 1 computer car")
  assert.equal(result[1].gap, 1, "gaps are to the first car home, whoever it is")

  const race = { grid, result: { finishedAt: 1, classification: result } }
  assert.deepEqual(podium(race).map((p) => [p.place, p.id]), [[2, "t1"], [1, "t2"], [3, "t3"]], "the podium is the teams': a computer car that won is not on it")
  assert.equal(podium(race)[1].beat, "Beat 2 of 3 computer cars")
  const first = readoutFor({ id: "t2", name: "T2", color: "#fff", choices: finishedAt(["network", "dc"]) }, race, IDS)
  assert.equal(first.summary, "You found 1.00 s per lap and started P2; you finished P1 of 3 teams, a win, and beat 2 of 3 computer cars.")
  assert.deepEqual([first.result.position, first.result.of, first.result.overall, first.result.cars, first.result.beat, first.result.npcs, first.result.racePoints, first.result.points], [1, 3, 2, 6, 2, 3, 25, 40 + 25 * 4])
  const last = readoutFor({ id: "t3", name: "T3", color: "#fff", choices: {} }, race, IDS)
  assert.equal(last.summary, "You found 1.00 s per lap and started P4; you finished P3 of 3 teams on autopilot, and beat 0 of 3 computer cars.")
  /* The line on the car compares the teams' cars with each other, not with the computer cars. */
  const quick = grid.map((g) => (g.id === "t3" ? { ...g, car: { ...g.car, aero: 1.02 } } : g))
  assert.ok(computers[0].car.aero > 1.02)
  assert.equal(readoutFor({ id: "t3", name: "T3", color: "#fff", choices: {} }, { grid: quick, result: { finishedAt: 1, classification: result } }, IDS).carLine, "Your CFD Supercomputer result gave you the best aero grip on the grid (+2.0%).")
  /* A team that beats them all is told so. */
  const sweep = classify(grid, [home("t1", 90), home("t2", 91), home("t3", 92), home("n1", 93), home("n2", 94), home("n3", 95)])
  assert.deepEqual(teamsOnly(sweep).map((r) => r.beat), [3, 3, 3])
  assert.ok(readoutFor({ id: "t1", name: "T1", color: "#fff", choices: {} }, { grid, result: { finishedAt: 1, classification: sweep } }, IDS).wentWell.some((line) => line === "Beat every one of the 3 computer cars."))
  /* The running order during the race is every car's, too. */
  assert.deepEqual(runningOrder(cars).map((c) => c.id), ["n1", "t2", "n2", "t1", "n3", "t3"])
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

test("a full grid on autopilot, ten teams and two computer cars: a race of about two minutes, every car classified in the order it deserves, cheap enough for a cloud host", () => {
  const designs = [GOOD, finishedAt(["network", "dc", "compute"]), finishedAt(["network", "oem"]), finishedAt(["compute"]), {}, BREACH_ALL, { ...GOOD, location: "cheap" }, finishedAt(["dc"]), finishedAt(["oem", "dc"]), { link: "redundant" }]
  const state = { settings: { budget: "standard", stations: IDS }, teams: designs.map((choices, i) => ({ id: `t${i + 1}`, name: `Team ${i + 1}`, color: C.TEAM_COLORS[i], choices })) }
  const grid = buildGrid(state, 1_800_000_000_000)
  assert.equal(grid.length, 12)
  const started = performance.now()
  const lines = new Map(grid.map((g) => [g.id, timelineFor(g)]))
  const ms = performance.now() - started
  console.log(`[race] twelve autopilot runs worked out in ${ms.toFixed(1)} ms (${(ms / 12).toFixed(2)} ms a car)`)
  assert.ok(ms < 300, "twelve runs are a few milliseconds of work")
  const at = (t) => grid.map((g) => carAt(g, lines.get(g.id), undefined, t))
  let over = null
  let t = 0
  while (over === null && t < 400) over = raceOver(at((t += 0.5)), t)
  assert.ok(over > 95 && over < 135, `the race is over ${over.toFixed(1)} s after lights out`)
  const result = classify(grid, at(over))
  assert.equal(result.length, 12, "every car is classified")
  assert.equal(result[0].id, "t1", "the best car wins on autopilot, ahead of every computer car")
  assert.equal(result.at(-1).id, "t6", "four breaches come last")
  assert.ok(result.filter((r) => r.time !== null).length >= 11, "nearly every car finishes inside the grace")
  assert.ok(result.every((r, i) => i === 0 || r.time === null || r.time >= result[i - 1].time))
  assert.ok(result[1].gap > 0.5, "the cars are spread out by what their teams built")
  assert.deepEqual(classify(grid, at(over)), result, "and the same grid always gives the same classification")
  /* The teams' own order, their points and what each is told. */
  const teams = teamsOnly(result)
  assert.deepEqual(teams.map((r) => r.teamPosition), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  assert.deepEqual(teams.map((r) => r.racePoints), POINTS, "the race points go to the teams, by their order among themselves")
  assert.deepEqual([teams[0].beat, teams[0].npcs, teams.at(-1).beat], [2, 2, 0])
  assert.ok(result.filter((r) => r.npc).every((r) => r.driver === false && r.time !== null))
  /* The same saved grid gives the same race again, wherever it is worked out. */
  const again = JSON.parse(JSON.stringify(grid))
  const linesAgain = new Map(again.map((g) => [g.id, timelineFor(g)]))
  assert.deepEqual(classify(again, again.map((g) => carAt(g, linesAgain.get(g.id), undefined, over))), result)
})
