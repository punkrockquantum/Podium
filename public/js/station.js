/**
 * The team's screen, on a table iPad or any other device. Choose or add your team, then:
 * the team hub (who you are, the four tables, your seconds and position, what is next), and one
 * screen per table: the mission card, three one-shot choices, and the verdict the moment the third
 * one locks. Polling patches the page in place: it never rebuilds a view or moves the scroll.
 */
import * as C from "/js/catalog.js"
import { createBoard, miniFit, verdictWord, fitTone } from "/js/board.js"
import { sceneThumb } from "/js/scene.js"
import { briefView } from "/js/briefview.js"
import { lockedDials, tableResult, standings, betterSetup, millions } from "/js/model.js"
import { phaseOf, phaseInfo, phaseRemainingMs } from "/js/session.js"
import { carFor } from "/js/car.js"
import { carBars } from "/js/carview.js"
import { carIcon, carMark } from "/js/f1car.js"
import { el, clock, post, watchState, gameClock, installErrorLogging, instructionsButton, confirmDialog, qrImage, WORDS, button, stateBanner, patchSlot, replaceKeepingScroll, setText, mainHostOf, mainHostUp, hostLabel } from "/js/ui.js"

installErrorLogging("table")

const params = new URLSearchParams(location.search)
const requested = params.get("station") || ""
/** The table this iPad sits on (its address names it), or null on a device that is not at a table. */
const home = C.byId(C.STATIONS, requested)
const app = document.getElementById("app")
const strip = document.getElementById("teamStrip")
const timerBox = document.getElementById("timer")
const roundTag = document.getElementById("roundTag")
const title = document.getElementById("stationName")
const subTitle = document.getElementById("subTitle")
document.getElementById("tools").replaceChildren(instructionsButton("team"), button(WORDS.returnHome, () => { location.href = "/" }, { small: true }))

if (requested && !home) {
  const old = C.RETIRED_STATIONS[requested]
  document.title = "Podium · Table not in play"
  title.textContent = old ? `${old} table` : "Unknown table"
  app.replaceChildren(el("div", { class: "workspace-single" }, el("div", { class: "panel step-zero" },
    el("h2", {}, "This table is not in play"),
    el("p", {}, old ? `The ${old} table is not part of this game. Podium 2027 now has four tables.` : "This link does not match a table in this game."),
    el("div", { class: "tiles" }, C.STATIONS.map((s) => el("a", { class: "tile", href: `/station.html?station=${s.id}`, style: `--c:${s.color}` }, el("b", {}, s.name), el("span", { class: "muted" }, s.problem)))),
    el("div", { class: "actions" }, el("a", { class: "btn primary link-btn", href: "/" }, WORDS.returnHome)))))
  timerBox.textContent = "--:--"
  roundTag.textContent = ""
} else {
  start()
}

function start() {
  const KEY = "podium-team"
  let state = null
  let offset = 0
  /** The team this device plays as: remembered per browser tab, for this game only. */
  let teamId = ""
  /** The game this page last saw. A different one (a restart; on a linked computer, the main host's restart) starts again at Choose your team. */
  let game = ""
  let remembered = null
  try { remembered = JSON.parse(sessionStorage.getItem(KEY) || "null") } catch { remembered = null }
  /** The table on screen, or null for the team hub. A table iPad opens on its own table. */
  let open = home?.id || null
  /** Dials tapped but not yet confirmed by the server (dial id → option id). */
  let pending = {}
  /** The structural key of what is on screen: the page is rebuilt only when it changes. */
  let shape = ""
  /** The live board of the open table, kept across polls so needles animate instead of jumping. */
  let live = null

  const toast = (text) => {
    const node = el("div", { class: "toast" }, text)
    document.body.append(node)
    setTimeout(() => node.remove(), 2600)
  }

  const watcher = watchState((next, off) => {
    state = next
    offset = off
    if (!gameClock(state)) {
      strip.classList.add("hidden")
      app.replaceChildren(el("div", { class: "workspace-single" }, stateBanner("Reconnecting to the game server. This page retries every second.", "info")))
      shape = ""
      live = null
      return
    }
    if (remembered) {
      if (remembered.game === state.id) teamId = remembered.team
      remembered = null
    }
    if (game && game !== state.id) forgetTeam()
    game = state.id
    /* On a linked computer a team made here can turn out to be another computer's team (the same name): follow it to that team's id. */
    const moved = state.link?.moved?.[teamId]
    if (moved) {
      teamId = moved
      sessionStorage.setItem(KEY, JSON.stringify({ game: state.id, team: moved }))
    }
    render()
  })

  function forgetTeam() {
    teamId = ""
    pending = {}
    live = null
    sessionStorage.removeItem(KEY)
  }

  function currentTeam() {
    if (!teamId || !state?.teams?.length) return null
    const team = state.teams.find((t) => t.id === teamId)
    if (!team) forgetTeam()
    return team || null
  }

  /** Moving between the hub, a table and its verdict is the one time the page scrolls on its own: a new screen starts at the top. */
  function show(stationId) {
    open = stationId
    pending = {}
    render(true)
    window.scrollTo({ top: 0 })
  }

  function chooseTeam(id) {
    teamId = id
    sessionStorage.setItem(KEY, JSON.stringify({ game: state.id, team: id }))
    show(home?.id || null)
  }

  function switchTeam() {
    forgetTeam()
    show(home?.id || null)
  }

  const budget = () => state.settings.budget || C.DEFAULT_BUDGET
  const inPlay = () => state.settings.stations.map((id) => C.byId(C.STATIONS, id)).filter(Boolean)
  const choicesNow = (team) => ({ ...team.choices, ...pending })
  /** The dials this team has locked at the open table, counting taps the server has not confirmed yet. */
  const chosenDials = (team) => [...new Set([...lockedDials(team, open), ...Object.keys(pending)])]
  const money = (v) => (v >= 1e6 ? millions(v) : `$${Math.round(v / 1e3)}k`)

  /** Why dials are closed right now, or null. Play is open, timed or not, until time is up, the race starts, or this team enters it. */
  function phaseReason() {
    const phase = phaseOf(state)
    if (phase === "ended") return ["Time is up: every table is locked. A table that is not finished stays on the standard setup.", "bad"]
    if (phase === "race") return ["The race has started: the tables are locked.", "bad"]
    if (phase === "finish" || phase === "readout") return ["The race has run: the tables are locked.", "bad"]
    if (state.teams.find((t) => t.id === teamId)?.entered) return ["Your car is on the grid: the tables are locked for your team. Tables you did not finish stay on the standard setup.", "info"]
    return null
  }

  /* ------------------------------------------------------------ header */

  function renderClock() {
    const phase = phaseOf(state)
    const ms = phaseRemainingMs(state, offset)
    setText(timerBox, Number.isFinite(ms) ? clock(ms) : phaseInfo(phase).idle)
    timerBox.classList.toggle("idle", phase === "open")
    timerBox.classList.toggle("warn", phase === "play" && ms < 300_000 && ms > 0)
    timerBox.classList.toggle("over", phase === "ended")
    setText(roundTag, phaseInfo(phase).name)
  }

  setInterval(() => {
    try {
      if (state && gameClock(state)) renderClock()
    } catch (err) {
      console.error("[podium] timer", err)
    }
  }, 250)

  function renderHeader(team) {
    const station = team && open ? C.byId(C.STATIONS, open) : null
    const name = station ? station.name : team ? WORDS.teamHub : home ? home.name : "Podium 2027"
    setText(title, name)
    setText(subTitle, station ? `Your SA: ${station.architect}` : team ? "Four tables, three choices each" : WORDS.chooseTeam)
    if (document.title !== `Podium · ${name}`) document.title = `Podium · ${name}`
  }

  /* ------------------------------------------------------------ the team's standing, shared by the hub, the strip and the verdict */

  /** This team's row of the ladder: its tables, seconds, position and how many teams there are. */
  function standing(team) {
    const rows = standings(state)
    const row = rows.find((r) => r.team.id === team.id)
    return { ...row, of: rows.length }
  }

  /** A table's status in a few words: Not started, 1 of 3, 2 of 3, or done with its seconds. */
  function statusWords(t) {
    if (!t.finished) return t.locked ? `${t.locked} of ${t.of}` : WORDS.notStarted
    return t.board.allowed ? `${WORDS.done} · ${t.seconds.toFixed(2)} s` : `${WORDS.done} · ${WORDS.notAllowed.toLowerCase()}`
  }

  const tileKey = (t) => [t.station, t.locked, t.finished, t.seconds, t.fit, t.state, t.upgrade?.id]

  /* ------------------------------------------------------------ the strip: the hub in one line, on top of every table */

  function renderStrip(team) {
    const on = Boolean(team && open)
    strip.classList.toggle("hidden", !on)
    if (!on) {
      strip.dataset.key = ""
      strip.replaceChildren()
      return measureBars()
    }
    const s = standing(team)
    const tables = inPlay().map((st) => s.tables[st.id])
    patchSlot(strip, JSON.stringify([team.id, team.name, team.color, open, s.seconds, s.position, s.of, tables.map(tileKey)]), () => [
      el("button", { class: "strip-team", id: "stripHub", title: WORDS.teamHub, onclick: () => show(null) }, el("i", { style: `background:${team.color}` }), el("b", {}, team.name)),
      el("div", { class: "strip-tiles" }, tables.map((t) => {
        const st = C.byId(C.STATIONS, t.station)
        return el("button", { class: `strip-tile${t.station === open ? " on" : ""}${t.finished ? " done" : ""}`, "data-station": t.station, style: `--c:${st.color}`, onclick: () => show(t.station) },
          el("b", {}, st.name), el("span", {}, statusWords(t)))
      })),
      el("div", { class: "strip-total" }, el("b", {}, `${s.seconds.toFixed(2)} s`), el("span", {}, `P${s.position} of ${s.of}`)),
      el("button", { class: "btn small-btn quiet", id: "switchTeam", onclick: switchTeam }, WORDS.switchTeam),
    ]) && measureBars()
  }

  /** The sticky scene sits under the header and the strip: tell the stylesheet how tall they are on this device. */
  function measureBars() {
    const head = document.querySelector(".topbar")?.offsetHeight || 0
    document.documentElement.style.setProperty("--head-h", `${head}px`)
    document.documentElement.style.setProperty("--bars-h", `${head + strip.offsetHeight}px`)
  }
  window.addEventListener("resize", measureBars)

  /* ------------------------------------------------------------ step 0: choose your team */

  /**
   * The team list and, under it, Add your team. Each part is its own slot, so a team appearing from
   * another iPad updates the list without touching a name someone is typing here.
   */
  function renderStepZero() {
    if (shape !== "zero" || !document.getElementById("teamGridSlot")) {
      shape = "zero"
      replaceKeepingScroll(app, el("div", { class: "workspace-single" }, el("div", { class: "panel step-zero" },
        el("h2", {}, WORDS.chooseTeam), el("p", { class: "muted" }, home ? `${home.name}: ${home.problem}` : "Pick your team to open its hub: the four tables, your seconds found and your position."),
        el("div", { id: "zeroBanner" }), el("div", { id: "teamGridSlot" }), el("div", { id: "addTeamSlot" }))))
    }
    const reason = phaseReason()
    patchSlot(document.getElementById("zeroBanner"), reason ? reason[0] : "", () => (reason ? stateBanner(...reason) : null))
    const rows = standings(state)
    patchSlot(document.getElementById("teamGridSlot"), JSON.stringify(rows.map((r) => [r.team.id, r.team.name, r.team.color, r.done, r.seconds])), () => {
      if (!state.teams.length) return el("p", { class: "muted", id: "noTeams" }, "No teams yet. Add yours below: it takes one tap.")
      return el("div", { class: "team-grid", id: "teamGrid" }, state.teams.map((t) => {
        const r = rows.find((x) => x.team.id === t.id)
        return el("button", { class: "team-button", "data-team": t.id, onclick: () => chooseTeam(t.id) }, el("i", { style: `background:${t.color}` }), el("b", {}, t.name),
          el("span", {}, r.done ? `${r.done} of ${state.settings.stations.length} tables done · ${r.seconds.toFixed(2)} s` : "No table finished yet"))
      }))
    })
    const full = state.teams.length >= C.MAX_TEAMS
    patchSlot(document.getElementById("addTeamSlot"), JSON.stringify([full, Boolean(reason)]), () => addTeamBox(full))
  }

  /** Add your team: a name, one tap, and the team is in. No PIN; the server trims and checks the name. */
  function addTeamBox(full) {
    if (phaseReason()) return null
    if (full) return el("div", { class: "state-banner info", role: "status", id: "teamsFull" }, `All ${C.MAX_TEAMS} team places are taken. Tap your team above, or ask the host to remove one.`)
    const input = el("input", { type: "text", id: "teamName", maxlength: C.TEAM_NAME_MAX, placeholder: "Team name", autocomplete: "off", autocapitalize: "words", enterkeyhint: "go", "aria-label": "Team name" })
    const error = el("p", { class: "form-error hidden", id: "addTeamError", role: "alert" })
    const go = () => addTeam(input, error)
    input.addEventListener("keydown", (e) => e.key === "Enter" && go())
    input.addEventListener("input", () => error.classList.add("hidden"))
    return el("div", { class: "add-team", id: "addTeamBox" },
      el("h3", {}, WORDS.addTeam),
      el("div", { class: "row" }, input, el("button", { class: "btn primary", id: "addTeam", onclick: go }, WORDS.addTeam)),
      el("p", { class: "small muted" }, "Type your team name and tap once. On any other device, tap your team in the list."),
      error)
  }

  let adding = false
  async function addTeam(input, error) {
    const fail = (text) => {
      error.textContent = text
      error.classList.remove("hidden")
      input.focus({ preventScroll: true })
    }
    if (!input.value.trim()) return fail("Type a team name first")
    if (adding) return
    adding = true
    try {
      const res = await post("/api/teams", { name: input.value }, false)
      if (!state.teams.some((t) => t.id === res.team.id)) state.teams.push(res.team)
      watcher.refresh()
      chooseTeam(res.team.id)
    } catch (err) {
      fail(err.message)
    } finally {
      adding = false
    }
  }

  /* ------------------------------------------------------------ the team hub */

  /** The one obvious next thing: this iPad's table first, then a table already started, then the next one. */
  function nextTable(s) {
    const left = inPlay().map((st) => s.tables[st.id]).filter((t) => !t.finished)
    return left.find((t) => t.station === home?.id) || left.find((t) => t.locked) || left[0] || null
  }

  function renderHub() {
    return [el("div", { id: "bannerSlot" }), el("section", { class: "panel hub", id: "hub" }, el("div", { id: "hubHead" }), el("div", { id: "hubNext" }), el("div", { id: "hubRace" }), el("div", { class: "hub-tiles", id: "hubTiles" }))]
  }

  /** Enter the race: one confirmation, then the car is locked. The team decides when it has done as many tables as it can. */
  async function enterRace() {
    const team = currentTeam()
    if (!team) return
    if (!(await confirmDialog("Enter the race? This locks your car. Tables you have not finished stay on the standard setup.", WORDS.enterRace))) return
    try {
      const res = await post(`/api/teams/${team.id}/enter`, {}, false)
      if (res?.team) Object.assign(team, res.team)
      watcher.refresh()
      render()
    } catch (err) {
      toast(err.message)
    }
  }

  /** Where this team's car is driven: on this server, or, on a linked computer, on the main host, where the race is run. */
  const driveUrl = (team) => `${mainHostOf(state) || location.origin}/drive.html?team=${encodeURIComponent(team.id)}`
  const driveHost = () => hostLabel(mainHostOf(state)) || location.host
  /** On a linked computer that cannot reach the main host, Drive would open a page that does not load: say so, and point to a phone. */
  const driveLink = (team, label, id = "driveBtn") => (mainHostOf(state) && !mainHostUp(state)
    ? el("p", { class: "state-banner info", id: "driveElsewhere", role: "status" }, "The race is run on the main host, and this computer cannot reach it right now. Drive on a phone instead: scan the code below, or open the address beside it.")
    : el("a", { class: "btn primary big-btn link-btn", id, href: driveUrl(team) }, label))

  /** The race on the hub: the car the tables have built so far, Enter the race, then On the grid and Drive. */
  function hubRace(team, s) {
    const car = carFor(team, budget(), state.settings.stations)
    const seat = Boolean(state.seats?.[team.id])
    if (state.race?.result) return null
    if (state.race) return el("div", { class: "hub-race entered", id: "hubRaceOn" }, el("span", { class: "grid-badge" }, "The race is on"), driveLink(team, seat ? "Watch or drive your car" : "Watch your car"))
    if (team.entered) return el("div", { class: "hub-race entered", id: "onGrid" },
      el("div", { class: "hub-car" }, carIcon({ color: team.color, mark: carMark(team), width: 150, label: `${team.name}'s car` }), el("span", { class: "grid-badge", id: "gridBadge" }, WORDS.onGrid)),
      el("p", {}, seat ? "Your car has a driver. The host starts the race when the room is ready." : "One of you drives: tap Drive here, or use a phone. With no driver, the autopilot races your car."),
      carBars(car),
      el("div", { class: "actions" }, driveLink(team, WORDS.drive)),
      el("div", { class: "drive-phone" },
        qrImage(driveUrl(team), "QR code: drive this car on a phone"),
        el("p", { class: "drive-address", id: "driveAddress" }, "Or drive on a phone: scan this, or open ", el("b", {}, `${driveHost()}/drive.html`), " and tap your team.")))
    if (!s.done) return null
    return el("div", { class: "hub-race", id: "enterRace" },
      el("div", { class: "hub-car" }, carIcon({ color: team.color, mark: carMark(team), width: 150, label: `${team.name}'s car` }), el("h3", {}, "Your car so far")),
      carBars(car),
      el("p", { class: "muted" }, "Done as many tables as you can? Entering locks your car. Tables you have not finished stay on the standard setup."),
      el("button", { class: "btn go big-btn", id: "enterRaceBtn", onclick: enterRace }, WORDS.enterRace))
  }

  function patchHub(team) {
    const s = standing(team)
    const tables = inPlay().map((st) => s.tables[st.id])
    const raced = Boolean(state.race)
    patchSlot(document.getElementById("hubHead"), JSON.stringify([team.id, team.name, team.color, s.seconds, s.position, s.of, s.done, tables.length]), () => el("div", { class: "hub-head" },
      el("div", { class: "hub-team" }, el("i", { style: `background:${team.color}` }), el("h2", { id: "hubTeam" }, team.name),
        el("button", { class: "btn small-btn quiet", id: "switchTeam", onclick: switchTeam }, WORDS.switchTeam)),
      el("div", { class: "hub-stats" },
        el("div", { class: "hub-stat big" }, el("b", { id: "hubSeconds" }, `${s.seconds.toFixed(2)} s`), el("span", {}, "found per lap")),
        el("div", { class: "hub-stat" }, el("b", { id: "hubPosition" }, `P${s.position}`), el("span", {}, `of ${s.of} team${s.of === 1 ? "" : "s"}`)),
        el("div", { class: "hub-stat" }, el("b", { id: "hubDone" }, `${s.done} of ${tables.length}`), el("span", {}, "tables done")))))
    const next = phaseReason() ? null : nextTable(s)
    const finished = Boolean(state.race?.result)
    patchSlot(document.getElementById("hubNext"), JSON.stringify([next?.station, next?.locked, raced, finished, Boolean(phaseReason()), Boolean(team.entered), s.done]), () => {
      if (finished) return el("a", { class: "btn primary big-btn link-btn", id: "readoutLink", href: `/race.html?team=${encodeURIComponent(team.id)}` }, "Open your readout")
      if (raced || team.entered) return null
      if (!next) return el("p", { class: "hub-all-done", id: "hubAllDone" }, phaseReason() ? "The tables are closed. The race is next." : "All four tables done. Enter the race below.")
      const st = C.byId(C.STATIONS, next.station)
      return el("button", { class: "btn primary big-btn", id: "hubNextBtn", "data-station": st.id, onclick: () => show(st.id) }, next.locked ? `Carry on at ${st.name} (${next.locked} of ${next.of} locked)` : `${s.done ? "Next" : "Start"}: ${st.name}`)
    })
    patchSlot(document.getElementById("hubRace"), JSON.stringify([tables.map(tileKey), Boolean(team.entered), Boolean(state.seats?.[team.id]), raced, finished, s.done, mainHostOf(state), mainHostUp(state)]), () => hubRace(team, s))
    patchSlot(document.getElementById("hubTiles"), JSON.stringify(tables.map(tileKey)), () => tables.map((t) => {
      const st = C.byId(C.STATIONS, t.station)
      return el("button", { class: `hub-tile${t.finished ? " done" : ""}`, "data-station": st.id, style: `--c:${st.color}`, onclick: () => show(st.id) },
        el("div", { class: "hub-tile-head" }, el("b", {}, st.name), t.finished ? miniFit(t.fit, { status: t.state, size: 40, title: `FIT ${t.fit}` }) : null),
        el("span", { class: "hub-tile-status" }, statusWords(t)),
        t.upgrade ? el("span", { class: "upgrade-tag" }, C.upgradeLabel(t.upgrade)) : null,
        el("span", { class: "hub-tile-problem" }, st.problem))
    }))
  }

  /* ------------------------------------------------------------ the table: mission card, three taps */

  /** The brief, in a drawer over the page: optional reading that never navigates away or moves the page. */
  function openHint(stationId) {
    document.getElementById("hintDrawer")?.remove()
    const close = () => document.getElementById("hintDrawer")?.remove()
    document.body.append(el("div", { id: "hintDrawer", class: "drawer-back", onclick: (e) => e.target.id === "hintDrawer" && close() },
      el("div", { class: "drawer hint-drawer", role: "dialog", "aria-modal": "true", "aria-label": "Hint" },
        el("button", { class: "btn primary", id: "hintClose", onclick: close }, "Close the hint"),
        briefView(stationId, { compact: true }))))
  }

  const hintButton = (stationId) => el("button", { class: "btn small-btn hint-btn", id: "hintBtn", onclick: () => openHint(stationId) }, WORDS.needHint)

  /** Three short lines, readable in five seconds: the problem, the targets and the caps. The rules sit under them, small. */
  function missionCard(station) {
    const mult = C.budgetFor(budget()).mult
    const caps = [`CapEx ${money(station.caps.capex * mult)}`, `OpEx ${money(station.caps.opex * mult)} a year`, station.powerLimit].filter(Boolean)
    return el("section", { class: "mission", id: "missionCard", style: `--table:${station.color}` },
      el("div", { class: "mission-head" }, el("span", { class: "problem-tag" }, `${WORDS.mission} · ${station.name}`), hintButton(station.id)),
      el("p", { class: "mission-problem", id: "missionProblem" }, station.problem),
      el("p", { class: "mission-line", id: "missionTargets" }, el("b", {}, "Hit "), station.targets.map((t) => t.card).join(" · ")),
      el("p", { class: "mission-line", id: "missionCaps" }, el("b", {}, "Stay inside "), caps.join(" · ")),
      el("p", { class: "mission-rules", id: "missionRules" }, station.rules))
  }

  function turn(decisionId, value) {
    const team = currentTeam()
    const reason = phaseReason()
    if (!team || !open) return
    if (reason) return toast(reason[0])
    if (team.choices[decisionId] !== undefined || pending[decisionId] !== undefined) return
    const station = open
    /* A lock can add a line above the dials (a cap that is now over, an FIA rule that is now broken). The dial that was tapped stays exactly where the finger is: the page scrolls by whatever was added. */
    const dial = document.querySelector(`#tableBoard .dial[data-dial="${decisionId}"]`)
    const top = dial?.getBoundingClientRect().top
    pending[decisionId] = value
    refreshLive(team)
    const pushed = dial ? Math.round(dial.getBoundingClientRect().top - top) : 0
    if (pushed) window.scrollBy(0, pushed)
    post(`/api/teams/${team.id}/choices`, { station, choices: { [decisionId]: value } })
      .then((res) => {
        if (res?.team) Object.assign(team, res.team)
        watcher.refresh()
        if (res?.finished && open === station) return show(station)
        render()
      })
      .catch((err) => {
        delete pending[decisionId]
        refreshLive(team)
        toast(err.message)
      })
  }

  /** Move the live board to the team's current locks without rebuilding it. */
  function refreshLive(team) {
    if (!live || live.station !== open) return
    live.view.update(choicesNow(team), { locked: Boolean(phaseReason()), chosen: chosenDials(team) })
  }

  function renderTable(team, station) {
    const view = createBoard({ stationId: station.id, budget: budget(), interactive: true, onDial: turn, id: "tableBoard", sticky: true })
    live = { view, station: station.id }
    refreshLive(team)
    return [el("div", { id: "bannerSlot" }), missionCard(station), view.el]
  }

  /* ------------------------------------------------------------ the verdict: the moment the third choice locks */

  const tick = (ok, text) => el("li", { class: ok ? "ok" : "bad" }, `${ok ? "✓" : "✗"} ${text}`)

  /** What would have found more time: the closest better setup, why it matters and how a provider helps. */
  function foundMore(station, board) {
    const better = betterSetup(station.id, board.choices, budget())
    if (!better) return el("section", { class: "verdict-card more", id: "foundMore" }, el("h3", {}, WORDS.foundMore), el("p", { class: "winning", id: "winningSetup" }, WORDS.winningSetup))
    const first = better.changes[0].decision
    return el("section", { class: "verdict-card more", id: "foundMore" }, el("h3", {}, WORDS.foundMore),
      el("ul", { class: "more-list" }, better.changes.map((c) => el("li", {}, el("b", {}, `${c.decision.name}: ${c.to.name}`), ` instead of ${c.from.name}`))),
      el("p", {}, `That setup finds ${better.board.seconds.toFixed(2)} s per lap: ${better.gain.toFixed(2)} s more than yours.`),
      el("p", { class: "small" }, el("b", {}, "Why it matters: "), first.why),
      el("p", { class: "small" }, el("b", {}, `${WORDS.howProviderHelps}: `), first.how))
  }

  function renderVerdict(team, station) {
    live = null
    const t = tableResult(team, station.id, budget())
    const board = t.board
    const tone = fitTone(board.fit, board.status)
    const actions = el("div", { class: "actions verdict-actions fresh", id: "verdictActions" },
      el("button", { class: "btn primary big-btn", id: "nextTable", onclick: () => show(null) }, WORDS.nextTable), hintButton(station.id))
    /* The verdict lands where a finger has just been: its buttons wake up a moment later, so a double tap cannot leave the screen. */
    setTimeout(() => actions.classList.remove("fresh"), 700)
    return [el("div", { id: "bannerSlot" }),
      el("section", { class: `verdict tone-${tone}`, id: "verdict", "data-station": station.id, style: `--table:${station.color}` },
        el("span", { class: "problem-tag" }, `Result · ${station.name}`),
        el("div", { class: "verdict-hero" },
          el("div", { class: "verdict-seconds" }, el("b", { id: "verdictSeconds" }, board.allowed ? `${board.seconds.toFixed(2)} s` : "0.00 s"), el("span", {}, "found per lap")),
          miniFit(board.fit, { status: board.status, size: 108, title: `FIT ${board.fit}` }),
          el("div", { class: "verdict-words" }, el("b", { class: "verdict-status", id: "verdictStatus" }, verdictWord(board)), el("p", { id: "verdictHeadline" }, board.outcome))),
        el("div", { id: "upgradeSlot" }),
        el("div", { class: "verdict-grid" },
          el("section", { class: "verdict-card" }, el("h3", {}, "Your targets"),
            el("ul", { class: "ticks", id: "verdictTargets" },
              board.targets.map((x) => tick(x.ok, x.kind === "pass" ? `${x.name}: ${x.display}` : `${x.name}: ${x.display} (target ${x.zone})`)),
              board.caps.map((c) => tick(c.over <= 0, `${c.id === "power" ? "Power" : c.name}: ${c.display}`)),
              board.breaches.filter((b) => b.kind === "fia").map((b) => tick(false, b.text)))),
          el("section", { class: "verdict-card" }, el("h3", {}, "Your three choices"),
            el("ul", { class: "choices", id: "verdictChoices" }, C.decisionsFor(station.id).map((d) => el("li", {}, `${d.name}: `, el("b", {}, d.options.find((o) => o.id === board.choices[d.id]).name)))),
            sceneThumb(board))),
        foundMore(station, board),
        el("section", { class: "verdict-card principle", id: "principle" }, el("h3", {}, WORDS.principle),
          el("p", { class: "principle-why" }, station.lesson.why),
          el("p", { class: "principle-provider" }, station.lesson.provider)),
        el("section", { class: "verdict-card question", id: "saQuestion" }, el("h3", {}, WORDS.talkItThrough), el("p", {}, station.question)),
        el("p", { class: "verdict-standing", id: "verdictStanding" }),
        actions)]
  }

  /** The parts of the verdict that move after it lands: an upgrade from the SA, and the team's standing. */
  function patchVerdict(team, station) {
    const s = standing(team)
    const t = s.tables[station.id]
    const slot = document.getElementById("upgradeSlot")
    const had = slot.dataset.key
    const rebuilt = patchSlot(slot, JSON.stringify([t.inZone, t.upgrade?.id, Boolean(state.race)]), () => {
      if (t.upgrade) return el("div", { class: "upgrade-earned", id: "upgradeEarned", role: "status" },
        el("b", {}, `Upgrade earned: ${C.upgradeLabel(t.upgrade)}`),
        el("span", {}, `${t.upgrade.text} This table now counts ${t.seconds.toFixed(2)} s per lap.`))
      if (t.inZone && !state.race) return el("p", { class: "make-your-case", id: "makeYourCase" }, WORDS.makeYourCase)
      return null
    })
    /* An upgrade that arrives while the team is watching gets a small celebration; one already there on opening does not. */
    if (rebuilt && t.upgrade && had !== undefined) document.getElementById("upgradeEarned")?.classList.add("celebrate")
    setText(document.getElementById("verdictSeconds"), `${t.seconds.toFixed(2)} s`)
    setText(document.getElementById("verdictStanding"), `P${s.position} of ${s.of} · ${s.seconds.toFixed(2)} s found per lap · ${s.done} of ${state.settings.stations.length} tables done`)
  }

  /* ------------------------------------------------------------ render */

  /**
   * What decides the page's structure; everything else is patched in place, so polling never moves
   * the page. The timer starting, pausing or being reset is not structure: only play closing is.
   */
  function shapeOf(team, station, finished) {
    return JSON.stringify([state.id, team.id, station?.id || "hub", finished, phaseReason()?.[0] || "", budget()])
  }

  function render(force) {
    if (!state || !gameClock(state)) return
    renderClock()
    const team = currentTeam()
    if (team) for (const [k, v] of Object.entries(pending)) if (team.choices[k] === v) delete pending[k]
    if (open && !state.settings.stations.includes(open)) open = null
    renderHeader(team)
    renderStrip(team)
    if (!team) {
      live = null
      if (force) shape = ""
      return renderStepZero()
    }
    const station = open ? C.byId(C.STATIONS, open) : null
    const finished = station ? lockedDials(team, station.id).length === C.decisionsFor(station.id).length : false
    const next = shapeOf(team, station, finished)
    if (force || next !== shape || !document.getElementById("view")) {
      shape = next
      live = null
      const view = !station ? renderHub() : finished ? renderVerdict(team, station) : renderTable(team, station)
      replaceKeepingScroll(app, el("div", { class: "workspace-single wide" }, el("main", { id: "view", class: `view view-${!station ? "hub" : finished ? "verdict" : "table"}` }, view)))
    }
    const reason = phaseReason()
    patchSlot(document.getElementById("bannerSlot"), reason ? reason[0] : "", () => (reason ? stateBanner(...reason) : null))
    if (!station) patchHub(team)
    else if (finished) patchVerdict(team, station)
    else refreshLive(team)
  }
}
