/**
 * The tuning model: from a table's three dials to its gauges, cap bars, FIA chips and FIT score.
 * Pure and deterministic; the iPads, the host, the server, the race and the tests share it, so the
 * board a team sees is exactly the board that scores, the SA validates and the race uses.
 *
 * FIT (0–100): every target in its zone and inside every cap scores 80–100 (more spare budget,
 * higher FIT). Otherwise FIT is 70 × the mean closeness to each target. Any cap or FIA breach caps
 * FIT at 40, so an over-cap board can never score high.
 */
import * as C from "./catalog.js"

const clamp = (value, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, value))
export const millions = (value) => `$${(value / 1e6).toFixed(1)}M`
const money = (value) => (Math.abs(value) >= 1e6 ? millions(value) : `$${Math.round(value / 1e3)}k`)

export const FIT_ZONE = 80
export const FIT_BREACH_MAX = 40
const FIT_OFF_MAX = 70
/** Spare budget (share of a cap) that earns the full +20 inside the zone. */
const FULL_HEADROOM = 0.5

/** The team's choices with every missing or invalid value replaced by the standard setup. */
export function choicesOf(team) {
  const out = {}
  for (const d of C.DECISIONS) {
    const value = team?.choices?.[d.id]
    out[d.id] = C.validChoice(d.id, value) ? value : d.today
  }
  return out
}

export const pickedOption = (decisionId, choices) => {
  const d = C.decision(decisionId)
  return d.options.find((o) => o.id === choices?.[decisionId]) || d.options.find((o) => o.id === d.today)
}

/** One table's raw physics: target values, money, power and FIA rules broken. */
const PHYSICS = {
  network(o) {
    const link = o("link")
    const path = o("path")
    const garage = o("garage")
    const fia = [link, garage].filter((x) => x.fia)
    return {
      values: { latency: path.ms + garage.ms, availability: link.avail, fia: fia.length === 0 },
      capex: link.capex + path.capex + garage.capex,
      opex: link.opex + path.opex + garage.opex,
      fia: fia.map((x) => ({ rule: x.fia, text: x.fiaText, dial: C.DECISIONS.find((d) => d.options.includes(x)).id })),
      notes: [],
    }
  },
  oem(o) {
    const vendor = o("vendor")
    const chosen = o("payment")
    const pay = chosen.id === "aas" && !vendor.aas ? C.decision("payment").options.find((x) => x.id === "lease") : chosen
    const support = o("support")
    const price = vendor.price
    const supportRate = pay.id === "aas" ? support.aasRate : support.rate
    return {
      values: { perf: vendor.perf, fix: support.hours, lead: pay.id === "aas" && vendor.aasLead ? vendor.aasLead : vendor.lead },
      capex: pay.id === "buy" ? price : 0,
      opex: price * (pay.rate + supportRate),
      fia: [],
      notes: pay.id !== chosen.id ? [`${vendor.name} has no as-a-service programme: this is priced as a lease.`] : [],
      payment: pay.id,
    }
  },
  dc(o) {
    const site = o("location")
    const cool = o("cooling")
    const plan = o("power")
    const station = C.byId(C.STATIONS, "dc")
    const need = station.need * plan.needMult
    const pue = Math.round((cool.pue + site.pueAdd) * 100) / 100
    const delivered = Math.min(cool.coolKW, site.siteKW / pue)
    const facilityKW = need * pue
    return {
      values: { capacity: (delivered / need) * 100, pue, nplus1: site.nplus1 },
      capex: site.capex + cool.capex,
      opex: facilityKW * site.kwPrice,
      power: { name: "Facility power vs site supply", used: facilityKW, cap: site.siteKW, unit: "kW" },
      fia: site.fia ? [{ rule: site.fia, text: site.fiaText, dial: "location" }] : [],
      notes: [],
      need,
      speed: plan.speed,
    }
  },
  compute(o) {
    const size = o("size")
    const chips = o("chips")
    const storage = o("storage")
    const station = C.byId(C.STATIONS, "compute")
    const nodes = size.nodes
    const usage = nodes * chips.capShare
    const feed = Math.min(1, storage.bandwidth / (nodes * chips.io)) * 100
    const itKW = nodes * chips.nodeKW + storage.kw
    return {
      values: { cycles: nodes * chips.cycles * (feed / 100), usage, feed },
      capex: nodes * chips.nodePrice + storage.price,
      opex: nodes * chips.nodeOpex + storage.opex,
      power: { name: "Cluster power vs the 400 kW hall", used: itKW, cap: station.hallKW, unit: "kW" },
      fia: usage > 100 ? [{ rule: "2.4", text: "FIA 2.4: aero CFD must stay inside the compute allowance.", dial: "size" }] : [],
      notes: [],
    }
  },
}

/** Closeness (0–1) of a value to its target; 1 means in the zone. */
function closeness(t, value) {
  if (t.kind === "pass") return value ? 1 : 0
  if (t.kind === "min") return value >= t.target ? 1 : clamp((value - t.lo) / (t.target - t.lo))
  return value <= t.target ? 1 : clamp((t.hi - value) / (t.hi - t.target))
}

const raw = (stationId, choices) => PHYSICS[stationId]((id) => pickedOption(id, choices))

/** Score one table's dials without hints (used by the search for hints and consequences). */
function scoreCore(stationId, choices, budgetId) {
  const station = C.byId(C.STATIONS, stationId)
  const mult = C.budgetFor(budgetId).mult
  const phys = raw(stationId, choices)
  const targets = station.targets.map((t) => {
    const value = phys.values[t.id]
    const close = closeness(t, value)
    return { id: t.id, name: t.name, kind: t.kind, target: t.target, lo: t.lo, hi: t.hi, zone: t.zone, value, display: t.fmt(value), ok: close >= 1, closeness: close }
  })
  const caps = [
    { id: "capex", name: "CapEx", used: phys.capex, cap: station.caps.capex * mult, unit: "$" },
    { id: "opex", name: "Yearly OpEx", used: phys.opex, cap: station.caps.opex * mult, unit: "$" },
  ]
  if (phys.power) caps.push({ id: "power", name: phys.power.name, used: phys.power.used, cap: phys.power.cap, unit: "kW" })
  for (const c of caps) c.over = Math.max(0, c.used - c.cap)
  const met = targets.every((t) => t.ok)
  const breached = caps.some((c) => c.over > 0) || phys.fia.length > 0
  const moneyCaps = caps.filter((c) => c.unit === "$")
  const headroom = moneyCaps.reduce((sum, c) => sum + clamp((c.cap - c.used) / c.cap / FULL_HEADROOM), 0) / moneyCaps.length
  let fit = met ? FIT_ZONE + (100 - FIT_ZONE) * headroom : FIT_OFF_MAX * (targets.reduce((sum, t) => sum + t.closeness, 0) / targets.length)
  if (breached) fit = Math.min(fit, FIT_BREACH_MAX)
  fit = Math.round(fit)
  return { phys, targets, caps, met, breached, fit, inZone: met && !breached }
}

const capText = (c) => (c.unit === "kW" ? `${Math.round(c.used)} kW of ${Math.round(c.cap)} kW` : `${money(c.used)} of ${money(c.cap)}`)

/** Every single-dial change on this table, scored. */
function alternatives(stationId, choices, budgetId) {
  const out = []
  for (const d of C.decisionsFor(stationId)) {
    for (const option of d.options) {
      if (option.id === pickedOption(d.id, choices).id) continue
      const next = { ...choices, [d.id]: option.id }
      out.push({ decision: d, option, core: scoreCore(stationId, next, budgetId) })
    }
  }
  return out.sort((a, b) => b.core.fit - a.core.fit)
}

const capitalise = (text) => text.charAt(0).toUpperCase() + text.slice(1)

/** The best single-dial fix for one problem, phrased "a private cross-connect", or null. */
function fixFor(stationId, choices, budgetId, solved) {
  const best = alternatives(stationId, choices, budgetId).find((alt) => solved(alt.core))
  return best ? { decision: best.decision.id, option: best.option.id, as: best.option.as, fit: best.core.fit } : null
}

/**
 * Every board ever asked for, by table, budget level and the table's three settings: at most
 * 4 × 3 × 27. A board is a pure function of those, so it is worked out once and shared; callers
 * read boards and never change them. This keeps a request light on the server (a cloud host
 * allows a few milliseconds each) and a poll light on an iPad.
 */
const BOARDS = new Map()

/** One table's full board: gauges, cap bars, FIA chips, FIT, one sentence and one hint. */
export function boardFor(stationId, choices, budgetId = C.DEFAULT_BUDGET) {
  const full = choicesOf({ choices })
  const key = `${stationId}|${C.budgetFor(budgetId).id}|${C.decisionsFor(stationId).map((d) => full[d.id]).join("|")}`
  let board = BOARDS.get(key)
  if (!board) BOARDS.set(key, (board = buildBoard(stationId, full, budgetId)))
  return board
}

function buildBoard(stationId, full, budgetId) {
  const station = C.byId(C.STATIONS, stationId)
  const core = scoreCore(stationId, full, budgetId)
  const today = scoreCore(stationId, C.BASELINE_CHOICES, budgetId)
  const targets = core.targets.map((t, i) => ({ ...t, today: today.targets[i].value, todayDisplay: today.targets[i].display }))
  const caps = core.caps.map((c, i) => {
    const out = { ...c, today: today.caps[i].used, display: capText(c) }
    if (c.over > 0) {
      const fix = fixFor(stationId, full, budgetId, (alt) => alt.caps[i].over <= 0)
      const what = c.id === "capex" ? `Over the CapEx envelope by ${money(c.over)}: the FIA would reject this budget.`
        : c.id === "opex" ? `Over the yearly OpEx allowance by ${money(c.over)}: a breach of the $215M cost cap.`
          : `Draws ${Math.round(c.used)} kW, more than the ${Math.round(c.cap)} kW available: it would trip and throttle.`
      out.consequence = `${what}${fix ? ` ${capitalise(fix.as)} would bring it back.` : ""}`
      out.fix = fix
    }
    return out
  })
  const breaches = [
    ...caps.filter((c) => c.over > 0).map((c) => ({ kind: "cap", id: c.id, title: c.id === "power" ? "Over the power limit" : `Over the ${c.id === "capex" ? "CapEx" : "OpEx"} cap`, text: c.consequence })),
    ...core.phys.fia.map((f) => ({ kind: "fia", id: `fia-${f.rule}`, rule: f.rule, dial: f.dial, title: `FIA ${f.rule}`, text: f.text })),
  ]
  const status = core.inZone ? "zone" : breaches.some((b) => b.kind === "cap") ? "over" : breaches.length ? "fia" : "off"
  const metCount = targets.filter((t) => t.ok).length
  const sentence = {
    zone: () => "In the zone and inside both caps.",
    over: () => {
      const b = breaches.find((x) => x.kind === "cap")
      return `${b.title}: ${b.id === "power" ? "the site would trip and throttle" : "the FIA would reject this budget"}.`
    },
    fia: () => `Breaks FIA ${breaches.find((b) => b.kind === "fia").rule}: a rule breach is not allowed.`,
    off: () => `${metCount} of ${targets.length} targets in the zone, inside the caps.`,
  }[status]()

  /* One hint: the most urgent problem, and the single dial setting that fixes it. */
  let hint = null
  let hintFix = null
  const fia = breaches.find((b) => b.kind === "fia")
  const cap = caps.find((c) => c.over > 0)
  const worst = [...targets].filter((t) => !t.ok).sort((a, b) => a.closeness - b.closeness)[0]
  if (fia) {
    hintFix = fixFor(stationId, full, budgetId, (alt) => !alt.phys.fia.some((f) => f.rule === fia.rule))
    hint = `Breaks FIA ${fia.rule}${hintFix ? `: ${hintFix.as} would fix that.` : "."}`
  } else if (cap) {
    hintFix = cap.fix
    hint = cap.fix ? `${capitalise(cap.fix.as)} would bring it back under the cap line.` : cap.consequence
  } else if (worst) {
    const miss = station.targets.find((t) => t.id === worst.id).miss
    const closer = (alt) => alt.targets.find((t) => t.id === worst.id).closeness
    hintFix = fixFor(stationId, full, budgetId, (alt) => closer(alt) >= 1 && !alt.breached) || fixFor(stationId, full, budgetId, (alt) => closer(alt) >= 1)
    if (hintFix) hint = `${miss}: ${hintFix.as} would fix that.`
    else {
      const step = alternatives(stationId, full, budgetId).filter((alt) => closer(alt.core) > worst.closeness).sort((a, b) => closer(b.core) - closer(a.core))[0]
      hintFix = step ? { decision: step.decision.id, option: step.option.id, as: step.option.as, fit: step.core.fit } : null
      hint = `${miss}: ${step ? `start with ${step.option.as}, then check the other dials` : "try another dial"}.`
    }
  } else {
    const better = alternatives(stationId, full, budgetId).find((alt) => alt.core.inZone && alt.core.fit > core.fit)
    hint = better ? `In the zone. ${capitalise(better.option.as)} would leave more budget spare (FIT ${better.core.fit}).` : "In the zone with budget to spare."
  }

  return {
    station: stationId,
    budget: C.budgetFor(budgetId).id,
    choices: Object.fromEntries(C.decisionsFor(stationId).map((d) => [d.id, full[d.id]])),
    targets,
    caps,
    breaches,
    notes: core.phys.notes,
    met: core.met,
    inZone: core.inZone,
    fit: core.fit,
    todayFit: today.fit,
    status,
    sentence,
    hint,
    hintFix,
    payment: core.phys.payment || null,
    speed: core.phys.speed || 1,
    values: { ...core.phys.values },
    ...outcomeOf(station, { status, inZone: core.inZone, fit: core.fit, todayFit: today.fit, targets, caps, breaches }),
  }
}

/* ------------------------------------------------------------ seconds found per lap */

/** The most one table can find: 4 tables × 0.35 s ≈ 1.4 s a lap for a perfect team. */
export const SECONDS_MAX = 0.35
const SECONDS_ZONE = 0.25
export const SECONDS_OFF_MAX = 0.2

/** What a missed target costs the F1 team, in plain English. */
const IMPACT = {
  latency: "the strategy call arrives too late",
  availability: "the pit wall goes blind when a link drops",
  perf: "too few simulations per dollar",
  fix: "Saturday's failure could miss Sunday's race",
  lead: "the kit arrives after the season starts",
  capacity: "the GPUs throttle",
  pue: "the power bill eats the cost cap",
  cycles: "too few aero upgrades this season",
  feed: "nodes sit idle waiting for data",
  nplus1: "one failure stops the cluster",
}

/** A missed target in a few words, for the outcome line. */
const SHORT_MISS = {
  latency: "Latency too high",
  availability: "Link offline too often",
  perf: "Not enough performance",
  fix: "Fixes too slow",
  lead: "Kit arrives too late",
  capacity: "Not enough power and cooling",
  pue: "PUE too high",
  nplus1: "No N+1 backup",
  cycles: "Too few design cycles",
  usage: "Over the FIA compute cap",
  feed: "Storage too slow",
  fia: "Breaks an FIA rule",
}

const CAP_OUTCOME = {
  capex: "Over the CapEx cap: the FIA would reject this.",
  opex: "Over the OpEx cap: a breach of the cost cap.",
  power: "Over the power limit: the site would trip.",
}

/**
 * Seconds found per lap: 0.00 on the standard setup, up to 0.20 s closing in on the targets, and
 * 0.25–0.35 s in the zone (more budget spare, more time). A cap or FIA breach is not allowed and
 * finds no time.
 */
function outcomeOf(station, b) {
  const fmt = (s) => `${s.toFixed(2)} s`
  if (b.status === "over" || b.status === "fia") {
    const cap = b.caps.find((c) => c.over > 0)
    const fia = b.breaches.find((x) => x.kind === "fia")
    return { seconds: 0, allowed: false, outcome: cap ? CAP_OUTCOME[cap.id] : `Breaks FIA ${fia.rule}: not allowed, so no time counts.` }
  }
  if (b.inZone) {
    const seconds = Math.round((SECONDS_ZONE + (SECONDS_MAX - SECONDS_ZONE) * clamp((b.fit - FIT_ZONE) / (100 - FIT_ZONE))) * 100) / 100
    return { seconds, allowed: true, outcome: `You've found ${fmt(seconds)} per lap and you're inside ${b.caps.length === 2 ? "both caps" : "every cap"}.` }
  }
  const span = Math.max(1, FIT_ZONE - Math.min(b.todayFit, FIT_ZONE - 1))
  const seconds = Math.round(SECONDS_OFF_MAX * clamp((b.fit - b.todayFit) / span) * 100) / 100
  const worst = [...b.targets].filter((t) => !t.ok).sort((x, y) => x.closeness - y.closeness)[0]
  const miss = SHORT_MISS[worst.id] || station.targets.find((t) => t.id === worst.id).miss
  return { seconds, allowed: true, outcome: `${miss}: ${IMPACT[worst.id] || "off target"}. ${fmt(seconds)} found.` }
}

/** Seconds found per lap across the boards the race sees. */
export function secondsTotal(ev, stationIds = Object.keys(ev.boards || {})) {
  return Math.round(stationIds.reduce((sum, id) => sum + (ev.boards?.[id]?.seconds || 0), 0) * 100) / 100
}

/** Every table's board for a team (missing dials sit at the standard setup). */
export function evaluate(team, budgetId = C.DEFAULT_BUDGET, stationIds = C.STATIONS.map((s) => s.id)) {
  const choices = choicesOf(team)
  const boards = Object.fromEntries(stationIds.map((id) => [id, boardFor(id, choices, budgetId)]))
  const fit = Object.fromEntries(stationIds.map((id) => [id, boards[id].fit]))
  const system = stationIds.length ? stationIds.reduce((sum, id) => sum + fit[id], 0) / stationIds.length / 100 : 0.5
  const seconds = Object.fromEntries(stationIds.map((id) => [id, boards[id].seconds]))
  return { choices, budget: C.budgetFor(budgetId).id, boards, fit, seconds, secondsTotal: secondsTotal({ boards }, stationIds), system, penalties: penaltiesFor(boards) }
}

/** FIA and cost-cap penalties the race stewards may hand out, with the chance of being caught. */
const FIA_PENALTY = {
  "5.3": { id: "tunnel", p: 0.6, points: 5, seconds: 0, text: "Only one encrypted tunnel to the factory (FIA 5.3 asks for two on separate paths)." },
  "5.2": { id: "wifi", p: 0.8, points: 6, seconds: 5, text: "Car data dumped over garage Wi-Fi instead of the wired umbilical (FIA 5.2)." },
  "4.1": { id: "nplus1", p: 0.5, points: 6, seconds: 0, text: "Race-critical infrastructure without N+1 power and cooling (FIA 4.1)." },
  "2.4": { id: "overrun", p: 0.5, points: 8, seconds: 0, text: "The cluster ran CFD beyond the FIA compute allowance (FIA 2.4)." },
}

function penaltiesFor(boards) {
  const out = []
  for (const board of Object.values(boards)) {
    for (const b of board.breaches) {
      if (b.kind === "fia" && FIA_PENALTY[b.rule]) out.push({ ...FIA_PENALTY[b.rule], station: board.station, dial: b.dial })
      if (b.kind === "cap" && b.id !== "power") out.push({ id: `${board.station}-${b.id}`, station: board.station, dial: board.caps.find((c) => c.id === b.id)?.fix?.decision || C.decisionsFor(board.station)[0].id, p: 1, points: 10, seconds: 0, text: b.text.split(":")[0] + ` at ${C.byId(C.STATIONS, board.station).name}.` })
    }
  }
  return out
}

/* ------------------------------------------------------------ finished tables, upgrades and the standings */

const ALL = C.STATIONS.map((s) => s.id)
const round2 = (value) => Math.round(value * 100) / 100

/** The dials a team has locked at a table: a choice, once made, is a lock. */
export function lockedDials(team, stationId) {
  const choices = team?.choices || {}
  return C.decisionsFor(stationId).map((d) => d.id).filter((id) => C.validChoice(id, choices[id]))
}

/** A table is finished, and scores, the moment its three dials hold a choice. */
export const isFinished = (team, stationId) => lockedDials(team, stationId).length === C.decisionsFor(stationId).length
export const finishedStations = (team, stationIds = ALL) => stationIds.filter((id) => isFinished(team, id))

/**
 * One team at one table: how many dials are locked, the board once it is finished, any upgrade the
 * Solutions Architect added, and the seconds it counts for (the board's plus the upgrade's). A table
 * that is not finished is the standard setup: 0.00 s. `state` is none, partial, zone, off, over or fia.
 */
export function tableResult(team, stationId, budgetId = C.DEFAULT_BUDGET) {
  const locked = lockedDials(team, stationId).length
  const of = C.decisionsFor(stationId).length
  if (locked < of) return { station: stationId, locked, of, finished: false, state: locked ? "partial" : "none", board: null, fit: null, inZone: false, upgrade: null, seconds: 0, points: 0 }
  const board = boardFor(stationId, team.choices, budgetId)
  const upgrade = board.inZone ? C.upgrade(stationId, team?.upgrades?.[stationId]?.id) : null
  const seconds = round2(board.seconds + (upgrade ? C.upgradeSeconds(upgrade.gain) : 0))
  return { station: stationId, locked, of, finished: true, state: board.status, board, fit: board.fit, inZone: board.inZone, upgrade, seconds, points: C.tablePoints(board.fit) }
}

/**
 * The team as the race sees it: dials only from finished tables; every other table stays on the
 * standard setup. `notPlayed` lists the tables that were not finished.
 */
export function effectiveTeam(team, stationIds = ALL) {
  const done = new Set(finishedStations(team, stationIds))
  const choices = {}
  for (const [key, value] of Object.entries(team?.choices || {})) {
    const d = C.decision(key)
    if (d && done.has(d.station)) choices[key] = value
  }
  return { ...team, choices, finished: [...done], notPlayed: stationIds.filter((id) => !done.has(id)) }
}

/** A team's score so far: every table's result, the seconds found per lap, the table points and how many tables are done. */
export function teamScore(team, budgetId = C.DEFAULT_BUDGET, stationIds = ALL) {
  const tables = Object.fromEntries(stationIds.map((id) => [id, tableResult(team, id, budgetId)]))
  const list = Object.values(tables)
  return { tables, seconds: round2(list.reduce((sum, t) => sum + t.seconds, 0)), points: list.reduce((sum, t) => sum + t.points, 0), done: list.filter((t) => t.finished).length }
}

/** The seconds per lap a team has found: finished tables as locked (plus upgrades), the rest on the standard setup. */
export const teamSeconds = (team, budgetId = C.DEFAULT_BUDGET, stationIds = ALL) => teamScore(team, budgetId, stationIds).seconds

/** The ladder: every team with its score, most seconds found first (then table points, then name), with its position. */
export function standings(state) {
  const ids = state?.settings?.stations || ALL
  const budget = state?.settings?.budget || C.DEFAULT_BUDGET
  return (state?.teams || [])
    .map((team) => ({ team, ...teamScore(team, budget, ids) }))
    .sort((a, b) => b.seconds - a.seconds || b.points - a.points || a.team.name.localeCompare(b.team.name))
    .map((row, i) => ({ ...row, position: i + 1 }))
}

/**
 * What would have found more time at a finished table: the setup closest to the team's own (fewest
 * dials changed, then the most seconds) that finds more. Null when nothing does: a winning setup.
 */
export function betterSetup(stationId, choices, budgetId = C.DEFAULT_BUDGET) {
  const own = boardFor(stationId, choices, budgetId)
  const dials = C.decisionsFor(stationId)
  const changed = (b) => dials.filter((d) => b.choices[d.id] !== own.choices[d.id])
  const better = allBoards(stationId, budgetId)
    .filter((b) => b.seconds > own.seconds && (b.inZone || !own.inZone))
    .sort((a, b) => (b.inZone - a.inZone) || changed(a).length - changed(b).length || b.seconds - a.seconds || b.fit - a.fit)[0]
  if (!better) return null
  return { board: better, gain: round2(better.seconds - own.seconds), changes: changed(better).map((d) => ({ decision: d, from: pickedOption(d.id, own.choices), to: pickedOption(d.id, better.choices) })) }
}

/** Every combination of one table's three dials, scored (for the verdict and the tests). */
export function allBoards(stationId, budgetId = C.DEFAULT_BUDGET) {
  const [a, b, c] = C.decisionsFor(stationId)
  const out = []
  for (const x of a.options) for (const y of b.options) for (const z of c.options) out.push(boardFor(stationId, { [a.id]: x.id, [b.id]: y.id, [c.id]: z.id }, budgetId))
  return out
}
