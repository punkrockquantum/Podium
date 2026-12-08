/** The podium graphic: 2nd left, 1st centre and highest, 3rd right, in team colours with the race time. */
import { el } from "./ui.js"
import { podium, raceTime } from "./report.js"
import { carIcon, carMark } from "./f1car.js"

const ORDINAL = { 1: "1st", 2: "2nd", 3: "3rd" }

export function podiumGraphic(race) {
  const steps = podium(race).map((s) => el("div", { class: `podium-step p${s.place}`, "data-team": s.id },
    el("div", { class: "podium-car" }, carIcon({ color: s.color, mark: carMark(s), width: 96, up: true, label: `${s.name}'s car` })),
    el("div", { class: "podium-name" }, el("i", { style: `background:${s.color}` }), s.name),
    el("div", { class: "podium-points" }, raceTime(s.time)),
    el("div", { class: "podium-block", style: `background:${s.color}` },
      el("b", {}, ORDINAL[s.place]),
      el("span", {}, `Started P${s.grid} · ${s.driver ? "driven" : "autopilot"}`),
      s.beat ? el("span", { class: "podium-beat" }, s.beat) : null)))
  return el("div", { class: "panel wide podium-panel", id: "podium" }, el("h2", {}, "Austin 2027: the podium"), el("div", { class: "podium" }, steps),
    el("p", { class: "small muted", style: "text-align:center" }, "Three laps of the Circuit of the Americas, in the cars the teams built. The podium is the teams': the first three of them home."))
}
