/**
 * The real pages in a real (headless) Chrome, from a brand-new empty game with no host action: a
 * team adds itself, reads the mission card, makes three one-shot choices and gets its verdict; the
 * hub, the projector, the Solutions Architect's phone and the host controls all follow. The page
 * never moves while polling or locking, and nothing marks a setting as right, wrong or in use today.
 * Skipped when Chrome is not installed (set PODIUM_CHROME to point at one).
 */
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp, DEFAULT_PINS } from "../server.mjs"
import * as C from "../public/js/catalog.js"
import { findChrome, launchChrome } from "./helpers/chrome.js"

const chromeBinary = findChrome()
const skip = chromeBinary ? false : "Chrome is not installed (set PODIUM_CHROME)"
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const IPAD = { width: 820, height: 1180 }
const PHONE = { width: 390, height: 844 }
const PROJECTOR = { width: 1280, height: 800 }

let server
let base
let dir
let app
let chrome

before(async () => {
  if (skip) return
  dir = await mkdtemp(join(tmpdir(), "podium-browser-"))
  app = createApp({ dataDir: dir, env: {} })
  server = createServer(app.handle)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${server.address().port}`
  chrome = await launchChrome(IPAD)
})

after(async () => {
  if (skip) return
  await chrome?.close()
  app?.close()
  if (server) await new Promise((resolve) => server.close(resolve))
  if (dir) await rm(dir, { recursive: true, force: true })
})

async function post(path, body, pin, station) {
  const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(pin ? { "x-pin": pin } : {}), ...(station ? { "x-station": station } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const stateNow = () => fetch(`${base}/api/state`).then((r) => r.json())
const count = (page, selector) => page.evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
const text = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent || ""`)
const disabled = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.disabled`)
const scrollY = (page) => page.evaluate("window.scrollY")
/** Lock a table through the API, one dial at a time. */
async function lock(teamId, station, choices) {
  let last
  for (const [key, value] of Object.entries(choices)) last = await post(`/api/teams/${teamId}/choices`, { station, choices: { [key]: value } })
  return last
}

test("the table, from an empty game: add your team → mission card → nothing selected or marked → the hint → three locks, the page holding still → the verdict → the hub and the projector", { skip, timeout: 90_000 }, async () => {
  const page = await chrome.page()
  const station = C.byId(C.STATIONS, "compute")
  try {
    /* A brand-new game: no host has done anything, no timer, no teams. */
    const fresh = await stateNow()
    assert.equal(fresh.teams.length, 0, "the game starts with no teams")
    assert.equal(fresh.clock.status, "open", "and no timer")

    /* Add your team: type a name, tap once, and the table is open. */
    await page.goto(`${base}/station.html?station=compute`)
    await page.waitFor(`document.getElementById("teamName")`, 8000, "the Add your team box")
    assert.ok((await text(page, "#noTeams")).includes("No teams yet"), "an empty list says so")
    assert.ok((await text(page, "#addTeamBox")).includes("Add your team"))
    assert.equal(await count(page, 'input[type="password"]'), 0, "no PIN is asked for at the table")
    assert.equal(await text(page, "#timer"), "No timer", "the header shows the untimed session")
    await page.click("#addTeam")
    await page.waitFor(`(document.getElementById("addTeamError")?.textContent || "").includes("Type a team name first")`, 8000, "the empty-name message")
    assert.equal((await stateNow()).teams.length, 0, "an empty name adds nobody")
    await page.type("#teamName", "  Red  ")
    await page.click("#addTeam")
    await page.waitFor(`document.getElementById("missionCard") && document.querySelectorAll("#tableBoard .dial").length === 3`, 8000, "the table: mission card and three dials")
    assert.deepEqual((await stateNow()).teams.map((t) => [t.id, t.name]), [["t1", "Red"]], "the team is on the server, trimmed")
    assert.equal(await count(page, ".tab, #readBrief, #briefGate"), 0, "no Brief, Tune and Pitch tabs, and no brief to read first")

    /* A second iPad sees Red in its list, and a second team adds itself there: no host involved. */
    const other = await chrome.page()
    try {
      await other.goto(`${base}/station.html?station=dc`)
      await other.waitFor(`document.querySelector('[data-team="t1"]')`, 8000, "Red on the other iPad")
      await other.type("#teamName", "red")
      await other.click("#addTeam")
      await other.waitFor(`(document.getElementById("addTeamError")?.textContent || "").includes("already a team called")`, 8000, "the duplicate-name message")
      await other.type("#teamName", "Blue")
      await other.click("#addTeam")
      await other.waitFor(`document.getElementById("missionCard")`, 8000, "Blue's table")
      assert.equal(await text(other, "#stationName"), "Datacenter & Power", "a table iPad goes straight to its table once the team is chosen")
      assert.deepEqual((await stateNow()).teams.map((t) => t.name), ["Red", "Blue"])
      assert.deepEqual(other.errors, [], "no JavaScript errors on the second iPad")
    } finally {
      await other.close()
    }

    /* The mission card: the problem, the targets and the caps, with the rules in small print. The strip says who the team is. */
    assert.equal(await text(page, "#missionProblem"), station.problem)
    for (const t of station.targets) assert.ok((await text(page, "#missionTargets")).includes(t.card), `the card names the target "${t.card}"`)
    assert.match(await text(page, "#missionCaps"), /CapEx \$3\.6M · OpEx \$500k a year · power 400 kW/)
    assert.ok((await text(page, "#missionRules")).includes("FIA 2.4"), "the rules are on the card")
    assert.ok((await text(page, "#teamStrip")).includes("Red"), "the strip names the team")
    assert.equal(await count(page, "#teamStrip .strip-tile"), 4, "and shows the four tables")
    assert.ok((await text(page, '#teamStrip .strip-tile[data-station="compute"]')).includes("Not started"))
    assert.ok(await page.evaluate(`document.getElementById("missionCard").getBoundingClientRect().bottom < innerHeight`), "the mission card is on screen without scrolling")

    /* Nothing is selected, and nothing marks a setting as right, wrong or in use today. */
    assert.equal(await count(page, "#tableBoard .seg-btn"), 9)
    assert.equal(await count(page, ".seg-btn.on"), 0, "nothing is selected when the table opens")
    assert.equal(await count(page, ".dial.open"), 3, "all three dials are open")
    assert.equal(await text(page, '[data-dial="size"] .dial-setting'), "Tap once to lock")
    assert.equal(await text(page, ".lock-count"), "Locked 0 of 3")
    assert.ok((await text(page, ".lock-row")).includes("Each choice locks the moment you tap it"), "the one-line rule is next to the counter")
    const options = await page.evaluate(`[...document.querySelectorAll("#tableBoard .seg-btn")].map((b) => {
      const s = getComputedStyle(b)
      return { id: b.dataset.option, text: b.textContent, parts: [...b.children].map((c) => c.className).join(" "), look: [s.backgroundColor, s.borderTopColor, s.borderTopStyle, s.opacity, s.color, getComputedStyle(b.querySelector(".opt-name")).fontWeight].join("|"), h: b.getBoundingClientRect().height }
    })`)
    for (const o of options) {
      assert.ok(!/today|current|FIA \d|breaks|banned|illegal|recommended|✓|★/i.test(o.text.replace(/% of the FIA cap/, "")), `the setting "${o.text}" carries a marker or a judgement`)
      assert.equal(o.parts, "opt-name opt-text opt-fact seg-lock", "a setting is its name, one sentence and its figures")
      assert.equal(o.look, options[0].look, `"${o.id}" is styled like every other setting`)
      assert.ok(o.h >= 44, `"${o.id}" is a ${o.h}px tap target`)
    }
    assert.equal(await count(page, ".seg-today, .seg-fia, .seg-ghost, .dial-why, .dial-how"), 0, "no today marker, FIA tag or advice on a dial")
    assert.equal(await count(page, "#tableBoard .scene-label"), 0, "the scene names no dial's setting before it is locked")
    assert.equal(await count(page, "#tableBoard .chip.fia"), 0)
    assert.ok(!/would (fix|bring)/.test(await text(page, "#tableBoard")), "no fix-it advice while choices are open")
    assert.equal(await text(page, "#tableBoard .fit-hint"), "The board's own advice appears once all three are locked.")

    /* Need a hint? opens the brief over the page and closes again: no navigation, no scrolling, no gate. */
    await page.evaluate(`window.scrollTo(0, 420); true`)
    await sleep(300)
    const beforeHint = await scrollY(page)
    const address = await page.evaluate("location.href")
    await page.click("#hintBtn")
    await page.waitFor(`document.getElementById("hintDrawer")`, 5000, "the hint drawer")
    assert.ok((await text(page, "#hintDrawer")).includes("Words to know"), "the brief is in the drawer")
    assert.ok(!/a breach of FIA|banned|sized to the FIA|well past/.test(await text(page, "#hintDrawer")), "the hint gives no per-setting verdicts")
    assert.equal(await scrollY(page), beforeHint, "opening the hint did not move the page")
    await page.click("#hintClose")
    await page.waitFor(`!document.getElementById("hintDrawer")`, 5000, "the hint to close")
    assert.equal(await scrollY(page), beforeHint, "closing it did not either")
    assert.equal(await page.evaluate("location.href"), address, "and the address never changed")

    /* Scrolling: the page stays where the reader left it across several polls. */
    await page.evaluate(`window.scrollTo(0, document.documentElement.scrollHeight); true`)
    await sleep(300)
    const before = await scrollY(page)
    assert.ok(before > 300, `the page scrolled (${before}px)`)
    await sleep(3200)
    const afterPolls = await scrollY(page)
    assert.ok(Math.abs(afterPolls - before) <= 2, `the page stayed put while polling (${before} → ${afterPolls})`)

    /* One tap locks the dial; a second tap on the same dial changes nothing; the layout does not shift. */
    const top = () => page.evaluate(`document.querySelector('[data-dial="chips"]').getBoundingClientRect().top`)
    const chipsTop = await top()
    await page.click('[data-dial="size"] .seg-btn[data-option="medium"]')
    await page.waitFor(`document.querySelector('[data-dial="size"] .seg-btn[data-option="medium"].on') && document.querySelector(".lock-count").textContent === "Locked 1 of 3"`, 8000, "the lock to show")
    assert.ok((await text(page, '[data-dial="size"] .dial-setting')).includes("16 nodes"), "the setting line shows the locked choice")
    assert.equal(await disabled(page, '[data-dial="size"] .seg-btn[data-option="large"]'), true, "the other settings are disabled")
    await page.evaluate(`document.querySelector('[data-dial="size"] .seg-btn[data-option="large"]').dispatchEvent(new MouseEvent("click", { bubbles: true })); true`)
    await sleep(1300)
    assert.equal(await count(page, '[data-dial="size"] .seg-btn.on'), 1)
    assert.ok(await page.evaluate(`document.querySelector('[data-dial="size"] .seg-btn[data-option="medium"]').classList.contains("on")`), "the first tap stands")
    const refused = await post("/api/teams/t1/choices", { station: "compute", choices: { size: "large" } })
    assert.equal(refused.status, 409, "the server refuses a second choice on a locked dial")
    assert.match(refused.json.error, /That choice is locked/)
    assert.equal((await stateNow()).teams[0].choices.size, "medium")
    assert.ok(Math.abs((await scrollY(page)) - afterPolls) <= 2, "locking a dial did not move the page")
    assert.ok(Math.abs((await top()) - chipsTop) <= 1, "nor shift the next dial under the finger")
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("#tableBoard .scene-label")].map((l) => l.dataset.dial)`), ["size"], "the scene now labels the locked dial, and only that one")
    await page.click('[data-dial="chips"] .seg-btn[data-option="cpu"]')
    await page.waitFor(`document.querySelector(".lock-count").textContent === "Locked 2 of 3"`, 8000, "the second lock")
    assert.ok(Math.abs((await scrollY(page)) - afterPolls) <= 2, "the second lock did not move the page")
    assert.ok((await text(page, '#teamStrip .strip-tile[data-station="compute"]')).includes("2 of 3"), "the strip counts the locks")

    /* The third lock is the verdict, at once and at the top of a new screen. */
    await page.click('[data-dial="storage"] .seg-btn[data-option="parallel"]')
    await page.waitFor(`document.getElementById("verdict")`, 8000, "the verdict")
    assert.equal(await text(page, "#verdictSeconds"), "0.31 s")
    assert.equal(await text(page, "#verdictStatus"), "In the zone")
    assert.equal(await count(page, "#verdict .verdict-hero .fit-svg"), 1, "with the FIT ring")
    assert.equal(await count(page, "#verdictTargets li.ok"), 6, "three targets and three caps, each hit")
    assert.ok((await text(page, "#verdictTargets")).includes("Design cycles a week: 12"))
    assert.ok((await text(page, "#foundMore")).includes("Nothing: that is a winning setup."), "the model's advice is revealed now")
    assert.ok((await text(page, "#principle")).includes(station.lesson.why) && (await text(page, "#principle")).includes(station.lesson.provider), "the principle")
    assert.ok((await text(page, "#saQuestion")).includes("Talk it through with your Solutions Architect") && (await text(page, "#saQuestion")).includes(station.question))
    assert.equal(await text(page, "#makeYourCase"), "In the zone: make your case to your Solutions Architect for an upgrade")
    assert.match(await text(page, "#verdictStanding"), /^P1 of 2 · 0\.31 s found per lap · 1 of 4 tables done$/)
    assert.equal(await text(page, "#nextTable"), "Next table")
    assert.equal(await count(page, "#tableBoard"), 0, "the dials are gone: nothing reopens")
    assert.equal(await scrollY(page), 0, "the verdict starts at the top")
    const done = await stateNow()
    assert.equal(done.teams[0].finished.compute.inZone, true, "the table counted the moment the third choice locked")
    assert.equal(done.recent[0].text, "Red found 0.31 s at CFD Supercomputer")

    /* The verdict is still there after a reload, and the hub shows the table done. */
    await page.goto(`${base}/station.html?station=compute`)
    await page.waitFor(`document.getElementById("verdict")`, 8000, "the verdict after a reload")
    assert.equal(await text(page, "#verdictSeconds"), "0.31 s")
    await sleep(800)
    await page.click("#nextTable")
    await page.waitFor(`document.getElementById("hub")`, 8000, "the team hub")
    assert.equal(await text(page, "#hubTeam"), "Red")
    assert.equal(await text(page, "#hubSeconds"), "0.31 s")
    assert.equal(await text(page, "#hubPosition"), "P1")
    assert.equal(await text(page, "#hubDone"), "1 of 4")
    assert.equal(await count(page, "#hubTiles .hub-tile"), 4)
    assert.ok((await text(page, '.hub-tile[data-station="compute"]')).includes("Done · 0.31 s"))
    assert.ok((await text(page, '.hub-tile[data-station="oem"]')).includes("Not started"))
    assert.match(await text(page, "#hubNextBtn"), /^Next: /, "one obvious next action")
    assert.equal(await text(page, "#switchTeam"), "Switch team")
    await page.click('.hub-tile[data-station="oem"]')
    await page.waitFor(`document.getElementById("missionCard") && document.getElementById("stationName").textContent === "OEMs"`, 8000, "a hub tile to open its table")
    await page.click("#stripHub")
    await page.waitFor(`document.getElementById("hub")`, 8000, "the strip to lead back to the hub")
    await page.click('.hub-tile[data-station="compute"]')
    await page.waitFor(`document.getElementById("verdict")`, 8000, "a finished table to open on its verdict")

    /* The projector: the ladder and the ticker show the result. */
    const projector = await chrome.page(PROJECTOR)
    try {
      await projector.goto(`${base}/race.html`)
      await projector.waitFor(`document.querySelector('.lane[data-team="t1"] .lane-sec')?.textContent === "−0.31 s"`, 8000, "Red's car on the ladder")
      assert.equal(await text(projector, '.lane[data-team="t1"] .lane-done'), "1/4", "tables finished per team")
      assert.equal(await text(projector, '.lane[data-team="t1"] .lane-pos'), "1")
      assert.equal(await text(projector, '.lane[data-team="t2"] .lane-sec'), "0.00 s")
      assert.ok((await text(projector, "#resultsTicker")).includes("Red found 0.31 s at CFD Supercomputer"), "the ticker shows the latest result")
      /* A result elsewhere moves the ladder and leads the ticker without a reload. */
      await lock("t2", "network", { link: "redundant", path: "crossconnect", garage: "umbilical" })
      await projector.waitFor(`document.querySelector('.lane[data-team="t2"] .lane-pos')?.textContent === "1"`, 8000, "Blue to take the lead")
      assert.ok((await text(projector, "#resultsTicker .ev")).includes("Blue found 0.32 s at Connectivity"), "newest first")
      assert.deepEqual(projector.errors, [], "no JavaScript errors on the projector")
    } finally {
      await projector.close()
    }
    await page.waitFor(`document.getElementById("verdictStanding").textContent.startsWith("P2 of 2")`, 8000, "the verdict's standing to follow the ladder")
    assert.deepEqual(page.errors, [], "no JavaScript errors on the table")
  } finally {
    await page.close()
  }
})

test("a verdict that is not allowed says why and what would have found more time; the SA adds an upgrade from a phone and the team's verdict celebrates", { skip, timeout: 90_000 }, async () => {
  const pin = DEFAULT_PINS.leader
  const team = await chrome.page()
  const sa = await chrome.page(PHONE)
  try {
    /* Blue finishes Datacenter & Power in the zone; a third team finishes it with no backup. */
    assert.equal((await lock("t2", "dc", { location: "colo", cooling: "liquid", power: "cap85" })).json.finished.inZone, true)
    assert.equal((await post("/api/teams", { name: "Green" })).json.team.id, "t3")
    assert.equal((await lock("t3", "dc", { location: "cheap", cooling: "air", power: "boost" })).json.finished.status, "fia")

    await team.goto(`${base}/station.html?station=dc`)
    await team.waitFor(`document.querySelector('[data-team="t2"]')`, 8000, "the team list")
    await team.click('[data-team="t2"]')
    await team.waitFor(`document.getElementById("verdict")`, 8000, "Blue's verdict: the table is finished, so it opens on it")
    assert.equal(await text(team, "#verdictSeconds"), "0.31 s")
    assert.ok(await count(team, "#makeYourCase"), "an in-zone table invites the team to make its case")
    assert.equal(await count(team, 'input[type="password"]'), 0, "the PIN is never typed on a team iPad")

    /* The SA signs in on a phone with the PIN and a table, and sees the teams that have finished it. */
    await sa.goto(`${base}/host.html`)
    await sa.waitFor(`document.getElementById("pinInput")`, 8000, "the PIN field")
    await sa.type("#pinInput", pin)
    await sa.type("#architectTable", "dc")
    await sa.click("#saLoginGo")
    await sa.waitFor(`document.querySelectorAll("#saCards .sa-card").length === 2`, 8000, "the two teams that finished Datacenter & Power")
    assert.equal(await count(sa, "#hostControls"), 0, "an SA sees their table, not the host controls")
    assert.ok((await text(sa, "#saHead")).includes(C.byId(C.STATIONS, "dc").question), "with the question to ask")
    const blue = '#saCards .sa-card[data-team="t2"]'
    assert.ok((await text(sa, blue)).includes("In the zone") && (await text(sa, blue)).includes("0.31 s"))
    for (const name of ["Colo near the factory", "Direct-to-chip liquid", "Capped at 85%"]) assert.ok((await text(sa, blue)).includes(name), `the SA sees the choice "${name}"`)
    const green = '#saCards .sa-card[data-team="t3"]'
    assert.match(await text(sa, `${green} .sa-why`), /Not in the zone, so no upgrade: .*FIA 4\.1/)
    assert.equal(await count(sa, `${green} [data-upgrade-for]`), 0, "a table that is not in the zone has no upgrade action")
    assert.ok(await sa.evaluate(`document.documentElement.scrollWidth <= innerWidth + 1`), "the SA view fits a phone")

    /* Add upgrade: the table's features, one tap to add one. */
    await sa.click(`${blue} [data-upgrade-for="t2"]`)
    await sa.waitFor(`document.getElementById("upgradeDialog")`, 5000, "the upgrades")
    assert.equal(await count(sa, "#upgradeDialog .upgrade-option"), C.UPGRADES.dc.length)
    const chosen = C.UPGRADES.dc[0]
    await sa.click(`#upgradeDialog [data-upgrade="${chosen.id}"]`)
    await sa.waitFor(`document.querySelector('${blue} .upgrade-tag')`, 8000, "the upgrade on the SA's card")
    assert.equal(await text(sa, `${blue} .upgrade-tag`), C.upgradeLabel(chosen))
    assert.equal(await count(sa, `${blue} [data-upgrade-for]`), 0, "one upgrade per team per table")
    assert.equal((await stateNow()).teams[1].upgrades.dc.id, chosen.id)
    assert.equal(await sa.evaluate(`(document.documentElement.outerHTML + location.href).includes(${JSON.stringify(pin)})`), false, "the PIN is nowhere on the SA's screen")

    /* The team's verdict shows it arrive, with a small celebration, and the seconds move. */
    await team.waitFor(`document.getElementById("upgradeEarned")?.classList.contains("celebrate")`, 8000, "the upgrade on the team's verdict")
    assert.ok((await text(team, "#upgradeEarned")).includes(C.upgradeLabel(chosen)))
    assert.equal(await text(team, "#verdictSeconds"), (0.31 + C.upgradeSeconds(chosen.gain)).toFixed(2) + " s")
    assert.equal(await count(team, "#makeYourCase"), 0)

    /* Green's verdict: not allowed, why, and what would have found more time. */
    const other = await chrome.page()
    try {
      await other.goto(`${base}/station.html?station=dc`)
      await other.waitFor(`document.querySelector('[data-team="t3"]')`, 8000, "the team list")
      await other.click('[data-team="t3"]')
      await other.waitFor(`document.getElementById("verdict")`, 8000, "Green's verdict")
      assert.equal(await text(other, "#verdictStatus"), "Not allowed")
      assert.equal(await text(other, "#verdictSeconds"), "0.00 s")
      assert.ok((await text(other, "#verdictTargets")).includes("FIA 4.1"))
      assert.ok((await text(other, "#foundMore")).includes("Where it lives: Colo near the factory instead of Cheap-power region"), "the better setting is named now")
      assert.ok((await text(other, "#foundMore")).includes("How a provider helps"))
      assert.equal(await count(other, "#makeYourCase, #upgradeEarned"), 0, "no upgrade is on offer")
      assert.deepEqual(other.errors, [], "no JavaScript errors on a not-allowed verdict")
    } finally {
      await other.close()
    }
    assert.deepEqual(team.errors, [], "no JavaScript errors on the team's verdict")
    assert.deepEqual(sa.errors, [], "no JavaScript errors on the SA's phone")
  } finally {
    await team.close()
    await sa.close()
  }
})

test("host controls: one masked PIN field → the progress grid → an upgrade → the timer without moving a table → the race, the readouts and What we learned; the PIN is on no screen", { skip, timeout: 90_000 }, async () => {
  const pin = DEFAULT_PINS.host
  const host = await chrome.page(PROJECTOR)
  const table = await chrome.page()
  const projector = await chrome.page(PROJECTOR)
  const confirmYes = async (page) => {
    await page.waitFor(`document.querySelector(".drawer.confirm .btn.danger")`, 5000, "the confirmation")
    await page.click(".drawer.confirm .btn.danger")
  }
  const shows = (page) => page.evaluate(`(document.documentElement.outerHTML + location.href).includes(${JSON.stringify(pin)})`)
  try {
    /* Red sits at a table it has not played, scrolled down, while the host works the timer. */
    await table.goto(`${base}/station.html?station=oem`)
    await table.waitFor(`document.querySelector('[data-team="t1"]')`, 8000, "the team list")
    await table.click('[data-team="t1"]')
    await table.waitFor(`document.querySelectorAll("#tableBoard .dial").length === 3`, 8000, "three dials")
    await table.evaluate(`window.scrollTo(0, document.documentElement.scrollHeight); true`)
    await sleep(300)
    const scrolled = await scrollY(table)
    const headerHeight = () => table.evaluate(`document.querySelector(".topbar").getBoundingClientRect().height`)
    const idleHeight = await headerHeight()

    /* The host page opens on a single masked PIN field. */
    await host.goto(`${base}/host.html`)
    await host.waitFor(`document.getElementById("pinInput")`, 8000, "the PIN field")
    assert.equal(await count(host, 'input[type="password"]'), 1, "one PIN field")
    assert.equal(await host.evaluate(`document.getElementById("pinInput").getAttribute("autocomplete")`), "off")
    assert.equal(await count(host, "#hostControls"), 0, "nothing is shown before the PIN")
    await host.type("#pinInput", "not-the-pin")
    await host.click("#loginGo")
    await host.waitFor(`[...document.querySelectorAll(".toast")].some((t) => t.textContent === "Wrong PIN")`, 5000, "the Wrong PIN message")
    assert.equal(await count(host, "#hostControls"), 0, "a wrong PIN opens nothing")
    await host.type("#pinInput", pin)
    await host.click("#loginGo")
    await host.waitFor(`document.getElementById("hostControls") && document.getElementById("startTimer")`, 8000, "the host controls")
    assert.equal(await text(host, "#bigTimer"), "No timer")
    assert.equal(await host.evaluate(`document.getElementById("timerMinutes").value`), "40", "the timer offers 40 minutes")
    assert.ok(await count(host, "#teamAdmin [data-team-name]") >= 3, "the teams that added themselves are listed")
    assert.ok(!/Demo mode|Pitch queues|Approvals|Act as/.test(await text(host, "#hostControls")), "no demo mode, queues or approvals")

    /* The progress grid: teams by tables, with seconds, FIT, upgrades, totals and positions. */
    assert.equal(await count(host, "#progressGrid tbody tr"), 3)
    assert.ok((await text(host, '[data-cell="t1-compute"]')).includes("0.31 s"))
    assert.ok((await text(host, '[data-cell="t1-oem"]')).includes("Not started"))
    assert.ok((await text(host, '[data-cell="t2-dc"]')).includes(C.upgradeLabel(C.UPGRADES.dc[0])), "the SA's upgrade shows in the grid")
    assert.ok((await text(host, '[data-cell="t3-dc"]')).includes("Not allowed"))
    assert.equal(await count(host, '[data-cell="t3-dc"] [data-upgrade-for]'), 0)
    assert.match(await text(host, '#progressGrid tr[data-team="t2"]'), /^P1/, "each row carries the team's position")

    /* The host can add an upgrade at any table. */
    await host.click('[data-upgrade-for="t1-compute"]')
    await host.waitFor(`document.getElementById("upgradeDialog")`, 5000, "the upgrades")
    await host.click(`#upgradeDialog [data-upgrade="${C.UPGRADES.compute[1].id}"]`)
    await host.waitFor(`document.querySelector('[data-cell="t1-compute"] .upgrade-tag')`, 8000, "the upgrade in the grid")
    assert.equal((await stateNow()).teams[0].upgrades.compute.id, C.UPGRADES.compute[1].id)
    await table.waitFor(`document.querySelector('#teamStrip .strip-tile[data-station="compute"]').textContent.includes("0.34 s")`, 8000, "the strip to show the upgraded table")

    /* Start timer: the tables count down, in the same header, at the same scroll position. */
    await host.click("#startTimer")
    await host.waitFor(`/^(39|40):\\d\\d$/.test(document.getElementById("bigTimer").textContent) && document.getElementById("pauseTimer")`, 8000, "the countdown")
    await table.waitFor(`/^(39|40):\\d\\d$/.test(document.getElementById("timer").textContent)`, 8000, "the countdown on the table")
    assert.equal((await stateNow()).clock.status, "running")
    assert.ok(Math.abs((await headerHeight()) - idleHeight) < 1, "the table header kept its height when the timer started")
    assert.ok(Math.abs((await scrollY(table)) - scrolled) <= 2, "starting the timer did not move the table")

    /* Reset timer: back to an untimed, open session. */
    await host.click("#resetTimer")
    await confirmYes(host)
    await host.waitFor(`document.getElementById("bigTimer").textContent === "No timer" && document.getElementById("startTimer")`, 8000, "the timer reset")
    await table.waitFor(`document.getElementById("timer").textContent === "No timer"`, 8000, "No timer on the table again")
    assert.equal((await stateNow()).clock.status, "open")
    assert.ok(Math.abs((await scrollY(table)) - scrolled) <= 2, "resetting the timer did not move the table")

    /* The race runs at any time, with no timer; then the readouts, ending on What we learned. */
    await projector.goto(`${base}/race.html`)
    await projector.waitFor(`document.getElementById("lapLadder")`, 8000, "the ladder")
    await host.click("#hostRunRace")
    await confirmYes(host)
    await host.waitFor(`document.getElementById("showReadouts") && document.getElementById("clearRace")`, 8000, "the race to have run")
    const raced = await stateNow()
    assert.equal(raced.race.result.results.length, raced.teams.length, "every team raced")
    await table.waitFor(`(document.getElementById("bannerSlot")?.textContent || "").includes("The race has run")`, 8000, "the table to lock")
    await projector.waitFor(`document.getElementById("timingTower") && document.getElementById("skipRace")`, 8000, "the race on the projector")
    await projector.click("#skipRace")
    await projector.waitFor(`document.getElementById("podium")`, 8000, "the podium")
    await host.click("#showReadouts")
    await projector.waitFor(`document.getElementById("readoutChooser")`, 12_000, "the readouts on the projector")
    assert.ok(!/approved|Attempt/i.test(await text(projector, ".readout")), "readouts speak of finished and not played")
    assert.match(await text(projector, ".readout-head"), /\d of 4 tables finished/)
    await projector.click("#learnedChip")
    await projector.waitFor(`document.querySelectorAll("#learned .learned-card").length === 4`, 8000, "What we learned")
    assert.ok((await text(projector, '#learned [data-station="dc"]')).includes("1 of 2 teams finished in the zone"))
    assert.ok((await text(projector, '#learned [data-station="compute"]')).includes(C.byId(C.STATIONS, "compute").lesson.why))

    assert.equal(await shows(host), false, "the PIN is nowhere on the host page or in its address")
    assert.equal(await shows(table), false, "nor on the table")
    assert.equal(await shows(projector), false, "nor on the projector")
    assert.equal(JSON.stringify(raced).includes(pin), false, "nor in the shared state")
    assert.deepEqual(host.errors, [], "no JavaScript errors on the host controls")
    assert.deepEqual(table.errors, [], "no JavaScript errors on the table")
    assert.deepEqual(projector.errors, [], "no JavaScript errors on the projector")
  } finally {
    await host.close()
    await table.close()
    await projector.close()
  }
})
