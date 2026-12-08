/**
 * The per-team readout after the race: the result, the car the tables built, the lessons the team
 * achieved, what to do differently (naming the dial, the better setting, why, and the provider's
 * role) and a thumbnail of every board. Also "What we learned": the four principles with how the
 * room did on each. Pure: the race screen, the host and the tests share it.
 */
import * as C from "./catalog.js"
import { boardFor, tableResult, betterSetup } from "./model.js"
import { carFor, carLine } from "./car.js"
import { RACE_POINT_MULT, teamsOnly, beatLine } from "./raceday.js"

const stationOf = (id) => C.byId(C.STATIONS, id)

/**
 * The first three teams of the race, in podium order: 2nd (left), 1st (centre), 3rd (right). The
 * podium is the teams': a computer car that finished ahead of them is not on it. `race` is the
 * saved race: its grid and its result.
 */
export function podium(race) {
  const top = teamsOnly(race?.result?.classification).slice(0, 3).map((row, i) => {
    const g = race.grid.find((x) => x.id === row.id)
    return { id: row.id, name: g.name, color: g.color, place: row.teamPosition ?? i + 1, time: row.time, grid: row.grid, driver: row.driver, beat: beatLine(row) }
  })
  return [top[1], top[0], top[2]].filter(Boolean)
}

/** A race time as m:ss.cc, or "did not finish". */
export const raceTime = (seconds) => (seconds === null || seconds === undefined ? "did not finish" : `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(2).padStart(5, "0")}`)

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

/** The lessons achieved: every finished table in the zone, upgrades, then how the race went. */
export function positivesFor(team, row, race, stationIds = C.STATIONS.map((s) => s.id), budget = C.DEFAULT_BUDGET) {
  const out = []
  const tables = stationIds.map((id) => tableResult(team, id, budget))
  const lessons = tables.filter((t) => t.inZone).sort((a, b) => b.fit - a.fit)
  for (const t of lessons.slice(0, 3)) out.push(`${stationOf(t.station).name} in the zone (${t.seconds.toFixed(2)} s per lap, FIT ${t.fit}): ${stationOf(t.station).lesson.why}`)
  const upgraded = tables.filter((t) => t.upgrade)
  if (out.length < 3 && upgraded.length) out.push(`${stationOf(upgraded[0].station).name}: you made your case and your SA added ${C.upgradeLabel(upgraded[0].upgrade)}.`)
  if (out.length < 3 && row && row.position < row.grid) out.push(`Gained ${row.grid - row.position} place${row.grid - row.position === 1 ? "" : "s"} from the grid${row.driver ? " with a driver at the wheel" : ""}.`)
  if (out.length < 3 && row?.teamPosition === 1) out.push(row.position === 1 ? "Won the race." : "First of the teams home: the top step of the podium.")
  if (out.length < 3 && row?.npcs && row.beat === row.npcs) out.push(`Beat every one of the ${row.npcs} computer cars.`)
  const done = tables.filter((t) => t.finished).length
  if (out.length < 2 && done) out.push(`${done} of ${stationIds.length} tables finished.`)
  if (out.length < 2 && row?.driver) out.push("One of you took the wheel instead of leaving it to the autopilot.")
  if (out.length < 2 && row) out.push(`Finished the race in P${row.teamPosition} of ${teamsOnly(race.result.classification).length} teams${row.npcs ? ` and ${beatLine(row).toLowerCase()}` : ""}.`)
  if (out.length < 2) out.push("You took part in every phase of the session.")
  return out.slice(0, 3)
}

/** The board the race used for each table: the team's own once finished, otherwise the standard setup. */
export function racedBoards(team, stationIds = C.STATIONS.map((s) => s.id), budget = C.DEFAULT_BUDGET) {
  return stationIds.map((id) => {
    const t = tableResult(team, id, budget)
    const board = t.board || boardFor(id, C.BASELINE_CHOICES, budget)
    return { station: id, name: stationOf(id).name, color: stationOf(id).color, finished: t.finished, choices: board.choices, board, seconds: t.seconds, allowed: board.allowed, fit: board.fit, status: board.status, inZone: t.inZone, upgrade: t.upgrade, raced: t.finished ? "finished" : "standard", story: tableStory(team, id, budget).text, targets: board.targets.map((x) => ({ name: x.name, display: x.display, ok: x.ok })) }
  })
}

/** The full readout for one team. `race` is the saved race: the grid it started from and its classification. */
export function readoutFor(team, race, stationIds = C.STATIONS.map((s) => s.id), budget = C.DEFAULT_BUDGET) {
  const rows = race.result.classification
  const row = rows.find((r) => r.id === team.id) || null
  const g = race.grid.find((x) => x.id === team.id) || null
  const boards = racedBoards(team, stationIds, budget)
  const seconds = g ? g.seconds : Math.round(boards.reduce((sum, b) => sum + b.seconds, 0) * 100) / 100
  const tablePoints = g?.points || 0
  const racePoints = row?.racePoints || 0
  const teams = teamsOnly(rows).length
  const beat = beatLine(row)
  const said = row ? `finished P${row.teamPosition} of ${teams} team${teams === 1 ? "" : "s"}${row.teamPosition === 1 && teams > 1 ? ", a win" : ""}${row.driver ? "" : " on autopilot"}${beat ? `, and ${beat.toLowerCase()}` : ""}` : "did not race"
  return {
    team: { id: team.id, name: team.name, color: team.color },
    summary: `You found ${seconds.toFixed(2)} s per lap and started P${row?.grid ?? "–"}; you ${said}.`,
    /* `position` of `of` is among the teams; `overall` of `cars` counts the computer cars too. */
    result: { seconds, position: row?.teamPosition ?? null, of: teams, overall: row?.position ?? null, cars: rows.length, beat: row?.beat ?? 0, npcs: row?.npcs ?? 0, beatLine: beat, grid: row?.grid ?? null, time: row?.time ?? null, driver: Boolean(row?.driver), points: tablePoints + racePoints * RACE_POINT_MULT, racePoints, tablePoints, finished: boards.filter((b) => b.finished).length },
    car: carFor(team, budget, stationIds),
    /* "The best aero grip on the grid" is said of the teams' cars: the computer cars are not what the tables are measured against. */
    carLine: carLine(team.id, teamsOnly(race.grid)),
    boards,
    wentWell: positivesFor(team, row, race, stationIds, budget),
    couldDo: suggestionsFor(team, stationIds, budget),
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
