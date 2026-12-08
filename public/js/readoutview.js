/** One team's readout as a single, screenshot-friendly card (race page, projector). */
import { el, WORDS } from "./ui.js"
import { boardThumb } from "./board.js"
import { carBars } from "./carview.js"
import { raceTime } from "./report.js"
import { RACE_POINT_MULT } from "./raceday.js"
import { carIcon, carMark } from "./f1car.js"

const ordinal = (n) => (n ? `P${n}` : "—")

export function readoutCard(readout) {
  const { team, result } = readout
  return el("div", { class: "readout", id: `readout-${team.id}`, "data-team": team.id, style: `--team:${team.color}` },
    el("header", { class: "readout-head" },
      el("i", { style: `background:${team.color}` }),
      el("div", {}, el("h2", {}, team.name), el("span", { class: "muted small" }, `${result.finished} of ${readout.boards.length} tables finished`)),
      el("div", { class: "readout-result" },
        el("div", { class: "readout-seconds" }, el("b", {}, `${result.seconds.toFixed(2)} s`), el("span", {}, "found per lap")),
        el("div", {}, el("b", {}, ordinal(result.position)), el("span", {}, `of ${result.of} team${result.of === 1 ? "" : "s"}`)),
        result.npcs ? el("div", { class: "readout-beat" }, el("b", {}, `${result.beat}/${result.npcs}`), el("span", {}, "computer cars beaten")) : null,
        el("div", {}, el("b", {}, ordinal(result.grid)), el("span", {}, "on the grid")),
        el("div", {}, el("b", {}, raceTime(result.time)), el("span", {}, result.driver ? "driven" : "on autopilot")))),
    el("p", { class: "readout-summary", id: `summary-${team.id}` }, readout.summary),
    el("p", { class: "small muted readout-points" }, `${result.tablePoints} table points + ${result.racePoints} race points × ${RACE_POINT_MULT} = ${result.points} points.`),
    el("div", { class: "readout-car" },
      el("div", {}, el("h3", {}, "The car you built"), carIcon({ color: team.color, mark: carMark(team), width: 170, label: `${team.name}'s car` }), el("p", { class: "readout-carline", id: `carline-${team.id}` }, readout.carLine)),
      carBars(readout.car, { id: `car-${team.id}` })),
    el("div", { class: "thumbs", id: `thumbs-${team.id}` }, readout.boards.map(boardThumb)),
    readout.boards.some((b) => !b.finished) ? el("p", { class: "small muted" }, `Grey tables were not played, so they raced on ${WORDS.standardSetup.toLowerCase()}.`) : null,
    el("div", { class: "readout-cols" },
      el("section", { class: "went-well" }, el("h3", {}, "What went well"), el("ul", {}, readout.wentWell.map((line) => el("li", {}, line)))),
      el("section", { class: "could-do" }, el("h3", {}, "What you could have done differently"), el("ul", {}, readout.couldDo.map((tip) => el("li", {}, tip.text))))))
}
