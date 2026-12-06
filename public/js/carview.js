/**
 * The car's four attributes as simple bars, the same on the hub, the driver page and the projector:
 * each bar starts at the standard car and grows right for an advantage, left for a disadvantage,
 * with the one-line reason beside it ("Aero grip +4.1%: CFD Supercomputer in the zone").
 */
import { el } from "./ui.js"
import { ATTRIBUTES } from "./car.js"

/** The bar spans −4% to +8%: the standard car sits a third of the way along. */
const LO = -4
const HI = 8
const share = (pct) => ((Math.max(LO, Math.min(HI, pct)) - LO) / (HI - LO)) * 100
const signed = (pct) => `${pct > 0 ? "+" : pct < 0 ? "−" : "±"}${Math.abs(pct).toFixed(1)}%`

function bar(pct) {
  const zero = share(0)
  const at = share(pct)
  return el("div", { class: "attr-track" },
    el("i", { class: `attr-fill${pct < 0 ? " down" : ""}`, style: `left:${Math.min(zero, at).toFixed(1)}%;width:${Math.abs(at - zero).toFixed(1)}%` }),
    el("s", { class: "attr-zero", style: `left:${zero.toFixed(1)}%` }))
}

/** The full bars with reasons: `car` is carFor()'s result. */
export function carBars(car, { id = "carBars" } = {}) {
  return el("div", { class: "car-bars", id },
    car.attributes.map((a) => el("div", { class: `attr${a.pct > 0 ? " up" : a.pct < 0 ? " down" : ""}`, "data-attribute": a.id, title: a.what },
      el("div", { class: "attr-head" }, el("b", {}, a.name), el("span", { class: "attr-pct" }, signed(a.pct))),
      bar(a.pct),
      el("span", { class: "attr-why" }, a.reason))),
    car.hold ? el("p", { class: "attr-hold", id: "carHold" }, `FIA start penalty: held on the grid for ${car.hold.toFixed(1)} s after lights out.`) : null)
}

/** Four thin bars for a row of a table (the grid, the timing tower): `values` are the multipliers a grid entry carries. */
export function miniBars(values) {
  return el("span", { class: "attr-mini", title: ATTRIBUTES.map((a) => `${a.name} ${signed(Math.round((values[a.id] - 1) * 1000) / 10)}`).join(" · ") },
    ATTRIBUTES.map((a) => {
      const pct = (values[a.id] - 1) * 100
      return el("i", { class: pct < 0 ? "down" : pct > 0 ? "up" : "", style: `height:${(4 + (Math.abs(pct) / HI) * 16).toFixed(0)}px` })
    }))
}
