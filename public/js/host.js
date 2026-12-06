/**
 * The page behind the host PIN. Signed in without a table it is the host controls: the optional
 * timer, the race, the progress grid, the teams, the budget level and restart. Signed in with a
 * table it is that table's Solutions Architect (SA) view: every team that has finished the table,
 * to validate its choices at a glance and add one upgrade to a design that is in the zone.
 */
import * as C from "/js/catalog.js"
import { standings } from "/js/model.js"
import { miniFit, verdictWord } from "/js/board.js"
import { phaseOf, phaseInfo, phaseRemainingMs, playOpen } from "/js/session.js"
import { briefView } from "/js/briefview.js"
import { el, clock, post, login, logout, session, watchState, gameClock, installErrorLogging, instructionsButton, confirmDialog, button, teamChip, WORDS, patchSlot, replaceKeepingScroll, setText } from "/js/ui.js"

installErrorLogging("host")

const app = document.getElementById("app")
let state = null
let offset = 0
/** Which screen the page currently shows: login, control, architect or reconnecting. */
let screen = ""

const watcher = watchState((next, off) => {
  state = next
  offset = off
  render()
})

function toast(text) {
  const node = el("div", { class: "toast" }, text)
  document.body.append(node)
  setTimeout(() => node.remove(), 2400)
}

async function act(url, body, done) {
  try {
    const next = await post(url, body)
    if (next?.clock) state = next
    watcher.refresh()
    render(true)
    if (done) toast(done)
  } catch (err) {
    toast(err.message)
    if (/Host PIN/.test(err.message)) {
      logout()
      render(true)
    }
  }
}

const shortName = (id) => C.byId(C.STATIONS, id)?.name.split(/[ &]/)[0] || id
const panel = (cls, ...children) => el("div", { class: `panel ${cls || ""}` }, ...children)

/**
 * Rebuild one panel only when its content key changes, and never while the user is typing in it:
 * polls and the clock then leave the page (and its scroll position) exactly where it is.
 */
function slot(id, key, build) {
  const node = document.getElementById(id)
  if (!node) return
  if (node.dataset.key && node.contains(document.activeElement) && document.activeElement.matches("input, select, textarea")) return
  patchSlot(node, JSON.stringify(key), build)
}

/* ------------------------------------------------------------ sign-in: one masked PIN field */

/**
 * The host PIN opens the host controls; the same field plus a table signs a Solutions Architect in
 * for that table. The PIN is typed, never shown: the field is masked and nothing on any screen says
 * what it is.
 */
function renderLogin() {
  const input = el("input", { type: "password", placeholder: WORDS.hostPin, "aria-label": WORDS.hostPin, autocomplete: "off", autocapitalize: "off", autocorrect: "off", spellcheck: "false", maxlength: 64, id: "pinInput" })
  const stations = (state?.settings?.stations || C.STATIONS.map((s) => s.id)).map((id) => C.byId(C.STATIONS, id))
  const table = el("select", { class: "field", id: "architectTable", "aria-label": "Your table" }, el("option", { value: "" }, "Pick your table"), stations.map((s) => el("option", { value: s.id }, s.name)))
  const name = el("input", { type: "text", placeholder: "Your name (optional)", maxlength: 40, autocomplete: "off", id: "architectName" })
  const signIn = async (asSa) => {
    if (!input.value) {
      input.focus()
      return toast("Enter the host PIN")
    }
    if (asSa && !table.value) return toast("Pick the table you are the Solutions Architect for")
    try {
      await login(input.value, asSa ? table.value : "", asSa ? name.value : "")
      render(true)
    } catch (err) {
      input.value = ""
      toast(/table|Too many/.test(err.message) ? err.message : "Wrong PIN")
    }
  }
  input.addEventListener("keydown", (e) => e.key === "Enter" && signIn(Boolean(table.value)))
  app.replaceChildren(el("div", { class: "pin-box panel" },
    el("h2", {}, WORDS.hostPin),
    el("p", { class: "small muted" }, "The timer, the race, the teams and restart are behind the host PIN. Teams need no PIN: they play from the table iPads."),
    input,
    el("button", { class: "btn primary", onclick: () => signIn(false), id: "loginGo" }, "Open host controls"),
    el("div", { class: "sa-login" },
      el("h3", {}, "Solutions Architects"),
      el("p", { class: "small muted" }, "On your own phone or laptop: enter the host PIN above, pick your table and open it. You see the teams that have finished your table."),
      table, name,
      el("button", { class: "btn", onclick: () => signIn(true), id: "saLoginGo" }, "Open my table")),
    instructionsButton("host")))
}

/* ------------------------------------------------------------ timer, race, teams and budget */

function phaseClock(s) {
  const ms = phaseRemainingMs(s, offset)
  return Number.isFinite(ms) ? clock(ms) : phaseInfo(phaseOf(s)).idle
}

const TIMER_LINES = {
  open: "No timer is running: play is open and nothing expires. Start one only if you want a countdown.",
  play: "Tables lock when the timer reaches zero. A table that is not finished by then stays on the standard setup.",
  paused: "The timer is paused. Tables stay open.",
  ended: "Time is up: every table is locked. Start the timer, add minutes or reset it to reopen play.",
  race: "The race has run. Clear the race to reopen play and use the timer again.",
  readout: "The race has run. Clear the race to reopen play and use the timer again.",
}

/** The optional timer: start it (40 minutes unless changed), pause or resume, add or remove minutes, or reset to no timer. */
function renderTimer() {
  const phase = phaseOf(state)
  const timerAct = (body, done) => act("/api/host/timer", body, done)
  const idButton = (id, label, onclick, kind = "") => el("button", { class: `btn ${kind}`.trim(), id, onclick }, label)
  const add = (list) => list.map((m) => button(`${m > 0 ? "+" : "−"}${Math.abs(m)} min`, () => timerAct({ action: "add", minutes: m }), { small: true }))
  const minutes = el("input", { type: "number", id: "timerMinutes", min: 1, max: C.SESSION.maxMinutes, step: 1, value: C.SESSION.timerMinutes, inputmode: "numeric", "aria-label": "Timer minutes" })
  const start = () => timerAct({ action: "start", minutes: minutes.value === "" ? undefined : Number(minutes.value) }, "Timer started")
  minutes.addEventListener("keydown", (e) => e.key === "Enter" && start())
  const startRow = () => [minutes, el("span", { class: "muted" }, "minutes"), idButton("startTimer", "Start timer", start, "go")]
  const reset = (confirmFirst) => idButton("resetTimer", "Reset timer", async () => {
    if (confirmFirst && !(await confirmDialog("Reset the timer? The countdown stops and play stays open with no timer.", "Reset timer"))) return
    timerAct({ action: "reset" }, "No timer: play is open")
  })
  const controls = []
  if (phase === "open") controls.push(...startRow())
  if (phase === "play") controls.push(idButton("pauseTimer", "Pause", () => timerAct({ action: "pause" })), ...add([-5, -1, 1, 5]), reset(true))
  if (phase === "paused") controls.push(idButton("resumeTimer", "Resume", () => timerAct({ action: "resume" }), "go"), ...add([-5, -1, 1, 5]), reset(true))
  if (phase === "ended") controls.push(...startRow(), ...add([1, 5]), reset(false))
  return panel("timer-panel", el("h2", {}, `Timer · ${phaseInfo(phase).name}`),
    el("div", { class: `big-timer${phase === "ended" ? " over" : ""}${phase === "open" ? " idle" : ""}`, id: "bigTimer" }, phaseClock(state)),
    el("p", { class: "muted small", id: "timerLine" }, TIMER_LINES[phase]),
    controls.length ? el("div", { class: "row timer-controls" }, controls) : null)
}

/** The race: run it at any time, then show the readouts; clearing it reopens play. Once it has run, the readout links sit here. */
function renderRace() {
  const s = state
  if (!s.race) {
    const none = !s.teams.length
    const go = async () => {
      const ask = playOpen(state) ? "Run the race now? Play ends for every table, and a table that is not finished races on the standard setup." : "Run the race? A table that is not finished races on the standard setup."
      if (await confirmDialog(ask, WORDS.runRace)) act("/api/host/race", {}, "Lights out!")
    }
    return panel("race-panel", el("h2", {}, "Race"),
      el("p", { class: "muted small" }, none ? "The race needs at least one team. Teams add themselves on the table iPads." : "Run it whenever the room is ready, with or without a timer. Running the race ends play; the projector shows it in 30 seconds."),
      el("div", { class: "row" }, el("button", { class: "btn primary", id: "hostRunRace", disabled: none, onclick: go }, WORDS.runRace)))
  }
  const r = s.race.result
  const readouts = phaseOf(s) === "readout"
  return panel("wide race-panel", el("h2", {}, readouts ? "Race · readouts on the projector" : "Race · finished"),
    el("div", { class: "row" },
      readouts ? null : el("button", { class: "btn go", id: "showReadouts", onclick: () => act("/api/host/readout", {}, "Readouts on the projector") }, "Show readouts"),
      el("button", { class: "btn danger", id: "clearRace", onclick: async () => (await confirmDialog("Clear the race? Its result is discarded and play reopens with no timer.", "Clear the race")) && act("/api/host/unrace", {}, "Race cleared: play is open") }, "Clear the race")),
    el("p", { class: "small muted" }, "Each team's readout opens on one screen, ready for a screenshot. Show readouts makes the projector cycle through them, then What we learned."),
    el("div", { class: "readout-links", id: "readoutLinks" }, r.standings.map((row, i) => {
      const t = s.teams.find((x) => x.id === row.id)
      return el("a", { class: "readout-link", href: `/race.html?team=${encodeURIComponent(row.id)}`, target: "_blank", style: `--c:${row.color}` }, el("b", {}, `${i + 1}. ${t?.name || row.name}`), el("span", { class: "small muted" }, `P${r.results.find((x) => x.id === row.id)?.position} in the race · ${row.score} pts`))
    })))
}

/** The compact team list: teams add themselves at the tables; the host renames or removes one to fix a typo. */
function renderTeams() {
  const s = state
  const raced = Boolean(s.race)
  const rows = s.teams.map((t) => {
    const name = el("input", { type: "text", value: t.name, maxlength: C.TEAM_NAME_MAX, autocomplete: "off", "data-team-name": t.id, "aria-label": `Name of ${t.name}`, disabled: raced })
    const rename = () => {
      if (!name.value.trim() || name.value.trim() === t.name) return toast("Type the new name first")
      act("/api/host/team", { team: t.id, action: "rename", name: name.value }, "Team renamed")
    }
    name.addEventListener("keydown", (e) => e.key === "Enter" && rename())
    const remove = async () => (await confirmDialog(`Remove ${t.name}? Its choices, results and upgrades are deleted.`, "Remove")) && act("/api/host/team", { team: t.id, action: "remove" }, `${t.name} removed`)
    return el("tr", { "data-team-row": t.id }, el("td", {}, el("i", { class: "swatch", style: `background:${t.color}` })), el("td", {}, name),
      el("td", { class: "team-admin-actions" }, button("Rename", rename, { small: true, disabled: raced }), button("Remove", remove, { small: true, kind: "danger", disabled: raced })))
  })
  return panel("", el("h2", {}, `Teams · ${s.teams.length} of ${C.MAX_TEAMS}`),
    el("p", { class: "small muted" }, raced ? "The race has run: clear it to rename or remove a team." : "Teams add themselves on the table iPads. Rename or remove one here to fix a typo."),
    rows.length ? el("table", { class: "grid setup-grid team-admin", id: "teamAdmin" }, el("tbody", {}, rows)) : el("p", { class: "muted", id: "noTeamsYet" }, "No teams yet."))
}

/** True once any dial is locked (or the race has run): the budget level is then fixed, so every board is scored on the same caps. */
const budgetFixed = (s) => Boolean(s.race) || s.teams.some((t) => Object.keys(t.choices || {}).length)

/** One budget level for the whole session: it moves every table's cap lines. */
function renderBudget() {
  const level = state.settings.budget || C.DEFAULT_BUDGET
  const fixed = budgetFixed(state)
  const select = el("select", { class: "field", id: "budgetLevel", "aria-label": "Budget level", disabled: fixed }, C.BUDGET_LEVELS.map((b) => el("option", { value: b.id, selected: b.id === level }, `${b.name} budget`)))
  select.addEventListener("change", () => act("/api/host/budget", { budget: select.value }, `${C.budgetFor(select.value).name} budget`))
  return panel("", el("h2", {}, "Budget level"),
    el("div", { class: "row" }, select),
    el("p", { class: "small muted", id: "budgetNote" }, fixed ? `Fixed at ${C.budgetFor(level).name}: a dial has been locked, so every board is scored on the same caps. Restart the experience to change it.` : `${C.budgetFor(level).line} Standard needs no action; change it before the first dial is locked.`))
}

/* ------------------------------------------------------------ upgrades: the SA's reward for a well-argued, in-zone design */

/** The table's upgrades, one tap each. The server checks the rest: finished, in the zone, not upgraded yet. */
function upgradeDialog(team, stationId, by) {
  const station = C.byId(C.STATIONS, stationId)
  const close = () => document.getElementById("upgradeDialog")?.remove()
  close()
  const add = (u) => {
    close()
    act("/api/architect/upgrade", { station: stationId, team: team.id, upgrade: u.id, by }, `${team.name}: ${C.upgradeLabel(u)}`)
  }
  document.body.append(el("div", { class: "drawer-back", id: "upgradeDialog", onclick: (e) => e.target.id === "upgradeDialog" && close() },
    el("div", { class: "drawer confirm upgrade-dialog", role: "dialog", "aria-modal": "true" },
      el("h2", {}, `${WORDS.addUpgrade}: ${team.name}`),
      el("p", { class: "small muted" }, `${station.name}. One upgrade per team per table: it cannot be changed or removed. Tap one to add it.`),
      C.upgradesFor(stationId).map((u) => el("button", { class: "upgrade-option", "data-upgrade": u.id, onclick: () => add(u) },
        el("b", {}, `+${u.gain.toFixed(1)}% · ${u.name}`), el("span", {}, u.text), el("small", {}, `Adds ${C.upgradeSeconds(u.gain).toFixed(2)} s per lap to this table`))),
      el("button", { class: "btn", id: "upgradeCancel", onclick: close }, "Cancel"))))
}

/** Why a finished table is not in the zone, in a few words: the breach, or the targets it missed. */
function whyNot(t) {
  if (!t.board.allowed) return t.board.breaches.map((b) => (b.kind === "fia" ? `Breaks FIA ${b.rule}` : b.title)).join(" · ")
  return t.board.targets.filter((x) => !x.ok).map((x) => `${x.name}: ${x.display} (target ${x.zone})`).join(" · ")
}

/* ------------------------------------------------------------ the progress grid */

const cellKey = (t) => [t.locked, t.finished, t.state, t.fit, t.seconds, t.upgrade?.id]

function progressCell(row, t, raced) {
  const title = !t.finished ? (t.locked ? `${t.locked} of ${t.of} locked` : WORDS.notStarted) : `FIT ${t.fit}`
  return el("div", { class: `fit-cell${t.finished ? " done" : ""}${t.finished && !t.board.allowed ? " blocked" : ""}`, "data-cell": `${row.team.id}-${t.station}` },
    miniFit(t.finished ? t.fit : NaN, { status: t.state, grey: !t.finished, title }),
    el("div", { class: "cell-words" },
      el("b", { class: "cell-status" }, !t.finished ? (t.locked ? `${t.locked} of ${t.of}` : WORDS.notStarted) : t.board.allowed ? `${t.seconds.toFixed(2)} s` : WORDS.notAllowed),
      t.finished ? el("span", { class: "small muted" }, t.board.allowed ? `${WORDS.done} · ${verdictWord(t.board)}` : whyNot(t)) : null,
      t.upgrade ? el("span", { class: "upgrade-tag" }, C.upgradeLabel(t.upgrade)) : null,
      t.inZone && !t.upgrade && !raced ? el("button", { class: "btn small-btn upgrade-btn", "data-upgrade-for": `${row.team.id}-${t.station}`, onclick: () => upgradeDialog(row.team, t.station, "Host") }, WORDS.addUpgrade) : null))
}

function renderProgress(s) {
  if (!s.teams.length) return panel("wide", el("h2", {}, "Progress"), el("p", { class: "muted", id: "noProgress" }, "No teams yet. Teams add themselves on the table iPads and appear here as they join."))
  const rows = standings(s)
  const ids = s.settings.stations
  const raced = Boolean(s.race)
  const head = el("tr", {}, el("th", {}, "Pos"), el("th", {}, "Team"), ...ids.map((id) => el("th", {}, shortName(id))), el("th", {}, "Tables"), el("th", {}, WORDS.secondsFound))
  const body = rows.map((row) => el("tr", { "data-team": row.team.id },
    el("td", {}, el("b", {}, `P${row.position}`)),
    el("td", { class: "team-cell" }, el("i", { class: "swatch", style: `background:${row.team.color}` }), el("b", {}, row.team.name)),
    ...ids.map((id) => el("td", {}, progressCell(row, row.tables[id], raced))),
    el("td", {}, el("b", {}, `${row.done}/${ids.length}`)),
    el("td", { class: "team-seconds", "data-team": row.team.id }, el("b", {}, `${row.seconds.toFixed(2)} s`))))
  const done = rows.reduce((sum, r) => sum + r.done, 0)
  return panel("wide", el("h2", {}, "Progress"),
    el("p", { class: "small muted" }, `A table counts the moment its third choice locks. ${done} of ${rows.length * ids.length} tables done · ${C.budgetFor(s.settings.budget).name} budget. ${WORDS.addUpgrade} appears on a table that is in the zone: use it when a team has argued its case to a Solutions Architect.`),
    el("div", { class: "table-scroll", id: "progressGrid" }, el("table", { class: "grid progress" }, el("thead", {}, head), el("tbody", {}, body))))
}

function renderLinks() {
  return panel("", el("h2", {}, "Table iPads"),
    el("div", { style: "display:grid;gap:6px" }, C.STATIONS.filter((s) => state.settings.stations.includes(s.id)).map((s) => el("a", { href: `/station.html?station=${s.id}`, target: "_blank" }, `${s.name}: ${location.origin}/station.html?station=${s.id}`))))
}

function toolbar() {
  return panel("row wide", instructionsButton("host"),
    el("button", { class: "btn danger small-btn", id: "restartExperience", onclick: restartExperience }, "Restart the experience"),
    button("Log out", () => { logout(); render(true) }, { small: true }),
    el("span", { class: "muted small" }, `${state.teams.length} team${state.teams.length === 1 ? "" : "s"}`))
}

const CONTROL_SLOTS = ["toolbarSlot", "timerSlot", "raceSlot", "progressSlot", "teamsSlot", "budgetSlot", "linksSlot"]

/** The host controls: one slot per panel, each rebuilt only when what it shows changes. Nothing here needs setting up first. */
function renderControl(force) {
  const s = state
  if (force || screen !== "control" || !document.getElementById("hostControls")) {
    screen = "control"
    replaceKeepingScroll(app, el("div", { class: "host-grid", id: "hostControls" }, CONTROL_SLOTS.map((id) => el("div", { id, class: "slot" }))))
  }
  const has = s.teams.length > 0
  const teamNames = s.teams.map((t) => [t.id, t.name, t.color])
  slot("toolbarSlot", [s.teams.length], toolbar)
  slot("timerSlot", [phaseOf(s)], renderTimer)
  slot("raceSlot", [phaseOf(s), s.race?.seed, has, s.race ? teamNames : null], renderRace)
  slot("progressSlot", [standings(s).map((row) => [row.team.id, row.team.name, row.position, row.seconds, ...Object.values(row.tables).map(cellKey)]), s.settings.budget, Boolean(s.race)], () => renderProgress(s))
  slot("teamsSlot", [teamNames, Boolean(s.race)], renderTeams)
  slot("budgetSlot", [s.settings.budget, budgetFixed(s)], renderBudget)
  slot("linksSlot", [s.settings.stations], renderLinks)
}

/* ------------------------------------------------------------ Solutions Architect */

/** One team's finished table as the SA validates it: the three choices, FIT, seconds, in the zone or why not, and the upgrade. */
function architectCard(row, t, station, by, raced) {
  const tone = t.inZone ? "zone" : t.board.allowed ? "off" : "bad"
  return el("div", { class: `sa-card tone-${tone}`, "data-team": row.team.id },
    el("div", { class: "sa-card-head" }, teamChip(row.team), miniFit(t.fit, { status: t.state, size: 44, title: `FIT ${t.fit}` }),
      el("div", { class: "sa-card-result" }, el("b", {}, t.board.allowed ? `${t.seconds.toFixed(2)} s` : "0.00 s"), el("span", { class: `sa-status ${tone}` }, verdictWord(t.board)))),
    el("ul", { class: "sa-choices" }, C.decisionsFor(station.id).map((d) => el("li", {}, `${d.name}: `, el("b", {}, d.options.find((o) => o.id === t.board.choices[d.id]).name)))),
    t.upgrade ? el("p", { class: "upgrade-tag" }, C.upgradeLabel(t.upgrade))
      : t.inZone ? (raced ? null : el("button", { class: "btn go", "data-upgrade-for": row.team.id, onclick: () => upgradeDialog(row.team, station.id, by) }, WORDS.addUpgrade))
        : el("p", { class: "sa-why" }, `Not in the zone, so no upgrade: ${whyNot(t)}`))
}

/** One table's SA view: the teams that have finished it, the teams still playing, and the table's question and brief. */
function renderArchitect(stationId, force) {
  const s = state
  const station = C.byId(C.STATIONS, stationId)
  const me = session()
  const by = me.name || station.architect
  if (force || screen !== `architect:${stationId}` || !document.getElementById("architectView")) {
    screen = `architect:${stationId}`
    replaceKeepingScroll(app, el("div", { class: "sa-view", id: "architectView" }, ["saHead", "saFinished", "saPlaying", "saBrief"].map((id) => el("div", { id, class: "slot" }))))
  }
  const rows = standings(s).map((row) => ({ row, t: row.tables[stationId] }))
  const finished = rows.filter((x) => x.t.finished).sort((a, b) => (s.teams.find((t) => t.id === b.row.team.id).finished?.[stationId]?.at || 0) - (s.teams.find((t) => t.id === a.row.team.id).finished?.[stationId]?.at || 0))
  const playing = rows.filter((x) => !x.t.finished)
  const raced = Boolean(s.race)

  slot("saHead", [stationId, by], () => panel("sa-head",
    el("div", { class: "row" },
      el("h2", { style: `color:${station.color};margin:0` }, station.name),
      el("span", { style: "flex:1" }),
      instructionsButton("architect"),
      button("Log out", () => { logout(); render(true) }, { small: true })),
    el("p", { class: "small muted" }, `Signed in as ${by}. A table counts the moment its third choice locks: nothing waits for you.`),
    el("p", { class: "sa-ask" }, el("b", {}, "Ask the team: "), station.question)))

  slot("saFinished", [finished.map((x) => [x.row.team.id, x.row.team.name, x.row.team.color, cellKey(x.t)]), raced], () => panel("",
    el("h2", {}, `Finished here · ${finished.length}`),
    finished.length ? el("div", { class: "sa-cards", id: "saCards" }, finished.map((x) => architectCard(x.row, x.t, station, by, raced)))
      : el("p", { class: "muted", id: "saNone" }, "No team has finished this table yet. Teams appear here the moment their third choice locks.")))

  slot("saPlaying", [playing.map((x) => [x.row.team.id, x.row.team.name, x.row.team.color, x.t.locked])], () => (playing.length ? panel("",
    el("h2", {}, "Not finished here"),
    el("div", { class: "sa-playing" }, playing.map((x) => el("span", { class: "team-chip" }, el("i", { style: `background:${x.row.team.color}` }), x.row.team.name, el("small", {}, x.t.locked ? ` ${x.t.locked} of ${x.t.of}` : " not started"))))) : null))

  slot("saBrief", [stationId], () => panel("sa-brief", el("details", {}, el("summary", {}, `The ${station.name} hint the teams can open`), briefView(stationId, { compact: true }))))
}

/* ------------------------------------------------------------ restart */

/** Restart: an empty game, open for the next group at once. The host is already behind the PIN, so one confirmation is enough. */
async function restartExperience() {
  if (!(await confirmDialog("Restart the experience? Every team, choice, result and upgrade is deleted, and an empty game opens for the next group.", "Restart"))) return
  act("/api/host/reset", {}, "Restarted: an empty game is open")
}

/* ------------------------------------------------------------ render */

function render(force) {
  if (!state) return
  const me = session()
  if (me.role !== "host" && me.role !== "architect") {
    if (force || screen !== "login") {
      screen = "login"
      renderLogin()
    }
    return
  }
  if (!gameClock(state)) {
    if (screen !== "reconnecting") app.replaceChildren(panel("", el("h2", {}, "Reconnecting to the game server"), el("p", { class: "muted" }, "Retrying every second.")))
    screen = "reconnecting"
    return
  }
  if (me.role === "architect") return renderArchitect(me.station, force)
  renderControl(force)
}

setInterval(() => {
  try {
    const node = document.getElementById("bigTimer")
    if (node && state) setText(node, phaseClock(state))
  } catch (err) {
    console.error("[podium] host timer", err)
  }
}, 250)
