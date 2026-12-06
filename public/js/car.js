/**
 * The car a team built. Each table sets one attribute of it, from that table's result: finished and
 * in the zone, finished but off target, not allowed (a cap or FIA breach), or not played, plus any
 * upgrade the Solutions Architect added. Pure: the hub, the driver page, the projector, the server
 * and the tests share it. physics.js turns the attributes into a car that drives.
 *
 *   CFD Supercomputer   → aero grip     how fast the car takes corners
 *   Datacenter & Power  → power         acceleration and top speed
 *   OEMs                → consistency   how well the car keeps its pace over the race
 *   Connectivity        → pit wall      how early and how accurately the braking cue shows
 */
import * as C from "./catalog.js"
import { tableResult, FIT_ZONE, SECONDS_OFF_MAX } from "./model.js"

export const ATTRIBUTES = [
  { id: "aero", station: "compute", name: "Aero grip", what: "how fast the car takes corners" },
  { id: "power", station: "dc", name: "Power", what: "acceleration and top speed" },
  { id: "consistency", station: "oem", name: "Consistency", what: "how well the car keeps its pace over the race" },
  { id: "pitwall", station: "network", name: "Pit wall", what: "how early and how accurately the braking cue shows" },
]
export const attributeOf = (stationId) => ATTRIBUTES.find((a) => a.station === stationId)

/** In the zone is worth +3% to +5% with FIT; off target up to +1.5%; a breach costs 3% and a start penalty; an upgrade adds its 1–2%. */
export const ZONE_PCT = [3, 5]
export const OFF_PCT_MAX = 1.5
export const BREACH_PCT = -3
/** Seconds held on the grid after lights out: 1.5 for one table that is not allowed, 2 for more. */
export const startHold = (breaches) => (breaches ? Math.min(2, 1 + 0.5 * breaches) : 0)

const round1 = (value) => Math.round(value * 10) / 10
const signed = (pct) => `${pct > 0 ? "+" : pct < 0 ? "−" : "±"}${Math.abs(pct).toFixed(1)}%`

/** One attribute from one table's result: its percentage against the standard car, and the reason in a few words. */
export function attributeFor(result) {
  const station = C.byId(C.STATIONS, result.station)
  const meta = attributeOf(result.station)
  let pct = 0
  let why = result.locked ? `${station.name} not finished (${result.locked} of ${result.of})` : `${station.name} not played`
  if (result.finished && !result.board.allowed) {
    pct = BREACH_PCT
    why = `${station.name} not allowed`
  } else if (result.inZone) {
    pct = ZONE_PCT[0] + (ZONE_PCT[1] - ZONE_PCT[0]) * Math.min(1, Math.max(0, (result.fit - FIT_ZONE) / (100 - FIT_ZONE)))
    why = `${station.name} in the zone`
  } else if (result.finished) {
    pct = OFF_PCT_MAX * Math.min(1, result.board.seconds / SECONDS_OFF_MAX)
    why = `${station.name} off target`
  }
  if (result.upgrade) {
    pct += result.upgrade.gain
    why += `, plus ${result.upgrade.name}`
  }
  pct = round1(pct)
  return { id: meta.id, name: meta.name, what: meta.what, station: result.station, pct, value: Math.round((1 + pct / 100) * 1000) / 1000, breach: Boolean(result.finished && !result.board.allowed), reason: why, line: `${meta.name} ${signed(pct)}: ${why}` }
}

/**
 * The car for a team: its four attributes (the tables in play; a table not in play is the standard
 * 1.00), the multipliers physics.js takes, and the seconds it is held at the start.
 */
export function carFor(team, budgetId = C.DEFAULT_BUDGET, stationIds = C.STATIONS.map((s) => s.id)) {
  const attributes = ATTRIBUTES.filter((a) => stationIds.includes(a.station)).map((a) => attributeFor(tableResult(team, a.station, budgetId)))
  const breaches = attributes.filter((a) => a.breach).length
  const values = Object.fromEntries(ATTRIBUTES.map((a) => [a.id, attributes.find((x) => x.id === a.id)?.value ?? 1]))
  return { attributes, values, hold: startHold(breaches), breaches }
}

/** "Your CFD result gave you the best aero grip on the grid": one line on the car for a team's readout, from the whole grid. */
export function carLine(teamId, grid) {
  const mine = grid.find((g) => g.id === teamId)
  if (!mine) return null
  const best = ATTRIBUTES.map((a) => ({ a, value: mine.car[a.id], top: Math.max(...grid.map((g) => g.car[a.id])), low: Math.min(...grid.map((g) => g.car[a.id])) }))
  const station = (a) => C.byId(C.STATIONS, a.station).name
  const lead = best.filter((x) => x.value > 1 && x.value === x.top).sort((x, y) => y.value - x.value)[0]
  if (lead) return `Your ${station(lead.a)} result gave you ${grid.filter((g) => g.car[lead.a.id] === lead.top).length > 1 ? "the joint best" : "the best"} ${lead.a.name.toLowerCase()} on the grid (${signed(round1((lead.value - 1) * 100))}).`
  const worst = best.filter((x) => x.value < 1).sort((x, y) => x.value - y.value)[0]
  if (worst) return `Your ${station(worst.a)} result cost you ${worst.a.name.toLowerCase()} (${signed(round1((worst.value - 1) * 100))}) and held you on the grid at the start.`
  const strong = [...best].sort((x, y) => y.value - x.value)[0]
  if (strong.value > 1) return `Your strongest attribute was ${strong.a.name.toLowerCase()} (${signed(round1((strong.value - 1) * 100))}), from ${station(strong.a)}.`
  return "You raced the standard car: no table was finished in time to change it."
}
