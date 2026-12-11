/**
 * The driver's page at any frame rate, without a browser. The page brings its car up to a clock in
 * fixed steps (keepUp), measures contact against cars that have moved on since they were last
 * placed (contactWith) and reads the game's clock through late answers (clockSync). Here that loop
 * is driven with regular frames (60, 20 and 6 a second) and with irregular, long and dropped ones,
 * and the car must be the same car: the same road covered in the same time, a crash that lasts as
 * long, the same finishing time, reports the officials accept, and never the autopilot's hands
 * because the page was slow.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { LAP_M } from "../public/js/track.js"
import { BASE, DT, ASLEEP_S, RACE_M, GRID_GAP_M, carSetup, createCar, step, autopilot, perfect, keepUp, contactWith } from "../public/js/physics.js"
import { timelineFor, reportProblem, clockSync } from "../public/js/raceday.js"

const standard = carSetup()
const hands = (throttle = 0, brake = 0, steer = 0, assist = 0.6) => ({ throttle, brake, steer, assist })
const GO = hands(1)
const IDLE = hands()

/** Frame times (seconds from 0): `fps` frames a second, evenly. */
const regular = (fps, seconds) => Array.from({ length: Math.floor(seconds * fps) }, (_, i) => (i + 1) / fps)
/** Irregular frames: each between `lo` and `hi` seconds after the one before, the same every run. */
function ragged(seconds, lo, hi, seed = 7) {
  const frames = []
  let x = seed
  for (let t = 0; t < seconds; ) {
    x = (x * 1103515245 + 12345) % 2147483648
    t += lo + (hi - lo) * (x / 2147483648)
    frames.push(t)
  }
  return frames
}
/** Sixty frames a second, with one frame every second that takes `long` seconds: a busy phone dropping frames. */
function dropping(seconds, long) {
  const frames = []
  for (let t = 0; t < seconds; ) {
    t += frames.length % 60 === 59 ? long : 1 / 60
    frames.push(t)
  }
  return frames
}
const SCHEDULES = (seconds) => [
  ["60 frames a second", regular(60, seconds)],
  ["20 frames a second", regular(20, seconds)],
  ["6 frames a second", regular(6, seconds)],
  ["irregular frames, 8 to 400 ms apart", ragged(seconds, 0.008, 0.4)],
  ["60 frames a second with a 0.7 s frame every second", dropping(seconds, 0.7)],
  ["irregular frames, up to 0.95 s apart", ragged(seconds, 0.03, 0.95, 11)],
]
const longest = (frames) => Math.max(...frames.map((f, i) => f - (frames[i - 1] ?? 0)))
/** The car after every step with the same hands, with no page at all: what every page must show. */
function reference(seconds, input, setup = standard) {
  const car = createCar({ slot: 1 })
  const states = [{ ...car }]
  for (let i = 0; i < Math.ceil(seconds / DT) + 2; i++) states.push({ ...step(car, setup, typeof input === "function" ? input(car, setup) : input) })
  return states
}
const same = (car, ref) => car.dist === ref.dist && car.lat === ref.lat && car.v === ref.v && car.crash === ref.crash && car.crashes === ref.crashes

/**
 * Practice, as the page runs it: every frame adds the time that frame took to the practice clock
 * (a page that slept counts ASLEEP_S, no more) and the car is brought up to it. Calls `seen(T, car)`
 * after every frame.
 */
function practise(frames, input, seen) {
  const car = createCar({ slot: 1 })
  let clock = 0
  let last = 0
  const one = () => {
    step(car, standard, input)
    if (car.dist >= LAP_M) car.dist -= LAP_M
  }
  for (const T of frames) {
    clock += Math.min(ASLEEP_S, T - last)
    last = T
    keepUp(car, clock, one)
    seen(T, car)
  }
  return car
}

test("practice keeps time with the wall clock at any frame rate: the same road in the same time, and a crash that lasts as long", () => {
  /* Flat out from a standstill and never lifting: up the road, into the barrier at the first corner, three seconds stopped, and away again. */
  const ref = reference(13, GO)
  const crashedAt = ref.findIndex((s) => s.crash > 0) * DT
  const awayAt = ref.findIndex((s, i) => i * DT > crashedAt && s.crash === 0) * DT
  assert.ok(crashedAt > 3 && crashedAt < 6 && Math.abs(awayAt - crashedAt - BASE.crashS) < 2 * DT, `the run has a crash in it, ${crashedAt.toFixed(2)} s in, that lasts ${BASE.crashS} s`)
  for (const [name, frames] of SCHEDULES(12)) {
    let sawCrash = null
    let sawAway = null
    practise(frames, GO, (T, car) => {
      assert.ok(car.t > T - DT - 1e-9 && car.t <= T + 1e-9, `${name}: at ${T.toFixed(3)} s the car's clock reads ${car.t.toFixed(3)} s`)
      assert.ok(same(car, ref[Math.round(car.t / DT)]), `${name}: at ${T.toFixed(3)} s the car is where ${Math.round(car.t / DT)} steps put it, to the last digit`)
      if (car.crash > 0 && sawCrash === null) sawCrash = T
      if (car.crash === 0 && sawCrash !== null && sawAway === null) sawAway = T
    })
    /* On the screen: the crash shows in the frame after it happens, and is over in the frame after three seconds have passed. */
    const slack = longest(frames) + DT
    assert.ok(sawCrash > crashedAt - 1e-6 && sawCrash <= crashedAt + slack, `${name}: the crash shows at ${sawCrash.toFixed(2)} s (it happens at ${crashedAt.toFixed(2)} s)`)
    assert.ok(sawAway > awayAt - 1e-6 && sawAway <= awayAt + slack, `${name}: and is over at ${sawAway.toFixed(2)} s (${awayAt.toFixed(2)} s)`)
  }
  /* Twenty frames a second against sixty, at the same moments on the wall clock: the same distance, exactly. */
  const at = (frames) => {
    const seen = new Map()
    practise(frames, GO, (T, car) => { if (Math.abs(T * 2 - Math.round(T * 2)) < 1e-9) seen.set(Math.round(T * 2) / 2, car.dist) })
    return seen
  }
  const [sixty, twenty] = [at(regular(60, 12)), at(regular(20, 12))]
  assert.equal(sixty.size, 24)
  for (const [T, dist] of sixty) assert.ok(Math.abs(twenty.get(T) - dist) <= 90 * DT, `${T} s in: ${twenty.get(T).toFixed(2)} m at 20 frames a second, ${dist.toFixed(2)} m at 60`)

  /* A page that slept (a hidden tab, a locked phone) does not drive on blind: practice picks up where it stopped, a second on. */
  const before = practise(regular(60, 2), GO, () => {})
  const after = practise([...regular(60, 2), 32], GO, () => {})
  assert.ok(Math.abs(after.t - before.t - ASLEEP_S) < 2 * DT, `thirty seconds asleep moved the practice clock on ${(after.t - before.t).toFixed(2)} s`)
})

/**
 * The race, as the page runs it: every frame brings the car up to the race clock; the driver's
 * hands (`input`, a function of the car or one set of hands) make the steps, except across a gap
 * the page slept through, which the autopilot covers. Returns the car and how many steps the
 * autopilot made; calls `seen(T, car)` after every frame.
 */
function race(frames, input, { setup = standard, slot = 1, seen = () => {} } = {}) {
  const car = createCar({ slot })
  let covered = 0
  const one = (asleep) => {
    if (asleep) covered += 1
    step(car, setup, asleep ? autopilot(car, setup) : typeof input === "function" ? input(car, setup) : input)
  }
  for (const T of frames) {
    keepUp(car, T, one)
    seen(T, car)
    if (car.finished) break
  }
  return { car, covered }
}

test("the race at any frame rate: the car keeps the race clock, a slow page is never handed to the autopilot, and only a page that slept is", () => {
  /* A driver who lets the field go: nothing for three seconds after lights out, then flat out. */
  const waitThenGo = (car) => (car.t < 3 ? IDLE : GO)
  const ref = reference(13, waitThenGo)
  for (const [name, frames] of SCHEDULES(12)) {
    const { covered } = race(frames, waitThenGo, {
      seen: (T, car) => {
        assert.ok(car.t > T - DT - 1e-9 && car.t <= T + 1e-9, `${name}: at ${T.toFixed(3)} s the car's clock reads ${car.t.toFixed(3)} s`)
        assert.ok(same(car, ref[Math.round(car.t / DT)]), `${name}: at ${T.toFixed(3)} s the car is where the driver's hands put it`)
        if (T <= 3) assert.equal(car.dist, -GRID_GAP_M, `${name}: the car stands on its grid slot until the driver goes`)
      },
    })
    assert.equal(covered, 0, `${name}: every step was the driver's`)
  }
  /* The page sleeps for five seconds on the grid, hands off: the autopilot has the car for all but the last second of it. */
  const { car, covered } = race([...regular(60, 1), 6], IDLE)
  assert.ok(Math.abs(covered - (5 - ASLEEP_S) / DT) <= 2, `the autopilot made ${covered} steps`)
  assert.ok(car.dist > -GRID_GAP_M + 20 && car.t > 6 - DT - 1e-9, `and drove the car ${(car.dist + GRID_GAP_M).toFixed(0)} m up the road, to the clock`)
  /* A frame of just under ASLEEP_S is a slow page, not a sleeping one. */
  assert.equal(race([...regular(60, 1), 1 + ASLEEP_S - 0.05], IDLE).covered, 0)
  assert.ok(ASLEEP_S >= 1, "a dropped frame, however bad, is not a sleeping page")
})

test("a whole race driven at any frame rate finishes in the same time, and every report the page sends is accepted by the officials", () => {
  const g = { id: "t1", name: "A", color: "#fff", slot: 2, seconds: 0.3, points: 25, done: 1, car: { aero: 1.04, power: 1, consistency: 1, pitwall: 1 }, hold: 0 }
  const line = timelineFor(g)
  /* Two drivers: the best anyone could do in this car (the nearest to the officials' ceiling), and one who drives like the autopilot. */
  for (const [driver, setup, control] of [["a perfect driver", carSetup(g.car, { share: 1 }), perfect], ["a steady driver", carSetup(g.car), autopilot]]) {
    const times = new Set()
    for (const [name, frames] of SCHEDULES(130)) {
      /* The page reports at most four times a second, from a frame; the answer reaches the officials a moment later, or, from a slow page on a slow link, most of a second later. */
      for (const late of [0.02, 0.9]) {
        let last = null
        let sent = -Infinity
        let reported = -Infinity
        let reports = 0
        const { car, covered } = race(frames, control, {
          setup,
          slot: g.slot,
          seen: (T, c) => {
            if (T < 0.25 || (T - sent < 0.25 && !c.finished)) return
            sent = T
            reported = Math.max(reported, c.dist)
            const report = { d: Math.round(reported * 10) / 10, v: Math.round(Math.max(0, c.v) * 10) / 10, ft: c.finishT, l: Math.round(c.lat * 10) / 10, x: c.crash > 0 ? 1 : 0 }
            assert.equal(reportProblem(g, line, last, report, T + late), null, `${driver}, ${name}: the report at ${T.toFixed(2)} s, heard ${late} s later`)
            last = report
            reports += 1
          },
        })
        assert.ok(car.finished && covered === 0 && reports > 100, `${driver}, ${name}: finished, on the driver's hands all the way, ${reports} reports`)
        assert.equal(car.dist >= RACE_M, true)
        times.add(car.finishT)
      }
    }
    assert.equal(times.size, 1, `${driver}: one finishing time whatever the frame rate (${[...times].map((t) => t.toFixed(3)).join(", ")} s)`)
  }
})

test("contact at any frame rate: the car catches the car ahead at the same moment, because the cars it measures against have moved on since the last frame", () => {
  /* On the back straight, well into the race: a car 40 m up the road doing 42 m/s, and this one flat out from 50. */
  const START = 0.53 * LAP_M
  const AHEAD_V = 42
  const from = 10
  /** The driver's page: its car stepped to the clock, contact after every step, and the field placed again when the frame is drawn. `moved` false leaves the other car where the last frame put it. */
  function meet(frames, moved = true) {
    const car = Object.assign(createCar({ slot: 1 }), { dist: START, v: 50, t: from })
    const other = { id: "n1", me: false, d: START + 40, lat: car.lat, v: AHEAD_V, crashed: false, f: null }
    const field = [{ id: "t1", me: true, d: car.dist, lat: car.lat, v: car.v, crashed: false, f: null }, other]
    let placedAt = from
    let met = null
    const one = () => {
      step(car, standard, GO)
      const hit = contactWith(car, field, moved ? car.t - placedAt : 0)
      if (hit && met === null) met = { t: car.t, hit, gap: START + 40 + AHEAD_V * (car.t - from) - car.dist }
    }
    for (const T of frames) {
      keepUp(car, from + T, one)
      other.d = START + 40 + AHEAD_V * T
      placedAt = from + T
      if (met) break
    }
    return met
  }
  const sixty = meet(regular(60, 8))
  assert.ok(sixty && sixty.hit >= 1, "flat out behind a slower car is contact")
  for (const [name, frames] of SCHEDULES(8)) {
    const met = meet(frames)
    assert.ok(met && met.hit === sixty.hit && Math.abs(met.t - sixty.t) <= DT + 1e-9, `${name}: contact ${met?.t.toFixed(3)} s in (${sixty.t.toFixed(3)} s at 60 frames a second)`)
  }
  /* Measured against where the last frame left the other car, a slow page would have met it early, with clear road still between them. */
  const stale = meet(regular(6, 8), false)
  assert.ok(stale.t < sixty.t - 0.1 && stale.gap > BASE.carLength + 1, `left where it was drawn, the car ahead is hit ${(sixty.t - stale.t).toFixed(2)} s early, from ${stale.gap.toFixed(1)} m back`)
  /* A field that was placed before the page slept says nothing about where anyone is. */
  const car = Object.assign(createCar({ slot: 1 }), { dist: START, v: 60, t: from })
  const inTheWay = [{ me: false, d: START + 2, lat: car.lat, v: 0, crashed: false, f: null }]
  assert.equal(contactWith(car, inTheWay, ASLEEP_S + 0.5), 0)
  assert.equal(car.crashes, 0)
  assert.equal(contactWith(car, inTheWay, 0), 2, "placed just now, it is a crash")
})

test("the game's clock on a slow device: a late answer never sets it back, and a clock that really changed is followed", () => {
  /* What a page drawing twenty frames a second measured, answer by answer: the game's time less its own, in ms. The nearest to the truth is the least late. */
  const measured = [-142, -100, -142, -138, -156, -144, -137, -95, -152, -200, -243, -248, -235, -225, -221, -201, -189, -178]
  const sync = clockSync()
  const read = measured.map((sample) => sync(sample))
  assert.equal(read[0], -142, "the first answer is all there is")
  assert.equal(read[1], -100)
  for (let i = 2; i < 7; i++) assert.equal(read[i], -100, "later, later-handled answers do not set the clock back")
  assert.equal(read[7], -95, "a prompter answer moves it on")
  for (let i = 8; i < 15; i++) assert.equal(read[i], -95)
  const swing = (list) => Math.max(...list.slice(1).map((x, i) => Math.abs(x - list[i])))
  assert.ok(swing(measured) > 40 && swing(read.slice(1, 15)) <= 5, `the clock the car is stepped to moves ${swing(read.slice(1, 15))} ms at most between answers, not ${swing(measured)}`)
  /* The device's clock is set forward by two seconds: every answer says so, and after `keep` of them the page believes it. */
  const set = clockSync(4)
  for (const sample of [50, 48, 51, 49]) set(sample)
  assert.deepEqual([-1950, -1951, -1949].map((sample) => set(sample)), [51, 51, 49], "not at once")
  assert.equal(set(-1952), -1949, "but within the window")
  assert.equal(set(NaN), -1949, "and an answer without a time changes nothing")
  assert.equal(clockSync()(undefined), 0)
})

test("the driver's page steps its car through keepUp, in practice and in the race, and caps a frame only at a sleeping page", async () => {
  const source = await readFile(new URL("../public/js/drive.js", import.meta.url), "utf8")
  assert.match(source, /keepUp\(mine, practiceT, practiceStep\)/, "practice")
  assert.match(source, /keepUp\(mine, t, driveStep\)/, "the race")
  assert.match(source, /const elapsed = Math\.min\(ASLEEP_S, Math\.max\(0, \(stamp - lastFrame\) \/ 1000\)\)/, "a frame counts for as long as it took")
  assert.equal((source.match(/\bstep\(/g) || []).length, 1, "and nothing else steps the car")
  assert.match(source, /contactWith\(mine, field, mine\.t - fieldT\)/, "contact allows for the time since the field was placed")
  assert.equal((source.match(/offset = /g) || []).length, 3, "the clock is set in three places:")
  assert.equal((source.match(/offset = sync\(/g) || []).length, 2, "at its declaration, and through clockSync from every answer")
})
