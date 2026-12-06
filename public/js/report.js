/**
 * The per-team readout after the race: the result, the lessons the team achieved, what to do
 * differently (naming the dial, the better setting, why, and the provider's role), the race
 * incidents and a thumbnail of every board the race used. Also "What we learned": the four
 * principles with how the room did on each. Pure: the race screen, the host and the tests share it.
 */
import * as C from "./catalog.js"
import { boardFor, tableResult, betterSetup } from "./model.js"

const stationOf = (id) => C.byId(C.STATIONS, id)

/** The top three of the championship, in podium order: 2nd (left), 1st (centre), 3rd (right). */
export function podium(race) {
  const top = (race?.standings || []).slice(0, 3).map((s, i) => ({ ...s, place: i + 1 }))
  return [top[1], top[0], top[2]].filter(Boolean)
}

/** What happened at one table, in one line: finished (and how), part-way, or not played. */
export function tableStory(team, id, budget = C.DEFAULT_BUDGET) {
  const t = tableResult(team, id, budget)
  if (!t.finished) return { status: t.state, text: t.locked ? `Only ${t.locked} of ${t.of} choices were locked, so this table stayed on the standard setup.` : "Not played: this table stayed on the standard setup." }
  const upgrade = t.upgrade ? ` Your SA added ${C.upgradeLabel(t.upgrade)}.` : ""
  if (t.inZone) return { status: "zone", text: `Finished in the zone.${upgrade}` }
  if (!t.board.allowed) return { status: t.state, text: `Finished, but not allowed: ${t.board.breaches[0].title.toLowerCase()}.` }
  return { status: "off", text: "Finished, off target." }
}

/** "Route to the data centre: Private cross-connect instead of Public internet", for every dial a better setup changes. */
export const changeText = (better) => better.changes.map((c) => `${c.decision.name}: ${c.to.name} instead of ${c.from.name}`).join("; ")

/** 2–3 suggestions: each names the dial, the better setting and why, and quotes the provider's role. */
export function suggestionsFor(team, stationIds = C.STATIONS.map((s) => s.id), budget = C.DEFAULT_BUDGET) {
  const tips = []
  for (const id of stationIds) {
    const station = stationOf(id)
    const t = tableResult(team, id, budget)
    if (!t.finished) {
      tips.push({ station: id, decision: null, better: null, gain: 1, text: `${station.name}: ${t.locked ? `only ${t.locked} of ${t.of} choices were locked` : "not played"}, so it stayed on the standard setup and found 0.00 s. A finished table in the zone finds 0.25 s or more.` })
      continue
    }
    const better = betterSetup(id, team.choices, budget)
    if (!better || (t.inZone && better.gain < 0.02)) continue
    const first = better.changes[0]
    tips.push({
      station: id,
      decision: first.decision.id,
      better: first.to.id,
      gain: better.gain + (t.inZone ? 0 : 0.5),
      text: `${station.name} · ${changeText(better)} (${t.board.seconds.toFixed(2)} → ${better.board.seconds.toFixed(2)} s per lap, FIT ${t.fit} → ${better.board.fit}). ${first.decision.why} How a provider helps: ${first.decision.how}`,
    })
  }
  tips.sort((a, b) => b.gain - a.gain)
  const out = tips.slice(0, 3)
  if (out.length < 2) out.push({ station: null, decision: null, better: null, gain: 0, text: "Make your case to each Solutions Architect: an in-zone table can earn an upgrade worth 1–2%." })
  if (out.length < 2) out.push({ station: null, decision: null, better: null, gain: 0, text: "Every table was in the zone: next time, look for the setting that leaves the most budget spare." })
  return out
}

const GOOD_INCIDENT = {
  fibreSafe: "The satellite backup kept you online through the fibre cut.",
  heatSafe: "Your cooling and 85% power cap kept you stable in the heat spike.",
  cache: "Your flash cache answered what-ifs instantly and brought the stop forward.",
  edge: "Your garage edge cache kept telemetry flowing through a link blip.",
  node: "4-hour support had a failed node back before the race.",
}

/** The lessons achieved: every finished table in the zone, upgrades, then good moments from the race. */
export function positivesFor(team, row, race, stationIds = C.STATIONS.map((s) => s.id), budget = C.DEFAULT_BUDGET) {
  const out = []
  const tables = stationIds.map((id) => tableResult(team, id, budget))
  const lessons = tables.filter((t) => t.inZone).sort((a, b) => b.fit - a.fit)
  for (const t of lessons.slice(0, 3)) out.push(`${stationOf(t.station).name} in the zone (${t.seconds.toFixed(2)} s per lap, FIT ${t.fit}): ${stationOf(t.station).lesson.why}`)
  const upgraded = tables.filter((t) => t.upgrade)
  if (out.length < 3 && upgraded.length) out.push(`${stationOf(upgraded[0].station).name}: you made your case and your SA added ${C.upgradeLabel(upgraded[0].upgrade)}.`)
  for (const inc of row?.incidents || []) {
    if (out.length >= 3) break
    const text = inc.good ? GOOD_INCIDENT[inc.id] : null
    if (text && !out.includes(text)) out.push(text)
  }
  const done = tables.filter((t) => t.finished).length
  if (out.length < 2 && done) out.push(`${done} of ${stationIds.length} tables finished.`)
  if (out.length < 3 && row?.underSC) out.push("Your pit wall reacted to the Safety Car and pitted cheaply.")
  if (out.length < 3 && row && !row.caught.length) out.push("A clean FIA audit: no penalty points.")
  if (out.length < 2 && row?.position && row.position < row.grid) out.push(`Gained ${row.grid - row.position} place${row.grid - row.position === 1 ? "" : "s"} from the grid.`)
  if (out.length < 2 && row) out.push(`Finished the race in P${row.position} of ${race.results.length}.`)
  if (out.length < 2) out.push("You took part in every phase of the session.")
  return out.slice(0, 3)
}

/** The race incidents and FIA penalties that touched this team, in lap order. */
export function incidentsFor(teamId, race) {
  return (race?.events || []).filter((e) => e.team === teamId && ["bad", "good", "penalty"].includes(e.kind)).map((e) => ({ lap: e.lap, kind: e.kind, text: e.text, lesson: e.lesson || null, station: e.station || null }))
}

/** The board the race used for each table: the team's own once finished, otherwise the standard setup. */
export function racedBoards(team, stationIds = C.STATIONS.map((s) => s.id), budget = C.DEFAULT_BUDGET) {
  return stationIds.map((id) => {
    const t = tableResult(team, id, budget)
    const board = t.board || boardFor(id, C.BASELINE_CHOICES, budget)
    return { station: id, name: stationOf(id).name, color: stationOf(id).color, finished: t.finished, choices: board.choices, board, seconds: t.seconds, allowed: board.allowed, fit: board.fit, status: board.status, inZone: t.inZone, upgrade: t.upgrade, raced: t.finished ? "finished" : "standard", story: tableStory(team, id, budget).text, targets: board.targets.map((x) => ({ name: x.name, display: x.display, ok: x.ok })) }
  })
}

/** The full readout for one team. */
export function readoutFor(team, race, stationIds = C.STATIONS.map((s) => s.id), budget = C.DEFAULT_BUDGET) {
  const row = race.results.find((r) => r.id === team.id)
  const champ = race.standings.findIndex((s) => s.id === team.id) + 1
  const boards = racedBoards(team, stationIds, budget)
  const seconds = Number.isFinite(row?.found) ? row.found : Math.round(boards.reduce((sum, b) => sum + b.seconds, 0) * 100) / 100
  const said = row ? `P${row.position} of ${race.results.length}${row.position === 1 ? ", a win" : ""} and ${row.score} points` : "no result"
  return {
    team: { id: team.id, name: team.name, color: team.color },
    summary: `You found ${seconds.toFixed(2)} s per lap; the race said ${said}.`,
    result: { seconds, position: row?.position ?? null, of: race.results.length, championship: champ || null, points: row?.score ?? 0, racePoints: row?.racePoints ?? 0, tablePoints: row?.pitch ?? 0, penaltyPoints: row?.penaltyPoints ?? 0, finished: boards.filter((b) => b.finished).length },
    boards,
    wentWell: positivesFor(team, row, race, stationIds, budget),
    couldDo: suggestionsFor(team, stationIds, budget),
    incidents: incidentsFor(team.id, race),
  }
}

/**
 * "What we learned": the four principles, each with how the room did ("6 of 9 teams finished in
 * the zone") and how many upgrades the Solutions Architect handed out.
 */
export function learnedFor(state) {
  const ids = state?.settings?.stations || C.STATIONS.map((s) => s.id)
  const budget = state?.settings?.budget || C.DEFAULT_BUDGET
  const teams = state?.teams || []
  return ids.map((id) => {
    const station = stationOf(id)
    const results = teams.map((team) => tableResult(team, id, budget))
    const finished = results.filter((t) => t.finished).length
    const inZone = results.filter((t) => t.inZone).length
    const upgrades = results.filter((t) => t.upgrade).length
    const room = !teams.length ? "No teams played." : !finished ? "No team finished this table." : `${inZone} of ${finished} team${finished === 1 ? "" : "s"} finished in the zone${finished < teams.length ? ` (${teams.length - finished} did not finish it)` : ""}.`
    return { station: id, name: station.name, color: station.color, why: station.lesson.why, provider: station.lesson.provider, teams: teams.length, finished, inZone, upgrades, room }
  })
}
