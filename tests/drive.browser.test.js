/**
 * Driving, in a real (headless) Chrome: the arrow keys with real key events at a keyboard's
 * viewport (accelerate, steer both ways, brake, reverse, a barrier crash and the recovery, the page
 * never scrolling), and two thumbs at a phone's with synthetic multi-touch (steer while
 * accelerating, in portrait and in landscape). Then a race: two teams and ten computer cars, each
 * team's car driven on the keys at a laptop of its own, one into the back of the other, to the
 * flag: every car on the circuit and in the tower, the podium and the readouts the teams' own. Skipped when Chrome is not installed (set PODIUM_CHROME to point
 * at one).
 *
 * Nothing here sleeps for a while and then expects the car to have got somewhere: how far a car
 * gets in so many milliseconds of a test depends on how busy the machine is. Each step waits for
 * the car to be where it should be, however long that takes (within a generous limit), and reads
 * it at that moment; a moment that passes (a crash lasts three seconds) is noted by the page
 * itself. And whatever becomes of one test, the next finds the driving seat free.
 */
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp, DEFAULT_PINS } from "../server.mjs"
import { TEAM_COLORS } from "../public/js/catalog.js"
import { ROAD_HALF_M, WALL_M } from "../public/js/track.js"
import { BASE } from "../public/js/physics.js"
import { findChrome, launchChrome, PATIENCE } from "./helpers/chrome.js"
import { pick } from "./routes.js"

const skip = findChrome() ? false : "Chrome is not installed (set PODIUM_CHROME)"
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const text = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent || ""`)
const count = (page, selector) => page.evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
/** Where the page says its car is, as `c`: distance, lateral position, speed, crashes and times off the road so far, touches, the surface under it, and the car's own clock (seconds). */
const CAR = `const d = document.getElementById("driveView")?.dataset || {}; const c = { dist: Number(d.dist), lat: Number(d.lat), speed: Number(d.speed), crashes: Number(d.crashes), offs: Number(d.offs), touches: Number(d.touches), surface: Number(d.surface), clock: Number(d.clock) }`
const car = (page) => page.evaluate(`(() => { ${CAR}; return c })()`)
/** What the pit wall's cue says, and the speed on the screen. */
const CUE = `{ word: document.getElementById("cueWord").textContent, sub: document.getElementById("cueSub").textContent, crash: document.getElementById("cue").classList.contains("crash"), speed: document.getElementById("hudSpeed").textContent }`
const box = (page, id) => page.evaluate(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } })()`)

/** Wait until the page's car satisfies `test` (JavaScript over `c`, see CAR), and give the car back as it was at that moment. */
async function carWhen(page, test, label, ms = 10_000) {
  const until = Date.now() + ms * PATIENCE
  for (;;) {
    const c = await page.evaluate(`(() => { ${CAR}; return (${test}) ? c : null })()`)
    if (c) return c
    if (Date.now() >= until) throw new Error(`timed out waiting for ${label}: the car is ${JSON.stringify(await car(page))}`)
    await sleep(40)
  }
}

/**
 * Keep the car rolling until it is where `there(c)` says, with the key `hold` held down all the
 * while (a steering key, or none), and give the car back as it was at that moment. Rolling is a
 * touch of `go` whenever the car has nearly stopped: slow enough for any corner on the lap, so
 * the car is never in trouble while the test looks at it.
 */
async function roll(page, there, label, { hold = null, go = "ArrowUp" } = {}) {
  const until = Date.now() + 20_000 * PATIENCE
  let going = false
  if (hold) await page.keyDown(hold)
  try {
    for (;;) {
      const c = await car(page)
      if (there(c)) return c
      if (Date.now() >= until) throw new Error(`timed out waiting for ${label}: the car is ${JSON.stringify(c)}`)
      if (!going && c.speed < 8) {
        await page.keyDown(go)
        going = true
      } else if (going && c.speed > 14) {
        await page.keyUp(go)
        going = false
      }
      await sleep(30)
    }
  } finally {
    if (hold) await page.keyUp(hold)
    if (going) await page.keyUp(go)
  }
}

/**
 * Have the page itself note something the first time a condition holds, so that a moment that
 * passes is not missed by a test that was kept waiting. `condition` and `note` are JavaScript in
 * the page, with the car as `c`. Returns a function that waits for the note and gives it back.
 */
async function witness(page, name, condition, note) {
  const key = JSON.stringify(`__${name}`)
  await page.evaluate(`(() => { const timer = setInterval(() => { ${CAR}; if (!(${condition})) return; window[${key}] = ${note}; clearInterval(timer) }, 40); return true })()`)
  return async (label, ms = 30_000) => {
    await page.waitFor(`window[${key}]`, ms, label)
    return page.evaluate(`window[${key}]`)
  }
}

let server
let base
let dir
let teamId
let app

before(async () => {
  if (skip) return
  dir = await mkdtemp(join(tmpdir(), "podium-drive-"))
  app = createApp({ dataDir: dir, env: {} })
  server = createServer(app.handle)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${server.address().port}`
  const post = async (path, body) => (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()
  teamId = (await post("/api/teams", { name: "Ru-La-La" })).team.id
  for (const [key, value] of Object.entries(pick("compute"))) await post(`/api/teams/${teamId}/choices`, { station: "compute", choices: { [key]: value } })
})

after(async () => {
  if (skip) return
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
})

/** Open the driver's page for a team (the first, unless told otherwise) and take the wheel: the waiting screen, with Practise on it. */
async function practise(browser, size, team = teamId) {
  const page = await browser.page(size)
  await page.goto(`${base}/drive.html?team=${team}`)
  await page.waitFor(`document.getElementById("claimSeat") || document.getElementById("practise")`, 8000, "the driver's lobby")
  if (await count(page, "#claimSeat")) await page.click("#claimSeat")
  await page.waitFor(`document.getElementById("practise")`, 8000, "the seat")
  return page
}
/** Onto the road: Practise, the driving view in front, and the car on its grid slot. */
async function onTheRoad(page, label = "the driving view") {
  await page.click("#practise")
  await page.waitFor(`!document.getElementById("driveView").classList.contains("hidden")`, 5000, label)
  await page.front()
  return carWhen(page, "c.clock >= 0 && c.speed === 0", "the car on the road, standing")
}
const giveUpSeat = (page) => page.evaluate(`fetch("/api/teams/${teamId}/seat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "release", token: Object.entries(localStorage).find(([k]) => k.startsWith("podium-seat"))?.[1] }) }).then(() => true)`)
/** Whatever became of a test, the next one finds the seat free: the host frees it (the PIN is read from the server's defaults, never written here). */
const freeSeat = () => fetch(`${base}/api/host/seat`, { method: "POST", headers: { "content-type": "application/json", "x-pin": DEFAULT_PINS.host }, body: JSON.stringify({ team: teamId }) }).catch(() => {})

test("on a keyboard: the arrow keys really drive the car (accelerate, steer both ways, brake, reverse), the page never scrolls, and a barrier at speed is a crash the car recovers from", { skip, timeout: 600_000 }, async () => {
  const chrome = await launchChrome({ width: 1280, height: 800 })
  try {
    const page = await practise(chrome, { width: 1280, height: 800 })
    /* The waiting screen draws the controls for this device: the arrow keys. */
    assert.equal(await count(page, "#controlsKeys .controls-keys .keycap"), 4, "the four arrow keys, drawn")
    assert.equal(await count(page, "#controlsTouch"), 0)
    assert.ok((await text(page, "#controlsKeys")).includes("W A S D do the same, and Space accelerates."))
    assert.equal(await count(page, "#driveLobby svg.f1-car polygon") > 15, true, "the team's car is the new drawing: wings, body, cockpit and all")
    const start = await onTheRoad(page)
    assert.equal(await page.evaluate(`getComputedStyle(document.getElementById("padSteer")).display`), "none", "no thumb pads on a keyboard")
    assert.equal(start.crashes, 0)

    /* Up accelerates, and with no steering the car holds its place across the road. */
    await page.keyDown("ArrowUp")
    const moving = await carWhen(page, "c.speed > 25", "Up to accelerate")
    await page.keyUp("ArrowUp")
    assert.ok(moving.dist > start.dist + 5, "the car is moving up the road")
    assert.ok(Math.abs(moving.lat - start.lat) < 0.2, "straight up it, where it started across it")
    /* Right steers right, for as long as it is held. */
    const right = await roll(page, (c) => c.lat < moving.lat - 1, "Right to steer right", { hold: "ArrowRight" })
    /* Let go and the car runs on parallel to the road: once the wheel is straight again, it holds its place for as far as it is watched. */
    const straight = await roll(page, (c) => c.dist > right.dist + 12, "the wheel to come back to the middle")
    assert.ok(straight.lat < moving.lat - 1, `Right moved the car ${(moving.lat - straight.lat).toFixed(2)} m to the right`)
    const held = await roll(page, (c) => c.dist > straight.dist + 25, "the car to run on with no steering")
    assert.ok(Math.abs(held.lat - straight.lat) < 0.5, `with no steering it holds its place across the road (${straight.lat} m, then ${held.lat} m, 25 m on)`)
    /* Left steers left. */
    const left = await roll(page, (c) => c.lat > held.lat + 1, "Left to steer left", { hold: "ArrowLeft" })
    assert.ok(left.lat > held.lat + 1, `Left moved it ${(left.lat - held.lat).toFixed(2)} m back to the left`)
    assert.ok(Math.abs(left.lat) < ROAD_HALF_M && left.surface === 0, "still on the tarmac")
    /* Down brakes to a standstill, and held from there backs the car up. */
    await page.keyDown("ArrowUp")
    await carWhen(page, "c.speed > 20", "speed to brake from")
    await page.keyUp("ArrowUp")
    await page.keyDown("ArrowDown")
    const stopped = await carWhen(page, "c.speed <= 0", "Down to brake")
    await carWhen(page, `c.speed < -2 && c.dist < ${stopped.dist - 1}`, "Down, held from a standstill, to back the car up")
    await page.keyUp("ArrowDown")
    /* W, A, S and D do the same, and Space accelerates. */
    await page.keyDown("KeyW")
    await carWhen(page, "c.speed > 10", "W to accelerate")
    await page.keyUp("KeyW")
    await page.keyDown("KeyS")
    await carWhen(page, "c.speed < -1", "S to brake, and to back up")
    await page.keyUp("KeyS")
    await page.keyDown("Space")
    const onSpace = await carWhen(page, "c.speed > 10", "Space still accelerates")
    await page.keyUp("Space")
    const afterD = await roll(page, (c) => c.lat < onSpace.lat - 0.4, "D to steer right", { hold: "KeyD", go: "Space" })
    await roll(page, (c) => c.lat > afterD.lat + 0.4, "A to steer left", { hold: "KeyA", go: "Space" })
    /* None of that scrolled the page: the arrow keys and Space belong to the car. */
    assert.deepEqual(await page.evaluate(`[window.scrollX, window.scrollY, document.scrollingElement.scrollTop, getComputedStyle(document.body).position]`), [0, 0, 0, "fixed"])

    /* Force a crash: flat out and never lifting. The car reaches the next corner far too fast for it, slides wide over the kerb and the run-off strip, and hits the barrier at speed. */
    const { crashes } = await car(page)
    const crashSeen = await witness(page, "crash", `c.crashes > ${crashes}`, `{ car: c, cue: ${CUE} }`)
    const awaySeen = await witness(page, "away", `c.crashes > ${crashes} && c.speed > 20 && document.getElementById("cueWord").textContent !== "CRASH"`, `{ car: c }`)
    await page.keyDown("ArrowUp")
    const crashed = await crashSeen("the crash")
    assert.equal(crashed.car.crashes, crashes + 1)
    assert.deepEqual([crashed.cue.word, crashed.cue.crash, crashed.cue.speed], ["CRASH", true, "0"], "the screen says CRASH, and the car has stopped")
    assert.match(crashed.cue.sub, /^Back on the track in [123]/)
    assert.ok(Math.abs(crashed.car.lat) > ROAD_HALF_M && Math.abs(crashed.car.lat) <= WALL_M, "it stopped at the barrier")
    /* Three seconds later it is back on the tarmac at that point, and drives on. */
    const back = (await awaySeen("the recovery, and pulling away after the crash")).car
    await page.keyUp("ArrowUp")
    assert.ok(Math.abs(back.lat) < ROAD_HALF_M && back.surface === 0, "back on the tarmac")
    assert.ok(back.dist > crashed.car.dist, "and on its way")
    assert.equal(back.crashes, crashes + 1, "one crash, counted once")
    /* Stop practising: the keys are the page's again. */
    await page.click("#driveExit")
    await page.waitFor(`document.getElementById("practise")`, 5000, "back in the lobby")
    assert.equal(await page.evaluate(`getComputedStyle(document.body).position`), "static")
    assert.deepEqual(page.errors, [], "no JavaScript errors")
    await giveUpSeat(page)
  } finally {
    await chrome.close()
    await freeSeat()
  }
})

test("on a phone: two thumbs really drive the car (steer while accelerating, GO and BRAKE under one thumb), in portrait and in landscape, and nothing scrolls or zooms", { skip, timeout: 600_000 }, async () => {
  const chrome = await launchChrome({ width: 390, height: 844 })
  try {
    const page = await practise(chrome, { width: 390, height: 844, touch: true, scale: 2 })
    /* The waiting screen draws the controls for this device: the thumb pads. */
    assert.equal(await count(page, "#controlsTouch .controls-pad"), 3, "the steering pad, GO and BRAKE, drawn")
    assert.equal(await count(page, "#controlsKeys"), 0)
    assert.ok((await text(page, "#controlsTouch")).includes("One hand?"))
    await onTheRoad(page)
    /* The pads: steering under the left thumb, GO over BRAKE under the right, large, apart, inside the screen. */
    const steer = await box(page, "padSteer")
    const pedals = await box(page, "padPedals")
    const go = await box(page, "padGo")
    const brake = await box(page, "padBrake")
    assert.ok(steer.width >= 150 && steer.height >= 90 && go.height >= 90 && brake.height >= 60 && go.width >= 110, "large targets")
    assert.ok(steer.right < pedals.left && steer.left >= 0 && pedals.right <= 390 && pedals.bottom <= 844 && steer.bottom <= 844, "side by side, inside the screen")
    assert.ok(go.bottom <= brake.top + 1 && steer.x < 195 && go.x > 195, "steering on the left; GO above BRAKE on the right")
    for (const id of ["padSteer", "padPedals", "driveView"]) assert.equal(await page.evaluate(`getComputedStyle(document.getElementById("${id}")).touchAction`), "none")
    const lean = steer.width * 0.1
    const pads = () => page.evaluate(`({ knob: document.getElementById("padKnob").style.transform, go: document.getElementById("padGo").classList.contains("on"), brake: document.getElementById("padBrake").classList.contains("on") })`)

    /* Right thumb on GO. */
    await page.touch("touchStart", [{ x: go.x, y: go.y, id: 1 }])
    const straight = await carWhen(page, "c.speed > 8", "GO to accelerate")
    assert.ok((await pads()).go)
    /* Left thumb down as well, a little to the left on the steering pad: the car moves left while it keeps accelerating. (A little: a thumb held hard over would have the car off the road before a busy machine got round to looking.) */
    await page.touch("touchStart", [{ x: go.x, y: go.y, id: 1 }, { x: steer.x - lean, y: steer.y, id: 2 }])
    const steering = await carWhen(page, `c.lat > ${straight.lat + 0.5}`, "two thumbs: steering left")
    assert.ok(steering.speed > straight.speed, "while still accelerating")
    /* Slide the left thumb to the right of the pad: the car comes back. */
    await page.touch("touchMove", [{ x: go.x, y: go.y, id: 1 }, { x: steer.x + lean, y: steer.y, id: 2 }])
    const returned = await carWhen(page, `c.lat < ${steering.lat - 0.5}`, "sliding the thumb right to steer right")
    assert.match((await pads()).knob, /^translateX\(\d/, "the knob follows the thumb")
    /* Lift both thumbs: the knob springs back, GO goes out, and the car rolls to a stop where it is on the road. */
    await page.touch("touchEnd", [])
    await page.waitFor(`document.getElementById("padKnob").style.transform === "" && !document.getElementById("padGo").classList.contains("on")`, 5000, "the knob to spring back and GO to go out")
    const rolled = await carWhen(page, "c.speed === 0", "the car to roll to a stop with both thumbs lifted")
    assert.ok(rolled.dist > returned.dist && Math.abs(rolled.lat) < ROAD_HALF_M && rolled.crashes === 0, "on the tarmac, further up the road")
    /* The right thumb on GO again, then slid down to BRAKE without lifting: the car stops. */
    await page.touch("touchStart", [{ x: go.x, y: go.y, id: 1 }])
    await page.waitFor(`document.getElementById("padGo").classList.contains("on")`, 5000, "GO under the thumb again")
    await carWhen(page, "c.speed > 5", "GO to get the car moving")
    await page.touch("touchMove", [{ x: brake.x, y: brake.y, id: 1 }])
    await page.waitFor(`document.getElementById("padBrake").classList.contains("on") && !document.getElementById("padGo").classList.contains("on") && Number(document.getElementById("driveView").dataset.speed) <= 0`, 8000, "BRAKE to stop")
    await page.touch("touchEnd", [])
    await page.waitFor(`!document.getElementById("padGo").classList.contains("on") && !document.getElementById("padBrake").classList.contains("on")`, 5000, "both pedals to go out")
    /* A touch anywhere else on the view accelerates too: one hand still gets round. */
    await page.touch("touchStart", [{ x: 195, y: 300, id: 3 }])
    await carWhen(page, "c.speed > 10", "a touch anywhere to accelerate")
    await page.touch("touchEnd", [])
    assert.deepEqual(await page.evaluate(`[window.scrollX, window.scrollY, Math.round((window.visualViewport?.scale || 1) * 100), getComputedStyle(document.body).position]`), [0, 0, 100, "fixed"], "nothing scrolled or zoomed")
    assert.deepEqual(page.errors, [], "no JavaScript errors in portrait")
    await giveUpSeat(page)
    await page.close()

    /* The same phone on its side. */
    const wide = await practise(chrome, { width: 844, height: 390, touch: true, scale: 2 })
    await onTheRoad(wide, "the driving view in landscape")
    const steerW = await box(wide, "padSteer")
    const pedalsW = await box(wide, "padPedals")
    const hudW = await wide.evaluate(`Math.max(...[...document.querySelectorAll(".hud-box")].map((b) => b.getBoundingClientRect().bottom))`)
    assert.ok(steerW.left >= 0 && pedalsW.right <= 844 && steerW.bottom <= 390 && pedalsW.bottom <= 390 && steerW.right < pedalsW.left - 200, "the pads sit in the two bottom corners, the road between them")
    assert.ok(steerW.top > hudW && pedalsW.top > hudW, "clear of the speed, the lap and the position")
    const goW = await box(wide, "padGo")
    const startW = await car(wide)
    await wide.touch("touchStart", [{ x: goW.x, y: goW.y, id: 1 }, { x: steerW.x - steerW.width * 0.1, y: steerW.y, id: 2 }])
    await carWhen(wide, `c.speed > 15 && c.lat > ${startW.lat + 0.5}`, "two thumbs in landscape")
    await wide.touch("touchEnd", [])
    assert.deepEqual(wide.errors, [], "no JavaScript errors in landscape")
    await giveUpSeat(wide)
  } finally {
    await chrome.close()
    await freeSeat()
  }
})

test("a race with two teams and ten computer cars, both teams' cars driven on the keys: every car on the circuit and in the timing tower, a crash into the back of a standing car, the podium, the points and the readouts for the teams only", { skip, timeout: 900_000 }, async () => {
  const post = async (path, body, pin) => {
    const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(pin ? { "x-pin": pin } : {}) }, body: JSON.stringify(body) })
    return { status: res.status, json: await res.json() }
  }
  const stateNow = async () => (await (await fetch(`${base}/api/state`)).json())
  const liveNow = async () => (await (await fetch(`${base}/api/race/live`)).json()).cars || []
  const rival = (await post("/api/teams", { name: "Photon Racing" })).json.team.id
  /* As in the room: each driver's laptop and the projector are machines of their own, each with its page in front. */
  const laptop = await launchChrome({ width: 1280, height: 800 })
  const second = await launchChrome({ width: 1280, height: 800 })
  const chrome = await launchChrome({ width: 1366, height: 768 })
  try {
    const driver = await practise(laptop, { width: 1280, height: 800 })
    await driver.front()
    assert.ok((await text(driver, "#driveHow")).includes("computer cars"), "the waiting screen says who else is racing, and what touching them costs")
    const other = await practise(second, { width: 1280, height: 800 }, rival)
    await other.front()
    const projector = await chrome.page({ width: 1366, height: 768 })
    await projector.goto(`${base}/race.html`)
    await projector.front()
    await projector.waitFor(`document.getElementById("computerNote")`, 8000, "the grid on the projector")
    assert.match(await text(projector, "#computerNote"), /\+ 10 computer cars.*fill the grid to 12/, "before the start the projector says how many computer cars will join")

    /*
     * What happens on a driver's page happens once, at the race's pace and not the test's, so the
     * page notes each moment as it comes: the lights; the car standing on its grid slot two
     * seconds after they go out; the crash; the car away again. And the projector, which hears of
     * the crash from the server, notes what it showed of it.
     */
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(TEAM_COLORS[0].slice(i, i + 2), 16))
    const paint = `(() => {
      const c = document.getElementById("road"), ctx = c.getContext("2d")
      const size = Math.round(c.height * 0.16)
      const d = ctx.getImageData(Math.round(c.width / 2 - size / 2), Math.round(c.height * 0.7 - size / 2), size, size).data
      let livery = 0, dark = 0
      for (let i = 0; i < d.length; i += 4) {
        if (Math.abs(d[i] - ${r}) < 40 && Math.abs(d[i + 1] - ${g}) < 40 && Math.abs(d[i + 2] - ${b}) < 40) livery += 1
        if (d[i] < 28 && d[i + 1] < 28 && d[i + 2] < 34) dark += 1
      }
      return { livery, dark, size }
    })()`
    const lightsSeen = await witness(driver, "lights", `!document.getElementById("driveView").classList.contains("hidden") && document.querySelectorAll("#lights i.on").length >= 1`, `{ car: c }`)
    const stoodSeen = await witness(driver, "stood", `c.clock >= 2`, `{ car: c, of: document.getElementById("hudOf").textContent, pos: document.getElementById("hudPos").textContent, lights: document.getElementById("lights").className, paint: ${paint} }`)
    const hitSeen = await witness(driver, "hit", `c.crashes >= 1`, `{ car: c, cue: ${CUE} }`)
    const awaySeen = await witness(driver, "away", `c.crashes >= 1 && c.speed > 10 && document.getElementById("cueWord").textContent !== "CRASH"`, `{ car: c }`)
    const towerSeen = await witness(projector, "tower", `document.querySelector('#timingTower > div.crashed[data-team="${teamId}"]')`, `{ row: document.querySelector('#timingTower > div[data-team="${teamId}"]').textContent, smoke: document.querySelectorAll('#liveRace svg .car[data-team="${teamId}"] .car-smoke:not(.hidden)').length, crashed: document.querySelectorAll("#timingTower > div.crashed").length }`)

    /* The host starts the race (the PIN is read from the server's defaults, never written here). */
    assert.equal((await post("/api/host/race", {}, DEFAULT_PINS.host)).status, 200)
    const grid = (await stateNow()).race.grid
    assert.deepEqual(grid.map((g) => (g.npc ? "c" : g.id)), [teamId, rival, ...Array(10).fill("c")], "two teams at the front, ten computer cars behind them")
    await projector.waitFor(`document.getElementById("liveRace")`, 12_000, "the live race on the projector")
    assert.equal(await count(projector, "#liveRace svg .car"), 12, "every car is on the circuit")
    assert.equal(await count(projector, "#liveRace svg .car.npc"), 10)
    assert.equal(await count(projector, "#liveRace svg .car g.f1-car"), 12, "each one the new drawing")
    assert.ok(await count(projector, `#liveRace svg .car[data-team="n1"] g.f1-car polygon`) > 15, "wings, wheels, body and cockpit")
    assert.equal(await count(projector, "#liveRace svg .car-label"), 12, "and each has its name plate")
    await projector.waitFor(`document.querySelectorAll("#timingTower > div").length === 12`, 8000, "every car in the timing tower")
    assert.equal(await count(projector, "#timingTower > div.npc"), 10, "computer cars marked")
    const names = await projector.evaluate(`[...document.querySelectorAll("#timingTower > div.npc b")].map((n) => n.textContent)`)
    assert.deepEqual([...names].sort(), grid.filter((g) => g.npc).map((g) => g.name).sort())
    /* The plates are kept clear of each other, with twelve cars on the circuit. */
    const plates = await projector.evaluate(`[...document.querySelectorAll("#liveRace svg .car-label")].map((n) => { const r = n.querySelector("rect").getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom] })`)
    for (let i = 0; i < plates.length; i++) for (let j = 0; j < i; j++) {
      const [a, b] = [plates[i], plates[j]]
      assert.ok(a[2] <= b[0] + 0.5 || b[2] <= a[0] + 0.5 || a[3] <= b[1] + 0.5 || b[3] <= a[1] + 0.5, `name plates ${i} and ${j} do not cover each other`)
    }

    /* The drivers' pages: the lights, and then both drivers let the field go. The computer cars go by the two cars standing at the front, and touch neither. */
    const lights = await lightsSeen("the lights on the driver's page")
    assert.deepEqual([lights.car.speed, lights.car.clock], [0, 0], "the car waits on its grid slot, its clock at nought")
    const stood = await stoodSeen("the car standing on its grid slot after lights out")
    assert.match(stood.lights, /\b(go|hidden)\b/, "the lights have gone out")
    assert.equal(stood.of, "of 12", "twelve cars in the race")
    assert.match(stood.pos, /^P([2-9]|1[0-2])$/, "computer cars have gone by")
    assert.deepEqual([stood.car.crashes, stood.car.touches, stood.car.speed], [0, 0, 0], "and none of them touched the car as it stood there")
    /* The car itself is the new drawing in the team's colour (its livery, and the dark of its tyres and cockpit, are where the car is). */
    assert.ok(stood.paint.livery > 60 && stood.paint.dark > 60, `the driver's car is drawn on the road: ${JSON.stringify(stood.paint)}`)
    await driver.waitFor(`document.getElementById("hudPos").textContent === "P11"`, 20_000, "all ten computer cars to go by")
    const waiting = await car(driver)
    assert.deepEqual([waiting.speed, waiting.crashes, waiting.touches, waiting.lat], [0, 0, 0, stood.car.lat], "the car is where it was, untouched")

    /*
     * The second team's driver sets off, pulls across into the first car's lane and stops there, a
     * little way up the road. (Which car is hit, and how hard, is then a matter of where the two
     * cars are and not of when anybody pressed a key: flat out among the computer cars, whether
     * this car hits one, brushes one or misses them all turns on a tenth of a second.)
     */
    let parked = await roll(other, (c) => c.dist > waiting.dist + 15, "the second car to pull out past the first")
    for (let tries = 0; Math.abs(parked.lat - waiting.lat) > 0.8; tries++) {
      assert.ok(tries < 5 && parked.dist < waiting.dist + 80, `the second car is in the first car's lane before the corner (${JSON.stringify(parked)})`)
      const across = await roll(other, (c) => Math.abs(c.lat - waiting.lat) < 1.6, "the second car to steer across", { hold: parked.lat > waiting.lat ? "ArrowRight" : "ArrowLeft" })
      parked = await roll(other, (c) => c.dist > across.dist + 8, "the second car's wheel to come back to the middle")
    }
    parked = await carWhen(other, "c.speed === 0", "the second car to roll to a stop")
    assert.ok(Math.abs(parked.lat - waiting.lat) < 1.5 && parked.dist > waiting.dist + 20 && parked.crashes === 0, `the second car stands in the first car's lane, up the road (${JSON.stringify(parked)})`)
    /* The server has it there, on its driver's word: and so, a moment later, has every other screen. */
    let cars = []
    const there = (c) => c && c.m === "d" && c.v === 0 && Math.abs(c.d - parked.dist) < 1 && Math.abs(c.l - parked.lat) < 0.5
    for (const until = Date.now() + 10_000 * PATIENCE; !there(cars.find((c) => c.id === rival)) && Date.now() < until; await sleep(100)) cars = await liveNow()
    assert.ok(there(cars.find((c) => c.id === rival)), `the server has the second car where its driver stopped it (${JSON.stringify(cars.find((c) => c.id === rival))})`)
    assert.equal(cars.length, 12)
    assert.equal(cars.find((c) => c.id === teamId).m, "d", "and has the first driver's reports")
    assert.ok(cars.filter((c) => c.id.startsWith("n")).every((c) => c.m === "a" && c.l === undefined && c.x === undefined), "the computer cars drive themselves")
    await driver.waitFor(`document.getElementById("hudPos").textContent === "P12"`, 10_000, "the first driver's page to have the second car ahead of it")

    /* Then the first driver goes flat out, straight up the road, and never lifts: into the back of the standing car. That is a crash, on the road, for the car that did it. */
    await driver.keyDown("ArrowUp")
    const hit = await hitSeen("the crash")
    assert.ok(Math.abs(hit.car.lat) < ROAD_HALF_M && hit.car.surface === 0 && hit.car.offs === 0, `it crashed on the tarmac, into a car, not at the barrier (${hit.car.lat} m across the road)`)
    assert.ok(Math.abs(hit.car.lat - parked.lat) < BASE.carWidth && Math.abs(parked.dist - BASE.carLength - hit.car.dist) < 2, `into the back of the standing car (${JSON.stringify(hit.car)}, the car ahead ${JSON.stringify(parked)})`)
    assert.deepEqual([hit.cue.word, hit.cue.crash], ["CRASH", true])
    /* Every screen sees it: the server has the driver's word for it, so the projector's tower says CRASH and the car smokes. */
    const tower = await towerSeen("the crash in the projector's timing tower")
    assert.match(tower.row, /CRASH: back on the track in a moment/)
    assert.equal(tower.smoke, 1, "the crashed car smokes on the circuit")
    assert.equal(tower.crashed, 1, "and only that car")
    /* Three seconds later the car is back on the track and away, Up still held: nobody retires. */
    const away = await awaySeen("the car back on the track and moving")
    await driver.keyUp("ArrowUp")
    assert.ok(away.car.dist > hit.car.dist && away.car.crashes === 1, "further up the road than where it crashed")
    /* The car that was run into lost nothing by it: that was the other car's doing. (It is moved aside as the first car comes by it again, and no more.) */
    const after = await car(other)
    assert.deepEqual([after.dist, after.speed, after.crashes, after.touches], [parked.dist, 0, 0, parked.touches], "the standing car is where it stood, with no crash and no touch to its name")

    /* On to the flag: the clock is moved on, each driver's page hands its car to the autopilot for the gap, and the race classifies itself. */
    app.getState().race.startsAt -= 150_000
    app.getState().version += 1
    await projector.waitFor(`document.getElementById("podium")`, 60_000, "the podium on the projector")
    const rows = (await stateNow()).race.result.classification
    assert.equal(rows.length, 12, "every car is classified")
    assert.equal(rows.filter((x) => x.npc).length, 10)
    const teams = rows.filter((x) => !x.npc)
    assert.deepEqual(teams.map((x) => [x.teamPosition, x.racePoints, x.npcs]), [[1, 25, 10], [2, 18, 10]], "the teams are ranked among themselves, and the points go by that")
    assert.ok(rows.filter((x) => x.npc).every((x) => x.racePoints === 0))
    assert.deepEqual(await projector.evaluate(`[...document.querySelectorAll("#podium .podium-step")].map((n) => n.dataset.team).sort()`), [teamId, rival].sort(), "the podium is the two teams, and no computer car")
    for (const row of teams) assert.match(await text(projector, `#podium .podium-step[data-team="${row.id}"]`), new RegExp(`Beat ${row.beat} of 10 computer cars`))
    assert.equal(await count(projector, "#podium .podium-car svg.f1-car"), 2, "with their cars, drawn")
    assert.equal(await count(projector, "#classification tbody tr"), 12, "the full classification shows every car")
    assert.equal(await count(projector, "#classification tbody tr.npc"), 10, "computer cars marked")
    assert.match(await text(projector, `#classification tr[data-team="${teams[0].id}"]`), new RegExp(`P1.*${teams[0].beat} of 10`))
    assert.match(await text(projector, `#classification tr[data-team="n1"]`), /computer car \d\d/)
    assert.match(await text(projector, "#classificationNote"), /Computer cars score nothing/)
    for (const [page, id] of [[driver, teamId], [other, rival]]) {
      await page.waitFor(`document.getElementById("driveResult")`, 20_000, "the driver's result")
      const mine = teams.find((x) => x.id === id)
      assert.equal(await text(page, "#resultPos"), `P${mine.teamPosition}`)
      assert.match(await text(page, "#driveResult"), /of 2 teams/)
      assert.equal(await text(page, "#resultBeat"), `${mine.beat} of 10`)
    }
    const mine = teams.find((x) => x.id === teamId)

    /* Readouts: the teams only, each told how many computer cars it beat. */
    assert.equal((await post("/api/host/readout", {}, DEFAULT_PINS.host)).status, 200)
    await projector.waitFor(`document.getElementById("readoutChooser")`, 12_000, "the readouts")
    assert.deepEqual(await projector.evaluate(`[...document.querySelectorAll("#readoutChooser [data-team]")].map((n) => n.dataset.team).sort()`), [teamId, rival].sort())
    await projector.click(`#readoutChooser [data-team="${teamId}"]`)
    await projector.waitFor(`document.getElementById("readout-${teamId}")`, 8000, "the driver's team's readout")
    assert.match(await text(projector, `#summary-${teamId}`), new RegExp(`you finished P${mine.teamPosition} of 2 teams.*beat ${mine.beat} of 10 computer cars\\.$`))
    assert.match(await text(projector, `#readout-${teamId} .readout-beat`), new RegExp(`${mine.beat}/10`))
    assert.equal(await count(projector, `#readout-${teamId} svg.f1-car`) >= 1, true, "the car it built, drawn")
    for (const [name, page] of [["first driver's page", driver], ["second driver's page", other], ["projector", projector]]) {
      assert.deepEqual(page.errors, [], `no JavaScript errors on the ${name}`)
      assert.equal(await page.evaluate(`(document.documentElement.outerHTML + location.href).includes(${JSON.stringify(DEFAULT_PINS.host)})`), false, `the PIN is nowhere on the ${name}`)
    }
  } finally {
    await laptop.close()
    await second.close()
    await chrome.close()
    await post("/api/host/unrace", {}, DEFAULT_PINS.host)
  }
})
