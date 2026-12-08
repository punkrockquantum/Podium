/**
 * Driving, in a real (headless) Chrome: the arrow keys with real key events at a keyboard's
 * viewport (accelerate, steer both ways, brake, reverse, a barrier crash and the recovery, the page
 * never scrolling), and two thumbs at a phone's with synthetic multi-touch (steer while
 * accelerating, in portrait and in landscape). Then a race: two teams and ten computer cars, one
 * car driven on the keys, to the flag: every car on the circuit and in the tower, the podium and
 * the readouts the teams' own. Skipped when Chrome is not installed (set PODIUM_CHROME to point
 * at one).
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
import { findChrome, launchChrome } from "./helpers/chrome.js"
import { pick } from "./routes.js"

const skip = findChrome() ? false : "Chrome is not installed (set PODIUM_CHROME)"
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const text = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent || ""`)
const count = (page, selector) => page.evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
/** Where the page says its car is: distance, lateral position, speed, crashes so far, the surface under it. */
const car = (page) => page.evaluate(`(() => { const d = document.getElementById("driveView").dataset; return { dist: Number(d.dist), lat: Number(d.lat), speed: Number(d.speed), crashes: Number(d.crashes), surface: Number(d.surface) } })()`)
const box = (page, id) => page.evaluate(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } })()`)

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

/** Open the driver's page for the team, take the wheel and start practising. */
async function practise(browser, size) {
  const page = await browser.page(size)
  await page.goto(`${base}/drive.html?team=${teamId}`)
  await page.waitFor(`document.getElementById("claimSeat") || document.getElementById("practise")`, 8000, "the driver's lobby")
  if (await count(page, "#claimSeat")) await page.click("#claimSeat")
  await page.waitFor(`document.getElementById("practise")`, 8000, "the seat")
  return page
}
const giveUpSeat = (page) => page.evaluate(`fetch("/api/teams/${teamId}/seat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "release", token: Object.entries(localStorage).find(([k]) => k.startsWith("podium-seat"))?.[1] }) }).then(() => true)`)

test("on a keyboard: the arrow keys really drive the car (accelerate, steer both ways, brake, reverse), the page never scrolls, and a barrier at speed is a crash the car recovers from", { skip, timeout: 120_000 }, async () => {
  const chrome = await launchChrome({ width: 1280, height: 800 })
  try {
    const page = await practise(chrome, { width: 1280, height: 800 })
    /* The waiting screen draws the controls for this device: the arrow keys. */
    assert.equal(await count(page, "#controlsKeys .controls-keys .keycap"), 4, "the four arrow keys, drawn")
    assert.equal(await count(page, "#controlsTouch"), 0)
    assert.ok((await text(page, "#controlsKeys")).includes("W A S D do the same, and Space accelerates."))
    assert.equal(await count(page, "#driveLobby svg.f1-car polygon") > 15, true, "the team's car is the new drawing: wings, body, cockpit and all")
    await page.click("#practise")
    await page.waitFor(`!document.getElementById("driveView").classList.contains("hidden")`, 5000, "the driving view")
    await page.front()
    assert.equal(await page.evaluate(`getComputedStyle(document.getElementById("padSteer")).display`), "none", "no thumb pads on a keyboard")
    await sleep(400)
    const start = await car(page)
    assert.deepEqual([start.speed, start.crashes], [0, 0])

    /* Up accelerates. */
    await page.keyDown("ArrowUp")
    await page.waitFor(`Number(document.getElementById("driveView").dataset.speed) > 25`, 8000, "Up to accelerate")
    const moving = await car(page)
    assert.ok(moving.dist > start.dist + 5, "the car is moving up the road")
    /* Left steers left, as far as it is held; let go and the car runs on parallel to the road. */
    await page.keyDown("ArrowLeft")
    await sleep(350)
    await page.keyUp("ArrowLeft")
    await sleep(500)
    const left = await car(page)
    assert.ok(left.lat > moving.lat + 0.8, `Left moved the car ${(left.lat - moving.lat).toFixed(2)} m to the left`)
    await sleep(400)
    assert.ok(Math.abs((await car(page)).lat - left.lat) < 0.5, "with no steering it holds its place across the road")
    /* Right steers right. */
    await page.keyDown("ArrowRight")
    await sleep(450)
    await page.keyUp("ArrowRight")
    await sleep(400)
    const right = await car(page)
    assert.ok(right.lat < left.lat - 1, `Right moved it ${(left.lat - right.lat).toFixed(2)} m back to the right`)
    assert.ok(Math.abs(right.lat) < ROAD_HALF_M, "still on the tarmac")
    /* Down brakes to a standstill, and held from there backs the car up. */
    await page.keyUp("ArrowUp")
    await page.keyDown("ArrowDown")
    await page.waitFor(`Number(document.getElementById("driveView").dataset.speed) <= 0`, 8000, "Down to brake")
    const stopped = await car(page)
    await page.waitFor(`Number(document.getElementById("driveView").dataset.speed) < -2`, 8000, "Down, held from a standstill, to reverse")
    await sleep(500)
    await page.keyUp("ArrowDown")
    assert.ok((await car(page)).dist < stopped.dist - 1, "the car backed up")
    /* W, A, S and D do the same, and Space accelerates. */
    await page.keyDown("KeyW")
    await page.waitFor(`Number(document.getElementById("driveView").dataset.speed) > 10`, 8000, "W to accelerate")
    await page.keyUp("KeyW")
    await page.keyDown("KeyS")
    await page.waitFor(`Number(document.getElementById("driveView").dataset.speed) <= 0`, 8000, "S to brake")
    await page.keyUp("KeyS")
    await page.keyDown("Space")
    await page.waitFor(`Number(document.getElementById("driveView").dataset.speed) > 10`, 8000, "Space still accelerates")
    const before = (await car(page)).lat
    await page.keyDown("KeyA")
    await sleep(300)
    await page.keyUp("KeyA")
    await sleep(300)
    const afterA = (await car(page)).lat
    assert.ok(afterA > before + 0.4, "A steers left")
    await page.keyDown("KeyD")
    await sleep(300)
    await page.keyUp("KeyD")
    await sleep(300)
    assert.ok((await car(page)).lat < afterA - 0.4, "D steers right")
    await page.keyUp("Space")
    /* None of that scrolled the page: the arrow keys and Space belong to the car. */
    assert.deepEqual(await page.evaluate(`[window.scrollX, window.scrollY, document.scrollingElement.scrollTop, getComputedStyle(document.body).position]`), [0, 0, 0, "fixed"])

    /* Force a crash: flat out with the wheel held over, across the kerb and the run-off strip, into the barrier. */
    await page.keyDown("ArrowUp")
    await page.waitFor(`Number(document.getElementById("driveView").dataset.speed) > 30`, 8000, "speed for the crash")
    await page.keyDown("ArrowLeft")
    await page.waitFor(`document.getElementById("cueWord").textContent === "CRASH" && !document.getElementById("cue").classList.contains("hidden")`, 15_000, "the crash")
    await page.keyUp("ArrowLeft")
    assert.ok(await page.evaluate(`document.getElementById("cue").classList.contains("crash")`))
    assert.match(await text(page, "#cueSub"), /^Back on the track in [123]/)
    assert.equal(await text(page, "#hudSpeed"), "0", "the car has stopped")
    await sleep(300)
    const crashed = await car(page)
    assert.equal(crashed.crashes, 1)
    assert.ok(Math.abs(crashed.lat) > ROAD_HALF_M && Math.abs(crashed.lat) <= WALL_M, "it stopped at the barrier")
    /* About three seconds later it is back on the tarmac at that point, and drives on. */
    await page.waitFor(`document.getElementById("cueWord").textContent !== "CRASH" || document.getElementById("cue").classList.contains("hidden")`, 8000, "the recovery")
    await page.waitFor(`Number(document.getElementById("driveView").dataset.speed) > 20`, 8000, "pulling away after the crash")
    const back = await car(page)
    assert.ok(Math.abs(back.lat) < ROAD_HALF_M && back.surface === 0, "back on the tarmac")
    assert.ok(back.dist > crashed.dist, "and on its way")
    assert.equal(back.crashes, 1, "one crash, counted once")
    await page.keyUp("ArrowUp")
    /* Stop practising: the keys are the page's again. */
    await page.click("#driveExit")
    await page.waitFor(`document.getElementById("practise")`, 5000, "back in the lobby")
    assert.equal(await page.evaluate(`getComputedStyle(document.body).position`), "static")
    assert.deepEqual(page.errors, [], "no JavaScript errors")
    await giveUpSeat(page)
  } finally {
    await chrome.close()
  }
})

test("on a phone: two thumbs really drive the car (steer while accelerating, GO and BRAKE under one thumb), in portrait and in landscape, and nothing scrolls or zooms", { skip, timeout: 120_000 }, async () => {
  const chrome = await launchChrome({ width: 390, height: 844 })
  try {
    const page = await practise(chrome, { width: 390, height: 844, touch: true, scale: 2 })
    /* The waiting screen draws the controls for this device: the thumb pads. */
    assert.equal(await count(page, "#controlsTouch .controls-pad"), 3, "the steering pad, GO and BRAKE, drawn")
    assert.equal(await count(page, "#controlsKeys"), 0)
    assert.ok((await text(page, "#controlsTouch")).includes("One hand?"))
    await page.click("#practise")
    await page.waitFor(`!document.getElementById("driveView").classList.contains("hidden")`, 5000, "the driving view")
    await page.front()
    await sleep(400)
    /* The pads: steering under the left thumb, GO over BRAKE under the right, large, apart, inside the screen. */
    const steer = await box(page, "padSteer")
    const pedals = await box(page, "padPedals")
    const go = await box(page, "padGo")
    const brake = await box(page, "padBrake")
    assert.ok(steer.width >= 150 && steer.height >= 90 && go.height >= 90 && brake.height >= 60 && go.width >= 110, "large targets")
    assert.ok(steer.right < pedals.left && steer.left >= 0 && pedals.right <= 390 && pedals.bottom <= 844 && steer.bottom <= 844, "side by side, inside the screen")
    assert.ok(go.bottom <= brake.top + 1 && steer.x < 195 && go.x > 195, "steering on the left; GO above BRAKE on the right")
    for (const id of ["padSteer", "padPedals", "driveView"]) assert.equal(await page.evaluate(`getComputedStyle(document.getElementById("${id}")).touchAction`), "none")

    /* Right thumb on GO. */
    await page.touch("touchStart", [{ x: go.x, y: go.y, id: 1 }])
    await page.waitFor(`Number(document.getElementById("driveView").dataset.speed) > 20`, 8000, "GO to accelerate")
    assert.ok(await page.evaluate(`document.getElementById("padGo").classList.contains("on")`))
    const straight = await car(page)
    /* Left thumb down as well, on the left of the steering pad: the car moves left while it keeps accelerating. */
    await page.touch("touchStart", [{ x: go.x, y: go.y, id: 1 }, { x: steer.x - steer.width * 0.3, y: steer.y, id: 2 }])
    await sleep(450)
    const steering = await car(page)
    assert.ok(steering.lat > straight.lat + 0.5, `two thumbs: ${(steering.lat - straight.lat).toFixed(2)} m to the left`)
    assert.ok(steering.speed > straight.speed, "while still accelerating")
    /* Slide the left thumb to the right of the pad: the car comes back. */
    await page.touch("touchMove", [{ x: go.x, y: go.y, id: 1 }, { x: steer.x + steer.width * 0.3, y: steer.y, id: 2 }])
    await page.waitFor(`Number(document.getElementById("driveView").dataset.lat) < ${steering.lat - 0.5}`, 6000, "sliding the thumb right to steer right")
    assert.match(await page.evaluate(`document.getElementById("padKnob").style.transform`), /^translateX\(\d/, "the knob follows the thumb")
    /* Lift both thumbs: the knob springs back and GO goes out. */
    await page.touch("touchEnd", [])
    await sleep(300)
    assert.equal(await page.evaluate(`document.getElementById("padKnob").style.transform`), "")
    assert.equal(await page.evaluate(`document.getElementById("padGo").classList.contains("on")`), false)
    /* The right thumb on GO again, then slid down to BRAKE without lifting: the car stops. */
    await page.touch("touchStart", [{ x: go.x, y: go.y, id: 1 }])
    await sleep(300)
    await page.touch("touchMove", [{ x: brake.x, y: brake.y, id: 1 }])
    await page.waitFor(`document.getElementById("padBrake").classList.contains("on") && Number(document.getElementById("driveView").dataset.speed) <= 0`, 8000, "BRAKE to stop")
    await page.touch("touchEnd", [])
    await sleep(200)
    assert.deepEqual(await page.evaluate(`[document.getElementById("padGo").classList.contains("on"), document.getElementById("padBrake").classList.contains("on")]`), [false, false])
    /* A touch anywhere else on the view accelerates too: one hand still gets round. */
    await page.touch("touchStart", [{ x: 195, y: 300, id: 3 }])
    await page.waitFor(`Number(document.getElementById("driveView").dataset.speed) > 10`, 8000, "a touch anywhere to accelerate")
    await page.touch("touchEnd", [])
    assert.deepEqual(await page.evaluate(`[window.scrollX, window.scrollY, Math.round((window.visualViewport?.scale || 1) * 100), getComputedStyle(document.body).position]`), [0, 0, 100, "fixed"], "nothing scrolled or zoomed")
    assert.deepEqual(page.errors, [], "no JavaScript errors in portrait")
    await giveUpSeat(page)
    await page.close()

    /* The same phone on its side. */
    const wide = await practise(chrome, { width: 844, height: 390, touch: true, scale: 2 })
    await wide.click("#practise")
    await wide.waitFor(`!document.getElementById("driveView").classList.contains("hidden")`, 5000, "the driving view in landscape")
    await wide.front()
    await sleep(400)
    const steerW = await box(wide, "padSteer")
    const pedalsW = await box(wide, "padPedals")
    const hudW = await wide.evaluate(`Math.max(...[...document.querySelectorAll(".hud-box")].map((b) => b.getBoundingClientRect().bottom))`)
    assert.ok(steerW.left >= 0 && pedalsW.right <= 844 && steerW.bottom <= 390 && pedalsW.bottom <= 390 && steerW.right < pedalsW.left - 200, "the pads sit in the two bottom corners, the road between them")
    assert.ok(steerW.top > hudW && pedalsW.top > hudW, "clear of the speed, the lap and the position")
    const goW = await box(wide, "padGo")
    await wide.touch("touchStart", [{ x: goW.x, y: goW.y, id: 1 }, { x: steerW.x - steerW.width * 0.3, y: steerW.y, id: 2 }])
    await wide.waitFor(`Number(document.getElementById("driveView").dataset.speed) > 15 && Number(document.getElementById("driveView").dataset.lat) > 2.6`, 8000, "two thumbs in landscape")
    await wide.touch("touchEnd", [])
    assert.deepEqual(wide.errors, [], "no JavaScript errors in landscape")
    await giveUpSeat(wide)
  } finally {
    await chrome.close()
  }
})

test("a race with two teams and ten computer cars, one car driven on the keys: every car on the circuit and in the timing tower, the podium, the points and the readouts for the teams only", { skip, timeout: 240_000 }, async () => {
  const post = async (path, body, pin) => {
    const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(pin ? { "x-pin": pin } : {}) }, body: JSON.stringify(body) })
    return { status: res.status, json: await res.json() }
  }
  const stateNow = async () => (await (await fetch(`${base}/api/state`)).json())
  const rival = (await post("/api/teams", { name: "Photon Racing" })).json.team.id
  const chrome = await launchChrome({ width: 1366, height: 768 })
  try {
    const driver = await practise(chrome, { width: 1280, height: 800 })
    assert.ok((await text(driver, "#driveHow")).includes("computer cars"), "the waiting screen says who else is racing, and what touching them costs")
    const projector = await chrome.page({ width: 1366, height: 768 })
    await projector.goto(`${base}/race.html`)
    await projector.waitFor(`document.getElementById("computerNote")`, 8000, "the grid on the projector")
    assert.match(await text(projector, "#computerNote"), /\+ 10 computer cars.*fill the grid to 12/, "before the start the projector says how many computer cars will join")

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
    /* The plates are kept clear of each other, with twelve cars on the grid. */
    const plates = await projector.evaluate(`[...document.querySelectorAll("#liveRace svg .car-label")].map((n) => { const r = n.querySelector("rect").getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom] })`)
    for (let i = 0; i < plates.length; i++) for (let j = 0; j < i; j++) {
      const [a, b] = [plates[i], plates[j]]
      assert.ok(a[2] <= b[0] + 0.5 || b[2] <= a[0] + 0.5 || a[3] <= b[1] + 0.5 || b[3] <= a[1] + 0.5, `name plates ${i} and ${j} do not cover each other`)
    }

    /* The driver's page: the lights, then the arrow keys drive the car among the others. */
    await driver.front()
    await driver.waitFor(`!document.getElementById("driveView").classList.contains("hidden") && document.querySelectorAll("#lights i.on").length >= 1`, 12_000, "the lights on the driver's page")
    await driver.waitFor(`document.getElementById("lights").classList.contains("go") || document.getElementById("lights").classList.contains("hidden")`, 15_000, "lights out")
    /* The driver lets the field go for a moment: the cars behind go round the car on pole, and the car itself is the new drawing in the team's colour (its livery, and the dark of its tyres and cockpit, are where the car is). */
    await sleep(2400)
    assert.equal(await text(driver, "#hudOf"), "of 12", "twelve cars in the race")
    assert.match(await text(driver, "#hudPos"), /^P([2-9]|1[0-2])$/, "computer cars have gone by")
    assert.deepEqual([(await car(driver)).crashes, await driver.evaluate(`Number(document.getElementById("driveView").dataset.touches)`)], [0, 0], "and none of them touched the car as it stood there")
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(TEAM_COLORS[0].slice(i, i + 2), 16))
    const paint = await driver.evaluate(`(() => {
      const c = document.getElementById("road"), ctx = c.getContext("2d")
      const size = Math.round(c.height * 0.16)
      const d = ctx.getImageData(Math.round(c.width / 2 - size / 2), Math.round(c.height * 0.7 - size / 2), size, size).data
      let livery = 0, dark = 0
      for (let i = 0; i < d.length; i += 4) {
        if (Math.abs(d[i] - ${r}) < 40 && Math.abs(d[i + 1] - ${g}) < 40 && Math.abs(d[i + 2] - ${b}) < 40) livery += 1
        if (d[i] < 28 && d[i + 1] < 28 && d[i + 2] < 34) dark += 1
      }
      return { livery, dark, size }
    })()`)
    assert.ok(paint.livery > 60 && paint.dark > 60, `the driver's car is drawn on the road: ${JSON.stringify(paint)}`)

    /* Then flat out after them, never lifting: the car arrives at the first corner much faster than the cars braking for it, and drives into the back of one. That is a crash, on the road, for the car that did it. */
    await driver.keyDown("ArrowUp")
    await driver.waitFor(`Number(document.getElementById("driveView").dataset.speed) > 30`, 8000, "Up to accelerate, in the race")
    let cars = (await (await fetch(`${base}/api/race/live`)).json()).cars
    assert.equal(cars.length, 12)
    assert.equal(cars.find((c) => c.id === teamId).m, "d", "the server has the driver's reports")
    assert.ok(cars.filter((c) => c.id.startsWith("n")).every((c) => c.m === "a" && c.l === undefined && c.x === undefined), "the computer cars drive themselves")
    await driver.waitFor(`Number(document.getElementById("driveView").dataset.crashes) >= 1`, 10_000, "the crash")
    const hit = await car(driver)
    assert.ok(Math.abs(hit.lat) < ROAD_HALF_M && hit.surface === 0, `it crashed on the tarmac, into a car, not at the barrier (${hit.lat} m across the road)`)
    assert.equal(await text(driver, "#cueWord"), "CRASH")
    /* Every screen sees it: the server has the driver's word for it, the projector's tower says CRASH and the car smokes. */
    for (let tries = 0; tries < 30 && !cars.find((c) => c.id === teamId).x; tries++) {
      await sleep(50)
      cars = (await (await fetch(`${base}/api/race/live`)).json()).cars
    }
    assert.equal(cars.find((c) => c.id === teamId).x, 1, "the driver's next report says the car has crashed")
    await projector.front()
    await projector.waitFor(`document.querySelector('#timingTower > div.crashed[data-team="${teamId}"]')`, 5000, "the crash in the projector's timing tower")
    assert.match(await text(projector, `#timingTower > div[data-team="${teamId}"]`), /CRASH: back on the track in a moment/)
    assert.equal(await count(projector, `#liveRace svg .car[data-team="${teamId}"] .car-smoke:not(.hidden)`), 1, "the crashed car smokes on the circuit")
    assert.equal(await count(projector, "#timingTower > div.crashed"), 1, "and only that car")
    /* Three seconds later the car is back on the track and away: nobody retires. */
    await driver.front()
    await driver.keyUp("ArrowUp")
    await driver.keyDown("ArrowUp")
    await driver.waitFor(`Number(document.getElementById("driveView").dataset.speed) > 10 && document.getElementById("cueWord").textContent !== "CRASH"`, 10_000, "the car back on the track and moving")
    await driver.keyUp("ArrowUp")

    /* On to the flag: the clock is moved on, the driver's page hands its car to the autopilot for the gap, and the race classifies itself. */
    app.getState().race.startsAt -= 150_000
    app.getState().version += 1
    await projector.front()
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
    await driver.front()
    await driver.waitFor(`document.getElementById("driveResult")`, 20_000, "the driver's result")
    const mine = teams.find((x) => x.id === teamId)
    assert.equal(await text(driver, "#resultPos"), `P${mine.teamPosition}`)
    assert.match(await text(driver, "#driveResult"), /of 2 teams/)
    assert.equal(await text(driver, "#resultBeat"), `${mine.beat} of 10`)

    /* Readouts: the teams only, each told how many computer cars it beat. */
    assert.equal((await post("/api/host/readout", {}, DEFAULT_PINS.host)).status, 200)
    await projector.front()
    await projector.waitFor(`document.getElementById("readoutChooser")`, 12_000, "the readouts")
    assert.deepEqual(await projector.evaluate(`[...document.querySelectorAll("#readoutChooser [data-team]")].map((n) => n.dataset.team).sort()`), [teamId, rival].sort())
    await projector.click(`#readoutChooser [data-team="${teamId}"]`)
    await projector.waitFor(`document.getElementById("readout-${teamId}")`, 8000, "the driver's team's readout")
    assert.match(await text(projector, `#summary-${teamId}`), new RegExp(`you finished P${mine.teamPosition} of 2 teams.*beat ${mine.beat} of 10 computer cars\\.$`))
    assert.match(await text(projector, `#readout-${teamId} .readout-beat`), new RegExp(`${mine.beat}/10`))
    assert.equal(await count(projector, `#readout-${teamId} svg.f1-car`) >= 1, true, "the car it built, drawn")
    for (const [name, page] of [["driver's page", driver], ["projector", projector]]) {
      assert.deepEqual(page.errors, [], `no JavaScript errors on the ${name}`)
      assert.equal(await page.evaluate(`(document.documentElement.outerHTML + location.href).includes(${JSON.stringify(DEFAULT_PINS.host)})`), false, `the PIN is nowhere on the ${name}`)
    }
  } finally {
    await chrome.close()
    await post("/api/host/unrace", {}, DEFAULT_PINS.host)
  }
})
