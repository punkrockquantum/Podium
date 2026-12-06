import { test } from "node:test"
import assert from "node:assert/strict"
import * as C from "../public/js/catalog.js"
import { boardFor, evaluate, effectiveTeam, choicesOf, allBoards, FIT_ZONE, FIT_BREACH_MAX, secondsTotal, teamSeconds, teamScore, tableResult, standings, betterSetup, lockedDials, isFinished, SECONDS_MAX } from "../public/js/model.js"
import { BRIEFS, briefText } from "../public/js/briefs.js"
import { learnedFor } from "../public/js/report.js"
import { GOOD, IDS, pick, finishedAt } from "./routes.js"

const words = (text) => text.trim().split(/\s+/).length
const LEVELS = C.BUDGET_LEVELS.map((b) => b.id)

test("four tables: a problem card, 2–3 targets, cap lines and three dials of three settings", () => {
  assert.deepEqual(C.STATIONS.map((s) => s.id), ["network", "oem", "dc", "compute"])
  assert.deepEqual(C.STATIONS.map((s) => s.name), ["Connectivity", "OEMs", "Datacenter & Power", "CFD Supercomputer"])
  for (const s of C.STATIONS) {
    assert.ok(words(s.problem) <= 20, `${s.id} problem is at most 20 words: "${s.problem}"`)
    assert.ok(s.targets.length >= 2 && s.targets.length <= 3, `${s.id} has 2–3 targets`)
    assert.ok(s.caps.capex > 0 && s.caps.opex > 0, `${s.id} has CapEx and OpEx caps`)
    assert.ok(s.today.length > 10 && s.looking.length > 10 && s.architect.endsWith("Architect"))
    assert.ok(s.lesson.why.length > 10 && s.lesson.provider.length > 10, `${s.id} has a lesson`)
    const ds = C.decisionsFor(s.id)
    assert.equal(ds.length, 3, `${s.id} has three dials`)
    for (const d of ds) {
      assert.equal(d.options.length, 3, `${d.id} has three settings`)
      assert.ok(d.options.some((o) => o.id === d.today), `${d.id}: today's setting is one of the three`)
      assert.ok(words(d.why) <= 18 && d.why.length > 10, `${d.id} "why it matters" is at most 18 words: "${d.why}"`)
      assert.ok(words(d.how) <= 18 && d.how.length > 10, `${d.id} "how a provider helps" is at most 18 words: "${d.how}"`)
      assert.ok(words(d.what) <= 18 && d.what.length > 10, `${d.id} says what it decides in at most 18 words: "${d.what}"`)
      for (const o of d.options) {
        assert.ok(words(o.text) <= 12, `${d.id}/${o.id} setting is at most 12 words: "${o.text}"`)
        assert.ok(o.fact.length > 5 && words(o.fact) <= 14, `${d.id}/${o.id} gives its figures in a few words: "${o.fact}"`)
      }
    }
  }
  assert.equal(C.DECISIONS.length, 12)
  for (const old of ["ai", "storage", "governance"]) assert.ok(C.RETIRED_STATIONS[old], `${old} is listed as retired`)
  assert.equal(C.TIERS, undefined, "per-team tiers are gone")
})

test("ten distinct team colours, and an untimed session with a 40-minute timer on offer", () => {
  assert.equal(new Set(C.TEAM_COLORS).size, 10)
  assert.equal(C.MAX_TEAMS, 10)
  assert.equal(C.MIN_TEAMS, undefined, "a game starts with no teams: they add themselves")
  assert.equal(C.SESSION.timerMinutes, 40)
  assert.equal(C.sessionTotal, undefined, "the fixed session plan is gone")
})

test("the standard setup is coherent, and out of the zone at every table on every budget", () => {
  for (const level of LEVELS) {
    for (const s of C.STATIONS) {
      const b = boardFor(s.id, C.BASELINE_CHOICES, level)
      assert.equal(b.inZone, false, `${s.id} baseline at ${level}: FIT ${b.fit}`)
      assert.ok(b.fit < FIT_ZONE)
      assert.equal(b.todayFit, b.fit)
    }
  }
  assert.deepEqual(choicesOf({}), C.BASELINE_CHOICES, "a team that never touches a dial is on the standard setup")
  const ch = choicesOf({ choices: { link: "bogus", cooling: "liquid", ai: "old" } })
  assert.equal(ch.link, "single", "an invalid setting falls back to the standard one")
  assert.equal(ch.cooling, "liquid")
  assert.equal(Object.keys(ch).length, 12)
})

test("at least two in-zone answers per table inside the caps at Standard, and the reference build is one", () => {
  for (const s of C.STATIONS) {
    const zone = allBoards(s.id, "standard").filter((b) => b.inZone)
    assert.ok(zone.length >= 2, `${s.id}: ${zone.length} in-zone answers`)
    for (const b of zone) {
      assert.ok(b.fit >= FIT_ZONE && b.fit <= 100)
      assert.ok(b.caps.every((c) => c.over === 0) && b.breaches.length === 0)
    }
    const ref = boardFor(s.id, GOOD, "standard")
    assert.ok(ref.inZone, `reference build at ${s.id}: FIT ${ref.fit}`)
    console.log(`[zone] ${s.id}: ${LEVELS.map((l) => `${l} ${allBoards(s.id, l).filter((b) => b.inZone).length}`).join(", ")} · baseline FIT ${boardFor(s.id, {}, "standard").fit} · reference FIT ${ref.fit}`)
  }
})

test("FIT: in the zone scores 80–100; crossing a cap or an FIA rule caps it at 40", () => {
  const inZone = boardFor("oem", pick("oem"))
  assert.equal(inZone.status, "zone")
  assert.ok(inZone.fit >= 80)
  const overCap = boardFor("oem", { vendor: "dgx", payment: "buy", support: "4h" })
  assert.equal(overCap.status, "over")
  assert.ok(overCap.fit <= FIT_BREACH_MAX, `over the CapEx cap: FIT ${overCap.fit}`)
  const capex = overCap.caps.find((c) => c.id === "capex")
  assert.ok(capex.over > 0)
  assert.match(capex.consequence, /Over the CapEx envelope by \$[\d.]+[kM]: the FIA would reject this budget\./)
  assert.ok(capex.fix, "a cap breach names a one-dial fix")
  assert.match(capex.consequence, /would bring it back/)
  const fia = boardFor("network", { ...pick("network"), garage: "wifi" })
  assert.equal(fia.status, "fia")
  assert.ok(fia.fit <= FIT_BREACH_MAX)
  assert.ok(fia.breaches.some((b) => b.kind === "fia" && b.rule === "5.2" && b.dial === "garage"))
  assert.match(fia.hint, /^Breaks FIA 5\.2: .+ would fix that\.$/)
  const power = boardFor("compute", { size: "large", chips: "gpu", storage: "cache" })
  assert.ok(power.caps.find((c) => c.id === "power").over > 0, "28 GPU nodes trip the 400 kW hall")
  assert.ok(power.fit <= FIT_BREACH_MAX)
  const off = boardFor("network", { link: "redundant", path: "public", garage: "umbilical" })
  assert.equal(off.status, "off")
  assert.ok(off.fit > FIT_BREACH_MAX && off.fit < FIT_ZONE, `out of the zone, inside the caps: FIT ${off.fit}`)
  assert.match(off.sentence, /^2 of 3 targets in the zone/)
  assert.match(off.hint, /Latency is still too high: .+ would fix that\./)
  for (const s of C.STATIONS) for (const b of allBoards(s.id)) {
    assert.ok(b.fit >= 0 && b.fit <= 100)
    if (b.breaches.length) assert.ok(b.fit <= FIT_BREACH_MAX, `${s.id} ${JSON.stringify(b.choices)} breached but FIT ${b.fit}`)
    assert.ok(b.sentence.length > 5 && b.hint.length > 5)
  }
})

test("the budget level moves every money cap line, never the power limits", () => {
  for (const s of C.STATIONS) {
    const [tight, standard, generous] = LEVELS.map((l) => boardFor(s.id, GOOD, l))
    for (const id of ["capex", "opex"]) {
      const cap = (b) => b.caps.find((c) => c.id === id).cap
      assert.ok(cap(tight) < cap(standard) && cap(standard) < cap(generous), `${s.id} ${id}`)
      assert.equal(Math.round(cap(tight)), Math.round(s.caps[id] * 0.85))
    }
    const power = (b) => b.caps.find((c) => c.id === "power")?.cap
    assert.equal(power(tight), power(generous))
    const counts = LEVELS.map((l) => allBoards(s.id, l).filter((b) => b.inZone).length)
    assert.ok(counts[0] >= 1, `${s.id}: at least one answer even on a Tight budget`)
    assert.ok(counts[0] <= counts[1] && counts[1] <= counts[2], `${s.id}: ${counts}`)
  }
  assert.equal(boardFor("oem", { vendor: "tier1", payment: "buy", support: "4h" }, "standard").status, "over")
  assert.equal(boardFor("oem", { vendor: "tier1", payment: "buy", support: "4h" }, "generous").status, "zone", "Generous puts buying Dell, HPE or Lenovo within reach")
  assert.equal(C.budgetFor("nonsense").id, C.DEFAULT_BUDGET)
})

test("as-a-service needs a vendor that offers it; DGX falls back to a lease with a note", () => {
  const dgx = boardFor("oem", { vendor: "dgx", payment: "aas", support: "4h" })
  assert.equal(dgx.payment, "lease")
  assert.ok(dgx.notes.some((n) => /as-a-service/.test(n)))
  assert.equal(boardFor("oem", pick("oem")).payment, "aas")
})

test("a table is finished when its three dials hold a choice; only finished tables keep their dials in the race", () => {
  const team = { name: "A", choices: { ...finishedAt(["network", "dc"]), vendor: "tier1", payment: "lease" } }
  assert.deepEqual(lockedDials(team, "oem"), ["vendor", "payment"])
  assert.equal(isFinished(team, "oem"), false)
  assert.equal(isFinished(team, "network"), true)
  assert.equal(isFinished({ choices: { ...pick("network"), link: "bogus" } }, "network"), false, "an invalid setting is not a lock")
  const raced = effectiveTeam(team, IDS)
  assert.deepEqual(raced.finished.sort(), ["dc", "network"])
  assert.deepEqual(raced.notPlayed, ["oem", "compute"])
  assert.equal(raced.choices.vendor, undefined, "a table left part-way races on the standard setup")
  const ev = evaluate(raced, "standard", IDS)
  assert.ok(ev.boards.network.inZone)
  assert.equal(ev.fit.oem, boardFor("oem", C.BASELINE_CHOICES).fit, "a table that is not finished scores the standard setup's FIT")

  const part = tableResult(team, "oem")
  assert.deepEqual([part.finished, part.state, part.locked, part.of, part.seconds, part.points, part.board], [false, "partial", 2, 3, 0, 0, null])
  assert.equal(tableResult(team, "compute").state, "none")
  const done = tableResult(team, "network")
  assert.deepEqual([done.finished, done.state, done.inZone, done.seconds, done.points], [true, "zone", true, boardFor("network", GOOD).seconds, C.tablePoints(done.fit)])
})

test("an upgrade adds 1–2% to an in-zone table, worth 0.02–0.04 s, and counts nowhere else", () => {
  const u = C.UPGRADES.dc[1]
  assert.equal(C.upgradeSeconds(1), 0.02)
  assert.equal(C.upgradeSeconds(1.5), 0.03)
  assert.equal(C.upgradeSeconds(2), 0.04)
  assert.match(C.upgradeLabel(u), /^\+\d\.\d% · \S/)
  const plain = { name: "Plain", choices: finishedAt(["dc"]) }
  const upgraded = { ...plain, name: "Upgraded", upgrades: { dc: { id: u.id } } }
  const base = tableResult(plain, "dc")
  const up = tableResult(upgraded, "dc")
  assert.equal(up.upgrade.id, u.id)
  assert.equal(up.seconds, Math.round((base.seconds + C.upgradeSeconds(u.gain)) * 100) / 100)
  assert.equal(up.fit, base.fit, "FIT and table points are the design's own")
  assert.equal(up.points, base.points)
  assert.equal(tableResult({ choices: { location: "colo", cooling: "air", power: "boost" }, upgrades: { dc: { id: u.id } } }, "dc").upgrade, null, "a table that is not in the zone carries no upgrade")
  assert.equal(tableResult({ choices: finishedAt(["dc"]), upgrades: { dc: { id: "nitro" } } }, "dc").upgrade, null, "nor does an unknown one")
  const rows = standings({ settings: { budget: "standard", stations: IDS }, teams: [plain, upgraded, { name: "Idle", choices: {} }] })
  assert.deepEqual(rows.map((r) => [r.team.name, r.position, r.done]), [["Upgraded", 1, 1], ["Plain", 2, 1], ["Idle", 3, 0]], "the upgrade moves the ladder")
  assert.equal(rows[0].seconds - rows[1].seconds > 0.015, true)
})

test("what would have found more time: the closest better setup, or nothing for a winning one", () => {
  for (const s of C.STATIONS) {
    const best = allBoards(s.id).sort((a, b) => b.seconds - a.seconds || b.fit - a.fit)[0]
    assert.equal(betterSetup(s.id, best.choices), null, `${s.id}: the best setup has nothing better`)
    const fromStandard = betterSetup(s.id, C.BASELINE_CHOICES)
    assert.ok(fromStandard.board.inZone && fromStandard.gain >= 0.25, `${s.id}: the standard setup is shown an in-zone answer`)
    assert.ok(fromStandard.changes.length >= 1 && fromStandard.changes.every((c) => c.from.id !== c.to.id && c.decision.station === s.id))
    for (const b of allBoards(s.id)) {
      const better = betterSetup(s.id, b.choices)
      if (!better) continue
      assert.ok(better.board.seconds > b.seconds, "better means more seconds")
      if (!b.inZone) assert.ok(better.board.inZone, "a setup out of the zone is always shown one that is in it")
    }
  }
  const oneAway = betterSetup("network", { link: "redundant", path: "public", garage: "umbilical" })
  assert.deepEqual(oneAway.changes.map((c) => [c.decision.id, c.from.id, c.to.id]), [["path", "public", "crossconnect"]], "one dial away names one dial")
})

test("no option gives the answer away: neutral names and sentences, no marker of the standard setup, and the best answer is not always in the same place", () => {
  const JUDGEMENT = /\b(banned|illegal|legal|breach|breaks?|well past|sized to|too (slow|late|few|much)|fine for|weak|ageing|only (the|if|when)|best|worst|ideal|right|wrong|recommended|risky|safe|cheap(est)?|tempting|but|today|current|incumbent|after a race|monday|fast(est)?,)\b/i
  for (const d of C.DECISIONS) {
    for (const o of d.options) {
      for (const [where, text] of [["name", o.name], ["text", o.text], ["fact", o.fact]]) {
        if (o.id === "cheap" && where === "name") continue
        assert.ok(!JUDGEMENT.test(text), `${d.id}/${o.id} ${where} judges the setting: "${text}"`)
        assert.ok(!/FIA \d|\bcap\b(?! each)/i.test(text) || /% of the FIA cap/.test(text), `${d.id}/${o.id} ${where} quotes a rule: "${text}"`)
      }
      assert.equal(o.today, undefined)
    }
    assert.ok(!JUDGEMENT.test(d.what.replace(/\bbefore you choose\b/, "")), `${d.id}: "${d.what}"`)
  }
  /* Where the highest-FIT answer sits on each dial: never the same place on all three dials of a table, nor on most dials overall. */
  const places = []
  for (const s of C.STATIONS) {
    const best = allBoards(s.id).filter((b) => b.inZone).sort((a, b) => b.fit - a.fit)[0]
    const at = C.decisionsFor(s.id).map((d) => d.options.findIndex((o) => o.id === best.choices[d.id]))
    assert.ok(new Set(at).size > 1, `${s.id}: the best answer is in the same place on every dial (${at})`)
    places.push(...at)
  }
  for (const i of [0, 1, 2]) assert.ok(places.filter((p) => p === i).length >= 2 && places.filter((p) => p === i).length <= 7, `position ${i + 1} holds the best answer on ${places.filter((p) => p === i).length} of 12 dials`)
  /* The standard setup is not always in the same place either. */
  const standard = C.DECISIONS.map((d) => d.options.findIndex((o) => o.id === d.today))
  assert.ok(new Set(standard).size > 1 && standard.filter((p) => p === 0).length < 10)
})

test("the mission card and the verdict have their words: a card line per target, the rules, a principle and one question per table", () => {
  for (const s of C.STATIONS) {
    for (const t of s.targets) assert.ok(t.card.length > 5 && words(t.card) <= 8, `${s.id}/${t.id} mission-card line: "${t.card}"`)
    assert.ok(s.rules.length > 20 && words(s.rules) <= 22, `${s.id} rules fit one line: "${s.rules}"`)
    assert.ok(/\?$/.test(s.question) && words(s.question) >= 12 && words(s.question) <= 30, `${s.id} question: "${s.question}"`)
    assert.ok(/customer/.test(s.question), `${s.id}: the question is about a customer`)
  }
  assert.equal(new Set(C.STATIONS.map((s) => s.question)).size, 4)
  assert.ok(C.byId(C.STATIONS, "dc").powerLimit && C.byId(C.STATIONS, "compute").powerLimit, "the two tables with a power limit say so")
})

test("the hint keeps the facts and drops the verdicts: no setting is called a breach or banned, and no line states the answer", () => {
  for (const s of C.STATIONS) {
    const b = BRIEFS[s.id]
    assert.deepEqual(b.decisions.map((d) => d.id), C.decisionsFor(s.id).map((d) => d.id))
    for (const d of b.decisions) {
      const dial = C.decision(d.id)
      assert.equal(d.name, dial.name)
      assert.equal(d.what, dial.what)
      assert.equal(d.settings.length, 3)
      d.settings.forEach((line, i) => assert.ok(line.startsWith(`${dial.options[i].name}:`), `${d.id}: the hint lists settings in the dial's order ("${line}")`))
      for (const line of [...d.settings, d.tradeOff]) assert.ok(!/breach|banned|\[FIA|sized to|well past|only the|legal options|Monday|ageing|\d+ nodes of|is \d+ cycles/i.test(line), `${d.id}: "${line}"`)
    }
    assert.ok(/\$/.test(briefText(s.id)) && words(briefText(s.id)) > 350, `${s.id}: the figures are still there`)
  }
})

test("what we learned: the four principles with how the room did on each", () => {
  const state = { settings: { budget: "standard", stations: IDS }, teams: [
    { name: "A", choices: GOOD, upgrades: { dc: { id: C.UPGRADES.dc[0].id } } },
    { name: "B", choices: { ...finishedAt(["network"]), vendor: "dgx", payment: "buy", support: "4h" } },
    { name: "C", choices: { link: "redundant" } },
  ] }
  const learned = learnedFor(state)
  assert.deepEqual(learned.map((l) => l.station), IDS)
  const by = Object.fromEntries(learned.map((l) => [l.station, l]))
  assert.equal(by.network.room, "2 of 2 teams finished in the zone (1 did not finish it).")
  assert.equal(by.oem.room, "1 of 2 teams finished in the zone (1 did not finish it).")
  assert.equal(by.dc.room, "1 of 1 team finished in the zone (2 did not finish it).")
  assert.equal(by.dc.upgrades, 1)
  for (const l of learned) assert.ok(l.why === C.byId(C.STATIONS, l.station).lesson.why && l.provider.length > 10)
  assert.equal(learnedFor({ settings: { stations: IDS }, teams: [] })[0].room, "No teams played.")
  assert.equal(learnedFor({ settings: { stations: IDS }, teams: [{ name: "Z", choices: {} }] })[0].room, "No team finished this table.")
})

test("seconds found per lap: 0.00 on the standard setup, 0.25–0.35 in the zone, breaches not allowed", () => {
  for (const budget of C.BUDGET_LEVELS.map((b) => b.id)) {
    for (const s of C.STATIONS) {
      const today = boardFor(s.id, C.BASELINE_CHOICES, budget)
      assert.equal(today.seconds, 0, `${s.id}/${budget}: the standard setup finds nothing`)
      for (const b of allBoards(s.id, budget)) {
        assert.equal(typeof b.outcome, "string")
        assert.ok(b.outcome.length > 10 && b.outcome.length < 90, `${s.id}: one plain-English outcome line (${b.outcome})`)
        if (b.status === "over" || b.status === "fia") {
          assert.equal(b.allowed, false)
          assert.equal(b.seconds, 0, "a breach finds no time")
          assert.match(b.outcome, /cap|limit|FIA/)
        } else if (b.inZone) {
          assert.ok(b.allowed && b.seconds >= 0.25 && b.seconds <= 0.35, `${s.id}: in-zone ${b.seconds}`)
          assert.match(b.outcome, /^You've found 0\.\d\d s per lap and you're inside (both|every) caps?\.$/)
        } else {
          assert.ok(b.allowed && b.seconds >= 0 && b.seconds < 0.25, `${s.id}: off-zone ${b.seconds}`)
        }
      }
    }
  }
  const ref = Object.fromEntries(IDS.map((id) => [id, boardFor(id, GOOD).seconds]))
  assert.ok(Object.values(ref).every((v) => v >= 0.25), "the reference build finds time at every table")
  assert.match(boardFor("network", { ...GOOD, path: "public" }).outcome, /strategy call arrives too late/)
  assert.match(boardFor("compute", { ...GOOD, size: "large" }).outcome, /FIA 2\.4|cap/)
})

test("the team total adds up the finished tables", () => {
  const ev = evaluate({ choices: GOOD }, "standard", IDS)
  const sum = Math.round(IDS.reduce((a, id) => a + ev.boards[id].seconds, 0) * 100) / 100
  assert.equal(ev.secondsTotal, sum)
  assert.equal(secondsTotal(ev, ["network"]), ev.seconds.network)
  assert.ok(ev.secondsTotal > 1 && ev.secondsTotal <= 4 * SECONDS_MAX)
  assert.equal(teamSeconds({ choices: GOOD }, "standard", IDS), sum, "every table finished: every table counts")
  assert.equal(teamSeconds({ choices: finishedAt(["network", "dc"]) }, "standard", IDS), Math.round((ev.seconds.network + ev.seconds.dc) * 100) / 100, "only finished tables count")
  assert.equal(teamSeconds({ choices: { link: "redundant", path: "crossconnect", vendor: "tier1" } }, "standard", IDS), 0, "a table left part-way finds nothing")
  const score = teamScore({ choices: GOOD }, "standard", IDS)
  assert.deepEqual([score.done, score.seconds, score.points], [4, sum, IDS.reduce((a, id) => a + C.tablePoints(ev.fit[id]), 0)])
  assert.ok(score.points > 95 && score.points <= 4 * C.TABLE_POINTS_MAX, "four in-zone tables give about 100 table points")
})
