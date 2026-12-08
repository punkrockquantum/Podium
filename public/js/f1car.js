/**
 * The car, seen from above: one drawing of a modern Formula 1 car for every place a race car
 * appears (the driver's view, the projector's circuit and ladder, the grid, the hub, the podium
 * and the readouts). Drawn in code: a long narrow nose, a front wing with endplates, four exposed
 * wheels outside the body, sidepods narrowing to the rear, a cockpit with a halo and a helmet, an
 * engine cover and a rear wing. The team's colour is the livery, with its initial (or a computer
 * car's number) in a contrasting colour. No real team's name, logo or livery is used.
 *
 * The shapes are listed once, in the car's own units (metres, nose towards +x, the driver's left
 * towards −y as on the drawing) and painted two ways: on a canvas (the driver's view, every
 * frame, with the front wheels turned and the rear light lit) and as SVG (everywhere else).
 */

/** The car's box: it is 5.7 long and 2.04 wide, centred on its middle. */
export const CAR_LENGTH = 5.7
export const CAR_WIDTH = 2.04
export const CAR_VIEWBOX = "-3.05 -1.2 6.1 2.4"
/** On the driver's screen a car is drawn this much larger than life, so that it reads on a phone. Contact between cars goes by nearly that size (physics.js). */
export const DRIVE_SCALE = 1.35

/** Both sides of a shape given as one side: the points out along the top, then mirrored back. */
const mirrored = (half) => [...half, ...[...half].reverse().map(([x, y]) => [x, -y])]
const box = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

const FRONT_WHEEL = { x: 1.52, y: 0.8, length: 0.7, width: 0.36 }
const REAR_WHEEL = { x: -1.78, y: 0.8, length: 0.8, width: 0.44 }

/**
 * The car in layers. Each shape is [role, points, part?]: the role names the paint (livery, shade,
 * carbon, mark and so on), so one list serves every colour of car. Under the wheels: the floor,
 * wider than the body but clear of the tyres, and the suspension arms out to them.
 */
const UNDER = [
  ["carbon", mirrored([[0.7, 0.3], [0.35, 0.9], [-0.95, 0.93], [-1.3, 0.56], [-2.3, 0.5]])],
  ["carbon", [[1.78, 0.14], [1.6, 0.66], [1.5, 0.66], [1.66, 0.14]]],
  ["carbon", [[1.78, -0.14], [1.6, -0.66], [1.5, -0.66], [1.66, -0.14]]],
  ["carbon", [[1.3, 0.2], [1.52, 0.66], [1.42, 0.66], [1.18, 0.22]]],
  ["carbon", [[1.3, -0.2], [1.52, -0.66], [1.42, -0.66], [1.18, -0.22]]],
  ["carbon", [[-1.5, 0.4], [-1.72, 0.62], [-1.84, 0.62], [-1.66, 0.36]]],
  ["carbon", [[-1.5, -0.4], [-1.72, -0.62], [-1.84, -0.62], [-1.66, -0.36]]],
  ["carbon", [[-2.05, 0.3], [-1.82, 0.62], [-1.92, 0.62], [-2.17, 0.3]]],
  ["carbon", [[-2.05, -0.3], [-1.82, -0.62], [-1.92, -0.62], [-2.17, -0.3]]],
]
/** Over the wheels: the wings and the body. */
const OVER = [
  /* The rear wing: a wide dark plane with a flap in the livery, between two endplates. */
  ["carbon", box(-2.82, -0.84, -2.36, 0.84)],
  ["livery", box(-2.68, -0.78, -2.5, 0.78)],
  ["livery", box(-2.88, 0.8, -2.28, 0.9)],
  ["livery", box(-2.88, -0.9, -2.28, -0.8)],
  /* The front wing: a swept plane in two halves, its endplates in the contrasting colour. A damaged wing has lost the half on the driver's right. */
  ["livery", [[2.8, 0], [2.8, -0.1], [2.68, -0.94], [2.38, -0.94], [2.44, -0.12], [2.44, 0]]],
  ["mark", box(2.26, -1.02, 2.8, -0.9)],
  ["livery", [[2.8, 0], [2.8, 0.1], [2.68, 0.94], [2.38, 0.94], [2.44, 0.12], [2.44, 0]], "wing"],
  ["mark", box(2.26, 0.9, 2.8, 1.02), "wing"],
  /* The body: a long narrow nose, the sidepods at their widest by the cockpit, narrowing to the gearbox. */
  ["livery", mirrored([[2.7, 0.09], [2.3, 0.13], [1.2, 0.22], [0.78, 0.3], [0.6, 0.4], [0.48, 0.8], [-0.35, 0.86], [-1.05, 0.72], [-1.7, 0.42], [-2.36, 0.26]]), "body"],
  /* The sidepod inlets, the engine cover's spine and the mirrors. */
  ["carbon", [[0.6, 0.42], [0.5, 0.78], [0.38, 0.78], [0.46, 0.44]]],
  ["carbon", [[0.6, -0.42], [0.5, -0.78], [0.38, -0.78], [0.46, -0.44]]],
  ["shade", mirrored([[-0.02, 0.24], [-0.5, 0.3], [-1.5, 0.17], [-2.36, 0.09]])],
  ["livery", box(0.62, 0.42, 0.8, 0.54)],
  ["livery", box(0.62, -0.54, 0.8, -0.42)],
  /* The cockpit opening. */
  ["cockpit", mirrored([[0.88, 0.1], [0.7, 0.23], [0.08, 0.26], [-0.06, 0.14]])],
]
/** The halo: a hoop round the front of the cockpit and its strut down the nose, as a line. */
const HALO = [[0.02, 0.25], [0.6, 0.24], [0.86, 0.12], [0.94, 0], [0.86, -0.12], [0.6, -0.24], [0.02, -0.25]]
const HALO_STRUT = [[0.94, 0], [1.16, 0]]
const HELMET = { x: 0.3, y: 0, r: 0.17 }
const LIGHT = box(-2.96, -0.12, -2.86, 0.12)
/** Where the car's initial or number sits: on the nose, between the front wheels. */
const MARK_AT = { x: 1.62, y: 0, size: 0.36 }

const hex = (value) => {
  const text = String(value || "").trim()
  const full = /^#[0-9a-f]{3}$/i.test(text) ? `#${[...text.slice(1)].map((c) => c + c).join("")}` : /^#[0-9a-f]{6}/i.test(text) ? text.slice(0, 7) : "#e10600"
  return [1, 3, 5].map((i) => parseInt(full.slice(i, i + 2), 16))
}
const rgb = (parts) => `rgb(${parts.map((p) => Math.round(p)).join(",")})`

/**
 * The paints for a car in `color` (any #rgb or #rrggbb): the livery, a darker shade of it for the
 * engine cover, and the contrasting colour of the mark, the endplates and the helmet (white on a
 * dark car, near-black on a light one).
 */
export function carPaints(color) {
  const [r, g, b] = hex(color)
  const light = 0.299 * r + 0.587 * g + 0.114 * b > 150
  return {
    livery: rgb([r, g, b]),
    shade: rgb([r * 0.62, g * 0.62, b * 0.62]),
    mark: light ? "#101216" : "#ffffff",
    carbon: "#15181e",
    cockpit: "#0a0b0e",
    tyre: "#0c0d10",
    rim: "#4b5261",
    halo: "#9aa3b5",
    /* A yellow helmet shows in every cockpit; on a yellow car it is white. */
    helmet: r > 200 && g > 170 && b < 120 ? "#ffffff" : "#ffd83a",
    light: "#ff2b2b",
  }
}

/** The one letter or the few digits a car carries: a team's initial, or a computer car's number. */
export const carMark = (entry) => (entry?.number !== undefined && entry?.number !== null ? String(entry.number).slice(0, 2) : String(entry?.name || "").trim().charAt(0).toUpperCase())

const PAINTS = new Map()
const paintsFor = (color) => {
  let paints = PAINTS.get(color)
  if (!paints) {
    paints = carPaints(color)
    if (PAINTS.size < 64) PAINTS.set(color, paints)
  }
  return paints
}

/** Paint a layer of shapes. A damaged car has no right half to its front wing; the driver's own car has a white edge to its body. */
function fill(ctx, paints, shapes, damaged, outline) {
  for (let s = 0; s < shapes.length; s++) {
    const points = shapes[s][1]
    const part = shapes[s][2]
    if (damaged && part === "wing") continue
    ctx.fillStyle = paints[shapes[s][0]]
    ctx.beginPath()
    ctx.moveTo(points[0][0], points[0][1])
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1])
    ctx.closePath()
    ctx.fill()
    if (outline && part === "body") {
      ctx.strokeStyle = "#ffffff"
      ctx.lineWidth = 0.09
      ctx.stroke()
    }
  }
}

function wheel(ctx, paints, w, side, turn) {
  ctx.save()
  ctx.translate(w.x, w.y * side)
  if (turn) ctx.rotate(turn)
  ctx.fillStyle = paints.tyre
  ctx.beginPath()
  ctx.roundRect(-w.length / 2, -w.width / 2, w.length, w.width, 0.1)
  ctx.fill()
  ctx.fillStyle = paints.rim
  ctx.fillRect(-w.length * 0.22, -w.width * 0.5, w.length * 0.44, w.width * 0.16)
  ctx.fillRect(-w.length * 0.22, w.width * 0.34, w.length * 0.44, w.width * 0.16)
  ctx.restore()
}

/**
 * Paint the car on a canvas, at the origin, nose towards +x, one unit to the metre: the caller
 * moves, turns and scales the canvas first. `steer` turns the front wheels (−1 full right to 1
 * full left, as the physics has it), `braking` lights the rear light, `damaged` shows a front
 * wing with one side gone, `mark` is the initial or number. Makes no garbage: it is called for
 * every car on every frame.
 */
export function drawCar(ctx, { color, mark = "", steer = 0, braking = false, damaged = false, outline = false } = {}) {
  const paints = paintsFor(color)
  /* A soft shadow lifts the car off the road. */
  ctx.fillStyle = "rgba(0,0,0,0.28)"
  ctx.beginPath()
  ctx.ellipse(-0.1, 0.12, 2.9, 0.95, 0, 0, Math.PI * 2)
  ctx.fill()
  fill(ctx, paints, UNDER, false, false)
  /* On the drawing y points down, so the driver's left is −y: steering left turns the wheels towards it. */
  const turn = -steer * 0.38
  wheel(ctx, paints, REAR_WHEEL, 1, 0)
  wheel(ctx, paints, REAR_WHEEL, -1, 0)
  wheel(ctx, paints, FRONT_WHEEL, 1, turn)
  wheel(ctx, paints, FRONT_WHEEL, -1, turn)
  fill(ctx, paints, OVER, damaged, outline)
  ctx.fillStyle = paints.helmet
  ctx.beginPath()
  ctx.arc(HELMET.x, HELMET.y, HELMET.r, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = "#0a0b0e"
  ctx.lineWidth = 0.04
  ctx.stroke()
  ctx.strokeStyle = paints.halo
  ctx.lineWidth = 0.075
  ctx.lineJoin = "round"
  ctx.beginPath()
  ctx.moveTo(HALO[0][0], HALO[0][1])
  for (let i = 1; i < HALO.length; i++) ctx.lineTo(HALO[i][0], HALO[i][1])
  ctx.moveTo(HALO_STRUT[0][0], HALO_STRUT[0][1])
  ctx.lineTo(HALO_STRUT[1][0], HALO_STRUT[1][1])
  ctx.stroke()
  if (mark) {
    ctx.save()
    ctx.translate(MARK_AT.x, MARK_AT.y)
    /* Upright when the nose points up the screen, which is how the driver sees every car. */
    ctx.rotate(Math.PI / 2)
    ctx.fillStyle = paints.mark
    ctx.font = `800 ${MARK_AT.size}px system-ui, sans-serif`
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillText(mark, 0, 0.02)
    ctx.restore()
  }
  ctx.fillStyle = braking ? paints.light : "#5a1010"
  ctx.fillRect(LIGHT[0][0], LIGHT[0][1], 0.1, 0.24)
  if (braking) {
    ctx.fillStyle = "rgba(255,43,43,0.35)"
    ctx.beginPath()
    ctx.arc(-2.95, 0, 0.36, 0, Math.PI * 2)
    ctx.fill()
  }
}

const pointsOf = (points) => points.map(([x, y]) => `${x},${y}`).join(" ")
const wheelSvg = (paints, w, side) => `<rect x="${w.x - w.length / 2}" y="${w.y * side - w.width / 2}" width="${w.length}" height="${w.width}" rx="0.1" fill="${paints.tyre}"/>`
  + `<rect x="${w.x - w.length * 0.22}" y="${w.y * side - w.width / 2}" width="${w.length * 0.44}" height="${w.width * 0.16}" fill="${paints.rim}"/>`
  + `<rect x="${w.x - w.length * 0.22}" y="${w.y * side + w.width * 0.34}" width="${w.length * 0.44}" height="${w.width * 0.16}" fill="${paints.rim}"/>`

/**
 * The same car as SVG markup, nose towards +x, one unit to the metre, to go inside a <g> or an
 * <svg viewBox={CAR_VIEWBOX}>. `up` writes the mark upright for a car drawn nose-up.
 */
export function carMarkup({ color, mark = "", up = false } = {}) {
  const paints = carPaints(color)
  const layer = (shapes) => shapes.map(([role, points]) => `<polygon points="${pointsOf(points)}" fill="${paints[role]}"/>`).join("")
  const label = mark ? `<text x="${MARK_AT.x}" y="${MARK_AT.y}" transform="rotate(${up ? 90 : 0} ${MARK_AT.x} ${MARK_AT.y})" fill="${paints.mark}" font-size="${MARK_AT.size}" font-weight="800" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central">${String(mark).replace(/[<>&"']/g, "")}</text>` : ""
  return `${layer(UNDER)}${wheelSvg(paints, REAR_WHEEL, 1)}${wheelSvg(paints, REAR_WHEEL, -1)}${wheelSvg(paints, FRONT_WHEEL, 1)}${wheelSvg(paints, FRONT_WHEEL, -1)}${layer(OVER)}`
    + `<circle cx="${HELMET.x}" cy="${HELMET.y}" r="${HELMET.r}" fill="${paints.helmet}" stroke="#0a0b0e" stroke-width="0.04"/>`
    + `<polyline points="${pointsOf(HALO)}" fill="none" stroke="${paints.halo}" stroke-width="0.075" stroke-linejoin="round"/>`
    + `<polyline points="${pointsOf(HALO_STRUT)}" fill="none" stroke="${paints.halo}" stroke-width="0.075"/>${label}`
    + `<polygon points="${pointsOf(LIGHT)}" fill="${paints.light}"/>`
}

const SVG_NS = "http://www.w3.org/2000/svg"

/**
 * A car as an SVG element for a page: an icon `width` pixels long, nose to the right, or nose up
 * with `up`. Sharp at any size and any screen density.
 */
export function carIcon({ color, mark = "", width = 64, up = false, label = "" } = {}) {
  const svg = document.createElementNS(SVG_NS, "svg")
  const height = (width * 2.4) / 6.1
  svg.setAttribute("viewBox", up ? "-1.2 -3.05 2.4 6.1" : CAR_VIEWBOX)
  svg.setAttribute("width", String(up ? height : width))
  svg.setAttribute("height", String(up ? width : height))
  svg.setAttribute("class", "f1-car")
  if (label) {
    svg.setAttribute("role", "img")
    svg.setAttribute("aria-label", label)
  } else svg.setAttribute("aria-hidden", "true")
  svg.innerHTML = up ? `<g transform="rotate(-90)">${carMarkup({ color, mark, up: true })}</g>` : carMarkup({ color, mark })
  return svg
}

/** A car as a <g> for a larger SVG drawing (the projector's circuit): place it with a transform on the group. */
export function carGroup({ color, mark = "" } = {}) {
  const g = document.createElementNS(SVG_NS, "g")
  g.setAttribute("class", "f1-car")
  g.innerHTML = carMarkup({ color, mark, up: true })
  return g
}
