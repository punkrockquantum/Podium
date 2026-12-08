import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { PHASES, phaseInfo, phaseOf, phaseRemainingMs, playOpen } from "../public/js/session.js"
import { boardFor, allBoards } from "../public/js/model.js"
import { sceneLabels } from "../public/js/scene.js"
import * as C from "../public/js/catalog.js"
import { DEFAULT_PINS } from "../server.mjs"
import { COMPUTER_CARS } from "../public/js/raceday.js"

const root = new URL("../", import.meta.url)
const read = (path) => readFileSync(new URL(path, root), "utf8")
const publicFiles = () => [
  ...readdirSync(new URL("public/js/", root)).map((f) => `public/js/${f}`),
  ...readdirSync(new URL("public/", root)).filter((f) => f.endsWith(".html")).map((f) => `public/${f}`),
  "public/css/app.css", "server.mjs", "README.md",
]

/** Every file below a folder, as paths from the repo root. */
const filesUnder = (folder) => readdirSync(new URL(folder, root), { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? filesUnder(`${folder}${entry.name}/`) : [`${folder}${entry.name}`])

const RETIRED_BRAND = new RegExp(["F", "L", "U", "X"].join(""), "i")

test("one vocabulary: Solutions Architect (SA) everywhere, no bare Architect, no table leader, no retired product name", () => {
  for (const file of publicFiles()) {
    const text = read(file)
    assert.ok(!RETIRED_BRAND.test(text), `${file} mentions the retired product name`)
    assert.ok(!/table leader|Call the leader|Leader PIN/i.test(text), `${file} still says leader`)
    assert.ok(!/Token Efficiency|Grant Architect|ARCHITECT<|badge-arch/.test(text), `${file} still has Architect mode`)
    /* The role is the Solutions Architect (short: SA): a capitalised "Architect" on its own is the old name. */
    const bare = text.match(/(?<!Solutions )(?<!Solutions\n)\bArchitect\b(?! PIN variable)/g)
    assert.ok(!bare, `${file} says "Architect" without "Solutions" ${bare ? `(${bare.length}×)` : ""}`)
    assert.ok(!/Send back|sent back|sendBack|Lock in\b|lockIn|\/submit/.test(text) || file === "README.md", `${file} still has the old lock-in or send-back flow`)
  }
  const ui = read("public/js/ui.js")
  for (const w of ["Choose your team", "Add your team", "Switch team", "Team hub", "Mission", "Scenario", "Seconds found per lap", "FIT", "In the zone", "Close", "Off target", "Not allowed", "Over the cap",
    "The standard setup", "How a provider helps", "The principle", "Each choice locks the moment you tap it. You get one go.", "Tap once to lock", "All three locked", "Need a hint?", "Next table",
    "What would have found more time", "Nothing: that is a winning setup.", "Talk it through with your Solutions Architect", "In the zone: make your case to your Solutions Architect for an upgrade", "Add upgrade",
    "Solutions Architect", "SA", "Not started", "Done", "Finished", "Not played", "Return to home"]) assert.ok(ui.includes(`"${w}"`), `ui.js lacks "${w}"`)
  assert.match(ui, /lockedCount: \(n, of = 3\) => `Locked \${n} of \${of}`/, "the Locked 1 of 3 counter")
  for (const file of publicFiles()) {
    const text = read(file)
    assert.ok(!/Optimised|Run simulation|Simulate\b|tierFor|Front-runner|Midfield|Challenger/.test(text), `${file} still has the old score, Simulate step or tiers`)
  }
  /* The pitch-and-approve flow is gone from every screen: no brief gate, no call, queue, pitch, approval, rejection or attempts. */
  for (const file of filesUnder("public/")) {
    const text = read(file)
    const old = text.match(/Call the Solutions Architect|I've read the brief|briefRead|Read the brief|Waiting for the SA|\bApproved?\b|\bapproved?\b|approval|\bReject(ed)?\b|\brejected\b|\bAttempt \d|attempts|last time|\bqueue\b|\bPitch\b|pitching|Act as|Today's setup|\/api\/(architect\/(pitch|decide|availability)|host\/queue|presence)|\/(call|brief|checkin|checkout|presence|sim)`/g)
    assert.ok(!old, `${file} still has the pitch-and-approve flow: ${old ? [...new Set(old)].join(", ") : ""}`)
    assert.ok(!/Demo mode|demoIndex|buildDemo/.test(text), `${file} still has demo mode`)
  }
  const readme = read("README.md")
  assert.ok(!/1950|`2027`|default-PIN warning|rotate the PINs|rotation/.test(readme), "the README no longer rotates PINs")
  const install = read("scripts/install-service.sh")
  assert.ok(!/read -r -s|1950|rehearsal default/.test(install), "the install script no longer prompts for PINs")
  assert.ok(install.includes(`EVENT_PIN="${DEFAULT_PINS.host}"`), "the install script sets the one event PIN")
})

test("the host PIN is hidden from every view: in no file under public/, once in the README, and typed into masked fields", () => {
  const pin = DEFAULT_PINS.host
  assert.ok(pin && DEFAULT_PINS.leader === pin && DEFAULT_PINS.race === pin, "one event PIN for the host, the SAs and the race")
  const files = filesUnder("public/")
  assert.ok(files.length > 15, "every file under public/ is checked")
  for (const file of files) assert.ok(!read(file).toLowerCase().includes(pin.toLowerCase()), `${file} shows the PIN`)
  assert.equal(read("README.md").split(pin).length - 1, 1, "the README gives the PIN value exactly once")
  const holders = read("server.mjs").split("\n").filter((line) => line.includes(pin))
  assert.ok(holders.length === 1 && holders[0].startsWith("export const DEFAULT_PINS ="), "server.mjs holds the PIN in DEFAULT_PINS only")
  const installer = read("scripts/install-service.sh").split("\n").filter((line) => line.includes(pin))
  assert.ok(installer.length === 1 && installer[0].startsWith("EVENT_PIN="), "the installer holds the PIN in EVENT_PIN only")
  for (const file of ["public/js/host.js", "public/js/raceview.js"]) {
    const text = read(file)
    const fields = text.match(/type: "password"[^}]*/g) || []
    assert.ok(fields.length > 0, `${file} has a PIN field`)
    for (const field of fields) assert.match(field, /autocomplete: "off"/, `${file}: a PIN field without autocomplete off`)
    assert.ok(!/type = "text"|reveal|Show PIN|showPin/i.test(text), `${file} can reveal the PIN`)
    assert.ok(!/[?&]pin=|searchParams\.(get|set)\("pin"/i.test(text), `${file} puts the PIN in a URL`)
  }
  const server = read("server.mjs")
  assert.ok(!/console\.\w+\([^)]*\b(pin|PINS|password)\b/.test(server), "the server never logs a PIN")
})

test("dead modules are gone", () => {
  const js = readdirSync(new URL("public/js/", root))
  for (const gone of ["architect.js", "tokenomics.js", "decisioncopy.js", "sim.js", "approval.js", "plan.js", "plandata.js", "summary.js", "demo.js", "race.js"]) assert.ok(!js.includes(gone), `${gone} should be removed`)
  for (const file of js) for (const [, path] of read(`public/js/${file}`).matchAll(/from "(?:\/js|\.)\/([\w.]+)"/g)) assert.ok(js.includes(path), `${file} imports ${path}, which does not exist`)
})

test("phases come from the shared state", () => {
  const now = 1_000_000
  const s = { settings: { budget: "standard" }, clock: { status: "open" }, race: null }
  assert.deepEqual(PHASES.map((p) => p.id), ["open", "play", "paused", "ended", "race", "finish", "readout"])
  assert.equal(phaseOf(s), "open")
  assert.ok(Number.isNaN(phaseRemainingMs(s, 0, now)), "an open session has no countdown")
  assert.equal(phaseInfo("open").idle, "No timer")
  assert.equal(phaseOf({ ...s, clock: { status: "lobby" } }), "open", "an unknown clock is an open session")
  assert.equal(phaseOf({ ...s, clock: { status: "running", endsAt: now + 1000 } }), "play")
  assert.equal(phaseRemainingMs({ ...s, clock: { status: "running", endsAt: now + 1000 } }, 0, now), 1000)
  assert.equal(phaseOf({ ...s, clock: { status: "paused", remainingMs: 5000 } }), "paused")
  assert.equal(phaseRemainingMs({ ...s, clock: { status: "paused", remainingMs: 5000 } }, 0, now), 5000)
  assert.equal(phaseOf({ ...s, clock: { status: "ended" } }), "ended")
  assert.equal(phaseOf({ ...s, clock: { status: "ended" }, race: { result: null } }), "race", "from the host's start to the classification: the lights and the laps")
  assert.equal(phaseOf({ ...s, clock: { status: "ended" }, race: { result: {} } }), "finish", "classified: the podium")
  assert.equal(phaseOf({ ...s, clock: { status: "ended" }, race: { result: {} }, readout: { startedAt: now } }), "readout")
  for (const [clock, open] of [["open", true], ["running", true], ["paused", true], ["ended", false]]) assert.equal(playOpen({ ...s, clock: { status: clock, endsAt: now + 1000 } }), open, `${clock}: tables ${open ? "open" : "locked"}`)
  assert.equal(playOpen({ ...s, race: { result: null } }), false, "the race locks every table")
})

test("the driver's page: arrow keys and thumb pads, no scrolling or zooming, the new car drawn in code, and the same physics as the server", () => {
  const page = read("public/drive.html")
  assert.match(page, /<meta name="viewport" content="[^"]*maximum-scale=1, user-scalable=no/, "the page cannot be pinch-zoomed")
  assert.ok(page.includes("up accelerates, down brakes, left and right steer"))
  for (const id of ["padSteer", "padPedals", "padGo", "padBrake", "road", "miniMap"]) assert.ok(page.includes(`id="${id}"`), `the driving view has #${id}`)
  const css = read("public/css/app.css")
  assert.match(css, /\.drive-view \{[^}]*touch-action: none;[^}]*user-select: none;/, "the driving view takes every touch itself")
  assert.match(css, /\.pad \{[^}]*touch-action: none;[^}]*user-select: none;/, "and so do the thumb pads")
  assert.match(css, /body\.touch-drive \.pad \{ display: flex; \}/, "the pads show on a touch screen only")
  assert.match(css, /body\.driving \{[^}]*overflow: hidden;[^}]*position: fixed;/, "and the page under it cannot scroll")
  const drive = read("public/js/drive.js")
  for (const name of ["carSetup", "createCar", "step", "autopilot", "brakeCue"]) assert.match(drive, new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from "/js/physics.js"`), `the driver's browser runs the shared ${name}`)
  /* Up, down, left and right; W, A, S, D; and Space still accelerates. */
  assert.match(drive, /go: \["ArrowUp", "KeyW", "Space"\], brake: \["ArrowDown", "KeyS"\], left: \["ArrowLeft", "KeyA"\], right: \["ArrowRight", "KeyD"\]/)
  assert.match(drive, /keysDown\.add\(e\.code\)\n\s+\/\* The arrow keys and Space drive the car: they never scroll the page\. \*\/\n\s+e\.preventDefault\(\)/)
  assert.ok(/pointerdown/.test(drive) && /pointermove/.test(drive) && /pointercancel/.test(drive), "thumbs are followed by pointer, so two can be down at once")
  for (const type of ["touchmove", "gesturestart", "contextmenu", "selectstart"]) assert.ok(drive.includes(`"${type}"`), `${type} is stopped while driving`)
  assert.match(drive, /matchMedia\("\(prefers-reduced-motion: reduce\)"\)/, "camera shake, the spin and the flash respect reduced motion")
  assert.ok(!/AudioContext|new Audio\(|\.play\(\)/.test(drive + read("public/js/raceview.js")), "no sound: nothing can surprise the room")
  assert.ok(!/WebSocket|EventSource/.test(drive + read("public/js/raceview.js") + read("server.mjs")), "plain HTTP requests only")
  assert.ok(!/Math\.random/.test(read("public/js/physics.js") + read("public/js/car.js") + read("public/js/raceday.js") + read("public/js/track.js")), "nothing in the race is random")
  const server = read("server.mjs")
  assert.match(server, /import \{ buildGrid, timelineFor, carAt, reportProblem, raceOver, classify, [A-Z_, ]+\} from "\.\/public\/js\/raceday\.js"/, "the server judges the race with the same modules")

  /* One drawing of the car, in code, for every screen: no image files, no real team. */
  const car = read("public/js/f1car.js")
  for (const part of ["nose", "front wing", "endplates", "wheels", "sidepods", "cockpit", "halo", "helmet", "engine cover", "rear wing"]) assert.ok(car.toLowerCase().includes(part), `the car has its ${part}`)
  assert.ok(!/\.(png|jpg|jpeg|gif|webp|svg)["'`]/.test(car) && !/<img|new Image/.test(car), "drawn in code: no image files")
  assert.ok(!/ferrari|mercedes|red bull|mclaren|williams|alpine|aston|haas|sauber|audi|cadillac/i.test(car + read("public/js/raceday.js")), "no real team is named")
  for (const file of ["drive.js", "raceview.js", "station.js", "podium.js", "readoutview.js", "host.js"]) assert.match(read(`public/js/${file}`), /from "(\/js|\.)\/f1car\.js"/, `${file} draws the same car`)
  /* The README says how to drive, in the quick start and in the race's own section. */
  const readme = read("README.md")
  assert.match(readme.slice(0, readme.indexOf("## What Podium is")), /arrow keys on a laptop or two thumbs on a phone/, "the quick start says how to drive")
  for (const w of ["**Up** accelerates", "**Down** brakes", "**Left** and **Right** steer", "**W A S D**", "racing line", "run-off strip", "barrier", "**Nobody\n  retires:**", "front wing", "public/js/f1car.js"]) assert.ok(readme.includes(w), `the README lacks "${w}"`)
  /* Computer cars and contact: said in the README, on the waiting screen and in the instructions, in the same words as the game uses. */
  const flat = readme.replace(/\s+/g, " ")
  for (const w of ["**Computer cars.**", "ten teams get two, three teams get nine", "Beat 7 of 9 computer cars", "**Other cars on the road.**", "a car that is run into from behind loses nothing", "among the teams", "`format` is 4"]) assert.ok(flat.includes(w), `the README lacks "${w}"`)
  for (const c of COMPUTER_CARS) assert.ok(flat.includes(c.name), `the README does not name ${c.name}`)
  const instructions = read("public/js/ui.js")
  for (const w of ["grey computer cars that fill the grid", "A car that runs into you costs you nothing", "how many computer cars you beat", "ten teams get two, three teams get nine", "take no points and no place on the podium"]) assert.ok(instructions.includes(w), `the instructions lack "${w}"`)
  assert.match(drive, /Twelve cars race: the teams, and grey computer cars that fill the grid/, "the waiting screen says who else is racing")
  assert.match(read("HOSTING.md"), /full grid of twelve[^|]*2\.3–3\.4 ms each/, "the hosting notes give the measured cost of a full grid")
  assert.ok(!/CAR_PATH/.test(read("public/js/raceview.js")), "the projector no longer uses the old side view")
})

test("no screen marks a setting as right, wrong or in use today, and nothing names the setting of an open dial", () => {
  const board = read("public/js/board.js")
  assert.ok(!/seg-today|seg-fia|seg-ghost|[od]\.today\b|todayDisplay|illegal|Breaks FIA|d\.why|d\.how/.test(board), "the dial shows a setting's name, sentence and figures and nothing else")
  assert.match(board, /el\("b", \{ class: "opt-name" \}, o\.name\), el\("span", \{ class: "opt-text" \}, o\.text\), el\("small", \{ class: "opt-fact" \}, o\.fact\)/)
  assert.ok(!/\.today\b|d\.why|d\.how|\.fiaText|\.illegal/.test(read("public/js/station.js").replace(/first\.(why|how)/g, "")), "the table screen reads no standard-setup marker")
  assert.ok(!/seg-today|seg-fia|seg-ghost|\.dial-why|\.dial-how/.test(read("public/css/app.css")), "and the stylesheet has no style for one")
  /* A board with nothing locked: every scene label is hidden, so the labels below belong to locked dials only. */
  const scene = read("public/js/scene.js")
  assert.match(scene, /sceneLabels\(board\)\.filter\(\(l\) => has\(l\.dial\)\)/, "a scene label shows only once its dial is locked")
  for (const name of ['has("location")', 'has("vendor")', 'has("payment")', 'has("support")', 'has("path")']) assert.ok(scene.includes(name), `the scene names a setting only when ${name}`)
})

test("the landing page puts the four tables first with four short how-to lines; it and the README describe the simplified game", () => {
  const home = read("public/index.html")
  for (const w of ["Pick your table", "Nothing to set up", "Add your team", "mission card", "locks the moment you tap it", "principle", "seconds found per lap", "race", "Team hub", "Projector", "Host controls"]) assert.ok(home.includes(w), `index.html lacks "${w}"`)
  assert.ok(home.indexOf('id="stations"') < home.indexOf('id="howToPlay"') && home.indexOf('id="howToPlay"') < home.indexOf('id="hostLink"'), "tables first, then how to play, then the small links")
  const steps = home.slice(home.indexOf('id="howToPlay"'), home.indexOf("</ol>")).match(/<li>/g) || []
  assert.equal(steps.length, 4, "four how-to lines")
  assert.ok(!/setup wizard|lobby|Start the brief|session plan/i.test(home), "the landing page has no host-run steps")
  const readme = read("README.md")
  for (const w of ["FIT", "Tight", "Generous", "the standard setup", "how a provider helps", "Seconds found per lap", "wind tunnel", "lap-time ladder", "Solutions Architect", "mission card", "Need a hint?", "Next table", "Add upgrade", "What we learned",
    "Add your team", "No timer", "Start timer", "Reset timer", "the host PIN", "Restart the experience", "/api/teams", "/api/architect/upgrade", "/api/host/timer", "/api/host/team", "/api/host/budget", "PORT=8181"]) assert.ok(readme.includes(w), `README lacks "${w}"`)
  assert.ok(!/\/api\/host\/setup|\/api\/host\/phase|setup wizard|Start the brief|briefDone|Demo mode|8090/i.test(readme), "the README no longer describes host setup, host-run phases, demo mode or the old spare port")
  for (const file of filesUnder("public/")) assert.ok(!/\/api\/host\/(setup|phase)\b/.test(read(file)), `${file} still calls a removed host route`)
  for (const file of ["server.mjs", "start.command", "README.md", "HOSTING.md"]) assert.ok(!/\b8090\b/.test(read(file)), `${file} still suggests port 8090`)
  /* The instructions describe the new flow for every role. */
  const ui = read("public/js/ui.js")
  for (const w of ["mission card", "Each choice locks the moment you tap it", "Next table", "upgrade worth 1–2%", "Add upgrade", "progress grid", "ticker", "What we learned",
    "Enter the race", "Take the wheel", "Up accelerates, Down brakes", "Left and Right steer", "steering pad", "hold GO", "slide down to BRAKE", "the car brakes for you", "A crash costs about four seconds", "Nobody is out of the race", "autopilot", "Start race", "Free seat", "five red lights", "timing tower"]) assert.ok(ui.includes(w), `the instructions lack "${w}"`)
})

test("every scene label is 8 words or fewer, names its dial and quotes the seconds that dial found", () => {
  for (const station of C.STATIONS) {
    for (const b of allBoards(station.id)) {
      const labels = sceneLabels(b)
      assert.equal(labels.length, 3, `${station.id}: one label per dial`)
      for (const l of labels) {
        assert.ok(l.text.split(/\s+/).length <= 8, `${station.id} label too long: "${l.text}"`)
        if (b.choices[l.dial] === C.decision(l.dial).today) assert.ok(!/\(\S+ s\)$/.test(l.text), `a dial at today's setting claims no seconds: "${l.text}"`)
      }
    }
  }
  const ref = boardFor("dc", C.REFERENCE_BUILD)
  assert.match(sceneLabels(ref).find((l) => l.dial === "cooling").text, /^Liquid cooling: GPUs at 100% \(\+0\.\d\d s\)$/)
})
