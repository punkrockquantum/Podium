/**
 * The race circuit: the Circuit of the Americas centreline from cota.js, simplified to what a
 * one-control driving game needs. Pure geometry, no DOM: the driver page, the projector, the server
 * and the tests share it.
 *
 * The analytic COTA path (one closed cubic Bézier) is sampled into a closed line of equally spaced
 * points in game metres, with the curvature at each point. A car never leaves the centreline: it has
 * a distance along it, and each point has a speed it can be taken at (physics.js). The game lap is
 * much shorter than the real 5,513 m, so three laps make a race of about a minute and a half.
 */
import { COTA_PATH_D, COTA_TURNS } from "./cota.js"

/** The lap in game metres, and the spacing of the points along it. */
export const LAP_M = 1600
export const SPACING_M = 4

const TAU = Math.PI * 2

/** The cubic segments of an SVG path made of one M, C commands and Z (the only grammar cota.js uses). */
function parseCubicPath(d) {
  const nums = d.replace(/[MCZ]/g, " ").trim().split(/[\s,]+/).map(Number)
  const segments = []
  let cur = { x: nums[0], y: nums[1] }
  for (let i = 2; i + 5 < nums.length; i += 6) {
    const seg = { a: cur, b: { x: nums[i], y: nums[i + 1] }, c: { x: nums[i + 2], y: nums[i + 3] }, d: { x: nums[i + 4], y: nums[i + 5] } }
    segments.push(seg)
    cur = seg.d
  }
  return segments
}

/** Points along the segments (`perSegment` per cubic, the last point of the loop dropped). */
function flattenPath(segments, perSegment = 48) {
  const out = []
  for (const s of segments) {
    for (let k = 0; k < perSegment; k++) {
      const t = k / perSegment
      const u = 1 - t
      out.push({
        x: u * u * u * s.a.x + 3 * u * u * t * s.b.x + 3 * u * t * t * s.c.x + t * t * t * s.d.x,
        y: u * u * u * s.a.y + 3 * u * u * t * s.b.y + 3 * u * t * t * s.c.y + t * t * t * s.d.y,
      })
    }
  }
  return out
}

function polylineLength(points) {
  let total = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    total += Math.hypot(b.x - a.x, b.y - a.y)
  }
  return total
}

/** The same closed loop as `count` points equally spaced along it (the first point is kept). */
function resampleClosed(points, count) {
  const step = polylineLength(points) / count
  const out = [{ x: points[0].x, y: points[0].y }]
  let i = 0
  let carried = 0
  let a = points[0]
  let b = points[1 % points.length]
  let segLen = Math.hypot(b.x - a.x, b.y - a.y)
  let need = step
  while (out.length < count) {
    if (carried + need <= segLen) {
      carried += need
      const t = segLen > 0 ? carried / segLen : 0
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
      need = step
    } else {
      need -= segLen - carried
      carried = 0
      i += 1
      a = points[i % points.length]
      b = points[(i + 1) % points.length]
      segLen = Math.hypot(b.x - a.x, b.y - a.y)
    }
  }
  return out
}

/** Box blur of a cyclic series over ±half samples. */
function smoothCyclic(values, half) {
  const n = values.length
  const out = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let sum = 0
    for (let k = -half; k <= half; k++) sum += values[(((i + k) % n) + n) % n]
    out[i] = sum / (2 * half + 1)
  }
  return out
}

function buildTrack() {
  const raw = flattenPath(parseCubicPath(COTA_PATH_D))
  /* One unit of the drawing (cota.js, a 1000 × 600 box) is `scale` game metres. */
  const scale = LAP_M / polylineLength(raw)
  const n = Math.round(LAP_M / SPACING_M)
  const pts = resampleClosed(raw, n)
  const ds = LAP_M / n
  const xs = Float64Array.from(pts, (p) => p.x)
  const ys = Float64Array.from(pts, (p) => p.y)
  /* Heading change per game metre at each point: the bend the car has to follow there. */
  const bend = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const p = (i - 1 + n) % n
    const q = (i + 1) % n
    let turn = Math.atan2(ys[q] - ys[i], xs[q] - xs[i]) - Math.atan2(ys[i] - ys[p], xs[i] - xs[p])
    while (turn > Math.PI) turn -= TAU
    while (turn < -Math.PI) turn += TAU
    bend[i] = Math.abs(turn) / ds
  }
  const curv = smoothCyclic(bend, 2)
  const turns = COTA_TURNS.map((t) => ({ n: t.n, label: t.label, i: Math.round(t.s * n) % n, at: t.s * LAP_M }))
  return { n, ds, scale, xs, ys, curv, turns }
}

/** The one circuit: `xs`/`ys` are in the drawing's units (cota.js), `curv` in 1/game metre, `ds` game metres between points. */
export const TRACK = buildTrack()

/** The point index at a distance along the lap (any distance: laps wrap, and a grid slot behind the line is negative). */
export function indexAt(dist) {
  const i = Math.floor(dist / TRACK.ds) % TRACK.n
  return i < 0 ? i + TRACK.n : i
}

/** Where a car at `dist` game metres is on the drawing, and which way it points (radians, x right, y down). */
export function pointAt(dist) {
  const { n, ds, xs, ys } = TRACK
  const f = (((dist / ds) % n) + n) % n
  const i = Math.floor(f) % n
  const j = (i + 1) % n
  const t = f - Math.floor(f)
  return { x: xs[i] + (xs[j] - xs[i]) * t, y: ys[i] + (ys[j] - ys[i]) * t, heading: Math.atan2(ys[j] - ys[i], xs[j] - xs[i]) }
}
