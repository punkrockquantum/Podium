/**
 * The drivable race, without a browser or a server: the circuit, the physics (one pure, fixed-step
 * module), the car each team's tables build, and the race-day rules (the grid, the official view
 * of every car, the checks on a driver's reports, the classification).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import * as C from "../public/js/catalog.js"
import { allBoards, tableResult } from "../public/js/model.js"
import { TRACK, LAP_M, SPACING_M, indexAt, pointAt } from "../public/js/track.js"
import { BASE, DT, RACE_LAPS, RACE_M, GRID_GAP_M, SAMPLE_S, carSetup, createCar, step, autopilot, perfect, simulate, distanceAt, timeAt, brakeCue, lapInfo, topSpeed } from "../public/js/physics.js"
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

test("the physics is one fixed-step, deterministic simulation: a lap completes, and a race is three laps in about 90 to 120 seconds", () => {
  assert.equal(DT, 1 / 60)
  assert.equal(RACE_LAPS, 3)
  assert.equal(RACE_M, 3 * LAP_M)
  assert.deepEqual(simulate(carSetup()), standardRun, "the same car gives the same race, sample for sample")
  assert.ok(standardRun.finishT > 90 && standardRun.finishT < 120, `the standard car's race lasts ${standardRun.finishT.toFixed(1)} s`)
  assert.equal(standardRun.offs, 0, "the autopilot never runs wide")
  assert.equal(standardRun.samples[0], -GRID_GAP_M, "pole starts one slot behind the line")
  assert.equal(standardRun.samples.at(-1), RACE_M)
  assert.ok(standardRun.samples.every((d, i) => i === 0 || d >= standardRun.samples[i - 1]), "a car only goes forward")
  const lapTimes = [1, 2, 3].map((lap) => timeAt(standardRun, lap * LAP_M))
  assert.ok(lapTimes[0] > 30 && lapTimes[0] < 42, `the first lap takes ${lapTimes[0].toFixed(1)} s`)
  assert.ok(Math.abs(lapTimes[2] - standardRun.finishT) < 0.01, "three laps are the race")
  assert.ok(lapTimes[2] - lapTimes[1] > lapTimes[1] - lapTimes[0] - 2.5, "laps are of similar length")

  /* A timeline answers "where at t" and "when at d", and the two agree. */
  assert.equal(distanceAt(standardRun, -3), -GRID_GAP_M, "before lights out the car waits on its slot")
  assert.equal(distanceAt(standardRun, standardRun.finishT + 5), RACE_M)
  for (const t of [1, 7.3, 40, 77.77, standardRun.finishT - 0.1]) assert.ok(Math.abs(timeAt(standardRun, distanceAt(standardRun, t)) - t) < 0.02, `time and distance agree at ${t} s`)
  assert.deepEqual(lapInfo(-5), { lap: 1, of: 3, share: 0 })
  assert.equal(lapInfo(LAP_M * 1.5).lap, 2)
  assert.equal(lapInfo(RACE_M + 10).lap, 3)

  /* Stepping a car by hand is the same simulation. */
  const car = createCar({ slot: 1 })
  for (let i = 0; i < 600; i++) step(car, standard, autopilot(car, standard))
  assert.ok(Math.abs(car.dist - distanceAt(standardRun, 10)) < 0.01, "ten seconds of steps match the timeline")
  assert.ok(Math.abs(car.t - 10) < 1e-9)
  const idle = createCar({ slot: 3, hold: 1.5 })
  for (let i = 0; i < 60; i++) step(idle, standard, true)
  assert.equal(idle.dist, -3 * GRID_GAP_M, "a car held by a start penalty does not move, whatever the driver does")
  for (let i = 0; i < 60; i++) step(idle, standard, true)
  assert.ok(idle.dist > -3 * GRID_GAP_M && idle.v > 3, "and goes once the hold is over")
  const parked = createCar()
  for (let i = 0; i < 300; i++) step(parked, standard, false)
  assert.deepEqual([parked.dist, parked.v], [-GRID_GAP_M, 0], "releasing is braking: a car nobody accelerates stays where it is")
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
    assert.equal(up.offs + down.offs, 0)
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
  const lapTime = (run, lap) => timeAt(run, lap * LAP_M) - timeAt(run, (lap - 1) * LAP_M)
  const steady = simulate(carSetup({ consistency: 1.06 }))
  assert.ok(lapTime(standardRun, 3) - lapTime(standardRun, 2) > 0.25, "the standard car fades each lap")
  assert.ok(Math.abs(lapTime(steady, 3) - lapTime(steady, 2)) < 0.05, "a consistent car keeps its pace")
  assert.equal(topSpeed({ power: 1 }), BASE.vmax)
  assert.ok(topSpeed({ power: 1.06 }) > BASE.vmax)
})

test("overspeeding a corner costs time: the car runs wide, scrubs speed and is slow away; braking on the cue is the fast way round", () => {
  const flat = simulate(standard, { control: () => true })
  assert.ok(flat.offs > 20, `a driver who never lifts runs wide ${flat.offs} times`)
  assert.ok(faster(flat) < -3, `and is ${(-faster(flat)).toFixed(1)}% slower than the autopilot`)
  const ideal = simulate(standard, { control: perfect })
  assert.equal(ideal.offs, 0)
  assert.ok(faster(ideal) > 2 && faster(ideal) < 6, `a perfect driver beats the autopilot by ${faster(ideal).toFixed(1)}%: competent, and beatable`)
  /* Braking a quarter of a second after the right moment at every corner is slower than braking on it. */
  const late = simulate(standard, { control: (car, setup) => { const ahead = { ...car, dist: car.dist - car.v * 0.25 }; return perfect(ahead, setup) } })
  assert.ok(late.offs > 5 && late.finishT > ideal.finishT + 1, `braking late: ${late.offs} times wide, ${(late.finishT - ideal.finishT).toFixed(1)} s lost`)
  const cautious = simulate(standard, { control: (car, setup) => autopilot(car, setup, { margin: 0.6, care: 0.9 }) })
  assert.ok(cautious.finishT > standardRun.finishT + 5, "braking far too early is slow too")

  /* One corner, step by step: too fast in, wide, slower than the corner allows, and weak on the way out. */
  const car = createCar()
  const slowest = [...standard.limits[0]].indexOf(Math.min(...standard.limits[0]))
  car.dist = slowest * TRACK.ds
  car.v = standard.limits[0][slowest] * 1.6
  step(car, standard, true)
  assert.equal(car.wide, true)
  assert.equal(car.offs, 1)
  let steps = 0
  while (car.wide && steps++ < 600) step(car, standard, true)
  assert.ok(steps > 3 && steps < 200, "the driver is a passenger until the car has scrubbed its speed")
  assert.ok(car.v < standard.limits[0][slowest] * 1.6 * 0.8 && car.v <= standard.limits[0][indexAt(car.dist)] * BASE.overspeed, `it comes out slower than the corner would have allowed (${car.v.toFixed(1)} m/s)`)
  assert.ok(car.recover > 0, "and is slow to pick up again")
})

test("the braking cue: lift on it and the lap is clean; a strong pit wall shows it early, a weak one late or not at all", () => {
  const obey = (car, setup) => !brakeCue(car, setup)?.lift
  const onCue = simulate(standard, { control: obey })
  assert.equal(onCue.offs, 0, "a driver who lifts exactly on the cue never runs wide")
  assert.ok(onCue.finishT < standardRun.finishT, "and beats the autopilot")
  const strong = carSetup({ pitwall: 1.06 })
  const weak = carSetup({ pitwall: 0.97 })
  assert.ok(strong.cueLeadS > standard.cueLeadS && standard.cueLeadS > weak.cueLeadS, "the better the pit wall, the earlier the cue shows")
  assert.deepEqual([standard.cueLateS, strong.cueLateS, standard.cueDrops, strong.cueDrops], [0, 0, false, false])
  assert.ok(weak.cueLateS > 0.1 && weak.cueDrops, "a weak pit wall is late, and misses corners")
  const blind = simulate(weak, { control: obey })
  assert.ok(blind.offs > 10 && blind.finishT > onCue.finishT + 5, `trusting a weak pit wall: ${blind.offs} times wide, ${(blind.finishT - onCue.finishT).toFixed(1)} s slower`)
  assert.ok(strong.margin < standard.margin && standard.margin < weak.margin, "the autopilot, which drives to the cue, brakes earlier the weaker the pit wall")

  /* Down the back straight at full speed: nothing, then a countdown, then LIFT, with the corner's speed. */
  const BACK_STRAIGHT = 0.53 * LAP_M
  const car = createCar()
  car.dist = BACK_STRAIGHT
  car.v = standard.vmax * 0.98
  assert.equal(brakeCue(car, standard), null, "nothing to brake for yet")
  const seen = []
  for (let i = 0; i < 400 && seen.at(-1)?.lift !== true; i++) {
    step(car, standard, true)
    const cue = brakeCue(car, standard)
    if (cue) seen.push(cue)
  }
  assert.ok(seen.length > 5 && seen[0].inS > 0.3 && seen[0].inS <= standard.cueLeadS + 0.05, `the cue first shows ${seen[0].inS.toFixed(2)} s ahead`)
  assert.ok(seen.every((c, i) => i === 0 || c.inS <= seen[i - 1].inS + 0.05), "and counts down")
  assert.equal(seen.at(-1).lift, true)
  assert.ok(seen.at(-1).target < car.v * 0.8, "to a corner much slower than the straight")
  const sooner = createCar()
  sooner.dist = BACK_STRAIGHT
  sooner.v = standard.vmax * 0.98
  let first = null
  let at = 0
  for (let i = 0; i < 400 && !first; i++) { step(sooner, strong, true); first = brakeCue(sooner, strong); at = sooner.dist }
  assert.ok(first.inS > seen[0].inS, "a strong pit wall gives more warning of the same corner")
  assert.ok(at > BACK_STRAIGHT && at < car.dist, "by showing it further up the straight")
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
  const setup = carSetup(g.car)
  /* A perfect driver, reporting four times a second, is never refused: the ceiling leaves room for the best a human could do. */
  const car = createCar({ slot: g.slot })
  let last = null
  let reports = 0
  while (!car.finished) {
    step(car, setup, perfect(car, setup))
    if (Math.round(car.t / DT) % 15 === 0 || car.finished) {
      const report = { d: car.dist, v: car.v, ft: car.finishT }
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
