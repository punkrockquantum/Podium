/**
 * Linked games in a real (headless) Chrome, with three real servers on free ports: a main host
 * and two linked computers, their link loops running as `node server.mjs` runs them. A team adds
 * itself and finishes a table on one computer; the main host's projector and the other computer's
 * hub show it; the main host stops, play carries on and the indicator says a change is waiting,
 * with nothing on the page moving; the main host comes back on the same data and the change
 * arrives. Skipped when Chrome is not installed (set PODIUM_CHROME to point at one).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp, DEFAULT_PINS } from "../server.mjs"
import { startLink } from "../link.mjs"
import { findChrome, launchChrome, PATIENCE } from "./helpers/chrome.js"

const skip = findChrome() ? false : "Chrome is not installed (set PODIUM_CHROME)"
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const IPAD = { width: 820, height: 1180 }
const PROJECTOR = { width: 1280, height: 800 }
const text = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent || ""`)
const count = (page, selector) => page.evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`)

/** A game on a real port of this machine. `mainHost` makes it a computer that can be linked, with its link loop running. */
async function serve({ dir, mainHost, port = 0 }) {
  const app = createApp({ dataDir: dir, env: {}, mainHost })
  const server = createServer(app.handle)
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", resolve)
  })
  const link = app.link ? startLink(app, { pin: () => DEFAULT_PINS.leader }) : null
  return {
    app,
    port: server.address().port,
    base: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => {
      link?.stop()
      server.closeAllConnections()
      server.close(resolve)
    }),
  }
}

test("three servers: a table finished on one linked computer shows on the main host's projector and on the other computer's hub; the main host stops and play carries on, waiting, with nothing moving; it comes back and the change arrives", { skip, timeout: 900_000 }, async () => {
  const dirs = await Promise.all([0, 1, 2].map(() => mkdtemp(join(tmpdir(), "podium-linked-"))))
  let main = await serve({ dir: dirs[0] })
  const a = await serve({ dir: dirs[1], mainHost: main.base })
  const b = await serve({ dir: dirs[2], mainHost: main.base })
  for (const one of [main, a, b]) assert.ok(![8080, 8090].includes(one.port), "free ports, never the game's own or the retired spare")
  const chrome = await launchChrome(IPAD)
  const room = await launchChrome(PROJECTOR)
  const pages = []
  const open = async (browser, url) => {
    const page = await browser.page()
    pages.push(page)
    await page.goto(url)
    return page
  }
  const badge = (page) => text(page, "#linkBadge .link-text")
  try {
    /* Local A: the indicator is there before anything is done, and says the computer is linked. */
    const table = await open(chrome, `${a.base}/station.html?station=compute`)
    await table.waitFor(`document.getElementById("teamName")`, 8000, "the Add your team box on the linked computer")
    await table.waitFor(`document.querySelector("#linkBadge .link-text")?.textContent === "Linked to the main host: up to date"`, 10_000, "the indicator to say linked")
    assert.equal(await table.evaluate(`getComputedStyle(document.getElementById("linkBadge")).position`), "fixed", "the indicator is outside the page's flow")

    /* Add a team and finish a table, by hand, on local A. Each tap is answered by this computer. */
    await table.type("#teamName", "Ru-La-La")
    await table.click("#addTeam")
    await table.waitFor(`document.getElementById("tableBoard")`, 8000, "the table")
    for (const [dial, option] of [["size", "medium"], ["chips", "cpu"], ["storage", "parallel"]]) {
      await table.click(`[data-dial="${dial}"] .seg-btn[data-option="${option}"]`)
      await table.waitFor(`document.querySelector('[data-dial="${dial}"] .seg-btn[data-option="${option}"].on') || document.getElementById("verdict")`, 8000, `${dial} to lock`)
    }
    await table.waitFor(`document.getElementById("verdict")`, 8000, "the verdict on the linked computer")
    assert.equal(await text(table, "#verdictSeconds"), "0.31 s")
    const team = a.app.getState().teams[0]
    assert.match(team.id, /^x[a-z0-9]{7}$/)

    /* The main host's projector: the ladder and the ticker, with the main host's own figures. */
    const projector = await open(room, `${main.base}/race.html`)
    await projector.waitFor(`document.querySelector('.lane[data-team="${team.id}"] .lane-sec')?.textContent === "−0.31 s"`, 10_000, "the team's car on the main host's ladder")
    assert.equal(await text(projector, `.lane[data-team="${team.id}"] .lane-name`), "Ru-La-La")
    assert.equal(await text(projector, `.lane[data-team="${team.id}"] .lane-done`), "1/4")
    assert.ok((await text(projector, "#resultsTicker")).includes("Ru-La-La found 0.31 s at CFD Supercomputer"), "and in its ticker")
    assert.equal(await count(projector, "#linkBadge"), 0, "a main host that cannot be linked shows no indicator")
    assert.equal(main.app.getState().teams[0].finished.compute.seconds, 0.31)

    /* Local B: the team is in Choose your team, and its hub has the table done. */
    const hub = await open(chrome, `${b.base}/station.html`)
    await hub.waitFor(`document.querySelector('[data-team="${team.id}"]')`, 10_000, "the team in the other computer's list")
    assert.ok((await text(hub, `[data-team="${team.id}"]`)).includes("1 of 4 tables done · 0.31 s"))
    await hub.click(`[data-team="${team.id}"]`)
    await hub.waitFor(`document.getElementById("hubSeconds")?.textContent === "0.31 s"`, 8000, "the hub on the other computer")
    assert.equal(await text(hub, "#hubDone"), "1 of 4")
    assert.equal(await badge(hub), "Linked to the main host: up to date")
    await hub.click('.hub-tile[data-station="dc"]')
    await hub.waitFor(`document.getElementById("tableBoard")`, 8000, "the next table on the other computer")

    /* The main host stops. Both computers say so; nothing else on the page changes. */
    await hub.evaluate(`window.scrollTo(0, 560); true`)
    await sleep(400)
    const before = await hub.evaluate(`({ y: window.scrollY, top: Math.round(document.querySelector('.dial[data-dial="location"]').getBoundingClientRect().top), height: document.documentElement.scrollHeight })`)
    assert.ok(before.y > 300, "the page is scrolled down to the dials")
    const mainPort = main.port
    await main.stop()
    await hub.waitFor(`document.querySelector("#linkBadge .link-text")?.textContent === "Main host not reachable: playing on this computer, it will catch up"`, 20_000, "the indicator to say the main host is not reachable")
    assert.equal(await hub.evaluate(`document.getElementById("linkBadge").dataset.tone`), "down")
    assert.deepEqual(await hub.evaluate(`({ y: window.scrollY, top: Math.round(document.querySelector('.dial[data-dial="location"]').getBoundingClientRect().top), height: document.documentElement.scrollHeight })`), before, "the indicator changing did not move or resize the page")

    /* Lock a choice while it is down: answered at once by this computer, and the indicator says it is waiting. Still nothing moves. */
    await hub.click('[data-dial="location"] .seg-btn[data-option="colo"]')
    await hub.waitFor(`document.querySelector('[data-dial="location"] .seg-btn[data-option="colo"].on') && document.querySelector(".lock-count").textContent === "Locked 1 of 3"`, 8000, "the lock, with the main host down")
    await hub.waitFor(`document.querySelector("#linkBadge .link-text")?.textContent === "Main host not reachable: playing on this computer, 1 change will catch up"`, 8000, "the indicator to say one change is waiting")
    await sleep(1500)
    const after = await hub.evaluate(`({ y: window.scrollY, top: Math.round(document.querySelector('.dial[data-dial="location"]').getBoundingClientRect().top) })`)
    assert.ok(Math.abs(after.y - before.y) <= 2 && Math.abs(after.top - before.top) <= 1, `locking with the link down did not scroll the page or shift the dial under the finger (${JSON.stringify(before)} → ${JSON.stringify(after)})`)
    assert.equal(b.app.getState().sync.queue.length, 1)
    assert.equal(await count(hub, "#linkNotes .link-note"), 0)
    /* Tapping the indicator says more, in place. */
    await hub.click("#linkBadge")
    assert.match(await text(hub, "#linkBadge .link-more"), /is not answering\. Carry on playing: this computer keeps everything and sends it when the main host answers again\./)
    assert.equal(await hub.evaluate("window.scrollY"), before.y)
    await hub.click("#linkBadge")
    /* The first computer's hub: Drive would lead nowhere while the main host is down, so it says so. */
    await table.waitFor(`document.querySelector("#linkBadge .link-text")?.textContent.startsWith("Main host not reachable")`, 20_000, "the first computer to notice too")

    /* The main host starts again, on the same data and the same address: the change arrives by itself. */
    main = await serve({ dir: dirs[0], port: mainPort })
    assert.equal(main.app.getState().teams[0].choices.location, undefined, "the main host came back as it was")
    await hub.waitFor(`document.querySelector("#linkBadge .link-text")?.textContent === "Linked to the main host: up to date"`, 45_000, "the link to come back")
    assert.equal(main.app.getState().teams[0].choices.location, "colo", "the choice made while it was down is on the main host")
    assert.equal(b.app.getState().sync.queue.length, 0)
    assert.equal((await hub.evaluate(`({ y: window.scrollY })`)).y, before.y, "and the page is where it was")
    await projector.goto(`${main.base}/race.html`)
    await projector.waitFor(`document.querySelector('.lane[data-team="${team.id}"] .lane-sec')?.textContent === "−0.31 s"`, 10_000, "the projector on the restarted main host")
    await table.waitFor(`document.querySelector("#linkBadge .link-text")?.textContent === "Linked to the main host: up to date"`, 45_000, "the first computer's link to come back")
    assert.equal(a.app.getState().teams[0].choices.location, "colo", "and the first computer has the other computer's choice")

    for (const page of pages) assert.deepEqual(page.errors, [], "no JavaScript errors on any page")
  } finally {
    await chrome.close()
    await room.close()
    for (const one of [a, b, main]) await one.stop().catch(() => {})
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  }
})

test("Host controls, the projector and Drive on a linked computer: the event is run from the main host, and each says so and gives the way there", { skip, timeout: 900_000 }, async () => {
  const dirs = await Promise.all([0, 1].map(() => mkdtemp(join(tmpdir(), "podium-linked-"))))
  const main = await serve({ dir: dirs[0] })
  const a = await serve({ dir: dirs[1], mainHost: "" })
  const chrome = await launchChrome(PROJECTOR)
  const pages = []
  const open = async (url) => {
    const page = await chrome.page()
    pages.push(page)
    await page.goto(url)
    return page
  }
  const post = async (base, path, body, pin) => (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(pin ? { "x-pin": pin } : {}) }, body: JSON.stringify(body) })).json()
  try {
    /* Not linked: the indicator says so, and Host controls offers the field and everything else as ever. */
    const host = await open(`${a.base}/host.html`)
    await host.waitFor(`document.getElementById("pinInput")`, 8000, "the PIN field")
    assert.equal(await text(host, "#linkBadge .link-text"), "Not linked: results stay on this computer")
    await host.type("#pinInput", DEFAULT_PINS.host)
    await host.click("#loginGo")
    await host.waitFor(`document.getElementById("linkPanel")`, 8000, "the Main host panel")
    assert.equal(await text(host, "#linkStatus"), "Not linked: results stay on this computer")
    assert.equal(await count(host, "#startTimer, #restartExperience, #mainHostInput, #linkSave"), 4, "its own timer and restart, and the field for a main host")
    await host.type("#mainHostInput", "podium.example.workers.dev")
    await host.click("#linkSave")
    await host.waitFor(`document.querySelector(".toast")?.textContent.includes("starting with https://")`, 8000, "an address without https:// to be refused, in words")
    assert.equal(a.app.getState().sync.host, "")

    /* Link it: the panel says how the link is doing, the event's controls give way to the main host's. */
    await host.type("#mainHostInput", main.base)
    await host.click("#linkSave")
    await host.waitFor(`document.getElementById("linkStatus")?.textContent === "Linked to the main host: up to date"`, 15_000, "the link to be made")
    assert.equal(await count(host, "#restartExperience"), 0, "Restart is the main host's")
    assert.deepEqual(await host.evaluate(`["timerSlot", "raceSlot", "teamsSlot", "budgetSlot"].map((id) => document.getElementById(id).classList.contains("hidden"))`), [true, true, true, true], "so are the timer, the race, the teams and the budget level")
    assert.ok((await text(host, "#linkRunFrom")).startsWith("The event is run from the main host: "))
    assert.deepEqual(await host.evaluate(`[document.getElementById("mainHostControls").href, document.getElementById("mainHostProjector").href]`), [`${main.base}/host.html`, `${main.base}/race.html`])
    assert.ok(!(await host.evaluate("document.body.innerText")).toLowerCase().includes(DEFAULT_PINS.host.toLowerCase()), "no PIN on the page")

    /* A team on the linked computer finishes a table and enters; Add upgrade still works here and reaches the main host. */
    const team = (await post(a.base, "/api/teams", { name: "Linked Up" })).team
    for (const [key, value] of [["location", "colo"], ["cooling", "liquid"], ["power", "cap85"]]) await post(a.base, `/api/teams/${team.id}/choices`, { station: "dc", choices: { [key]: value } })
    await host.waitFor(`document.querySelector('[data-upgrade-for="${team.id}-dc"]')`, 10_000, "Add upgrade in the progress grid")
    await host.click(`[data-upgrade-for="${team.id}-dc"]`)
    await host.waitFor(`document.querySelector("#upgradeDialog .upgrade-option")`, 5000, "the upgrades")
    await host.click("#upgradeDialog .upgrade-option")
    await host.waitFor(`document.querySelector('[data-cell="${team.id}-dc"] .upgrade-tag')`, 10_000, "the upgrade in the grid")
    await post(a.base, `/api/teams/${team.id}/enter`, {})
    const until = Date.now() + 15_000 * PATIENCE
    while (Date.now() < until && !(main.app.getState().teams[0]?.upgrades.dc && main.app.getState().teams[0]?.entered)) await sleep(200)
    assert.ok(main.app.getState().teams[0].upgrades.dc && main.app.getState().teams[0].entered, "the upgrade and the entry are on the main host")

    /* The hub: Drive and the QR code lead to the main host. The linked computer's own driver page says where driving happens. */
    const hub = await open(`${a.base}/station.html`)
    await hub.waitFor(`document.querySelector('[data-team="${team.id}"]')`, 8000, "the team list")
    await hub.click(`[data-team="${team.id}"]`)
    await hub.waitFor(`document.getElementById("onGrid")`, 8000, "On the grid")
    assert.equal(await hub.evaluate(`document.getElementById("driveBtn").href`), `${main.base}/drive.html?team=${team.id}`)
    assert.ok((await text(hub, "#driveAddress")).includes(`${main.base.replace("http://", "")}/drive.html`), "the address for a phone is the main host's")
    const drive = await open(`${a.base}/drive.html?team=${team.id}`)
    await drive.waitFor(`document.getElementById("driveOnMain")`, 8000, "the way to the main host's driver page")
    assert.equal(await drive.evaluate(`document.getElementById("driveOnMain").href`), `${main.base}/drive.html?team=${team.id}`)
    assert.equal(await count(drive, "#claimSeat"), 0, "no seat is offered on a computer that does not run the race")

    /* The projector on the linked computer: the ladder as ever, Start race at the main host; and while the race runs, where it runs. */
    const projector = await open(`${a.base}/race.html`)
    await projector.waitFor(`document.getElementById("runRaceElsewhere")`, 8000, "Start race pointing at the main host")
    assert.equal(await count(projector, "#racePassword"), 0)
    assert.ok((await text(projector, "#driveAddress")).includes(`${main.base.replace("http://", "")}/drive.html`))
    await post(main.base, "/api/host/race", {}, DEFAULT_PINS.host)
    await projector.waitFor(`document.getElementById("raceElsewhere")`, 15_000, "the race, on the main host")
    assert.equal(await projector.evaluate(`document.querySelector("#raceElsewhere #mainHostProjector").href`), `${main.base}/race.html`)
    assert.equal(await count(projector, "#liveRace"), 0, "the linked computer does not pretend to show the race")
    await drive.waitFor(`document.getElementById("driveOnMain")`, 5000)
    await hub.waitFor(`document.getElementById("hubRaceOn")`, 10_000, "the hub during the race")
    assert.equal(await hub.evaluate(`document.querySelector("#hubRaceOn a").href`), `${main.base}/drive.html?team=${team.id}`)

    /* The race is classified on the main host; the podium arrives on the linked computer's projector. */
    main.app.getState().race.startsAt -= 400_000
    await projector.waitFor(`document.getElementById("podium")`, 30_000, "the podium on the linked computer")
    assert.ok((await text(projector, "#classification")).includes("Linked Up"))

    /* Unlink: the computer is its own host again, with the game it holds. */
    await host.click("#linkClear")
    await host.waitFor(`document.querySelector(".drawer.confirm")`, 5000, "the confirmation")
    await host.click(".drawer.confirm .btn.danger")
    await host.waitFor(`document.getElementById("linkStatus")?.textContent === "Not linked: results stay on this computer"`, 10_000, "the link to be cleared")
    assert.equal(await count(host, "#restartExperience, #clearRace"), 2, "Restart and the race are its own again")
    for (const page of pages) assert.deepEqual(page.errors, [], "no JavaScript errors on any page")
  } finally {
    await chrome.close()
    for (const one of [a, main]) await one.stop().catch(() => {})
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  }
})
