/**
 * The race circuit: the Circuit of the Americas centreline from cota.js, as a road with a width.
 * Pure geometry, no DOM: the driver page, the projector, the server and the tests share it.
 *
 * The analytic COTA path (one closed cubic Bézier) is sampled into a closed line of equally spaced
 * points in game metres, with the bend at each point. A car is placed in track coordinates: its
 * distance along the centreline and its lateral position across the road (metres, positive to the
 * driver's left). Either side of the road is a kerb, then a run-off strip, then the barrier. The
 * game lap is much shorter than the real 5,513 m, so three laps make a race of about a minute and
 * three quarters.
 */
import { COTA_PATH_D, COTA_TURNS } from "./cota.js"
import { RACING_LINE } from "./line.js"

/** The lap in game metres, and the spacing of the points along it. */
export const LAP_M = 1600
export const SPACING_M = 4
/** Across the road, from the centreline (metres): the edge of the tarmac, the outside of the kerb, and the barrier beyond the run-off strip. */
export const ROAD_HALF_M = 5.5
export const KERB_M = 6.6
export const WALL_M = 9
/** The racing line stays this far inside the edge of the tarmac. */
const LINE_MARGIN_M = 1.4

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
  /* Heading change per game metre at each point: the bend the car has to follow there. On the drawing y points down, so a left-hander (the driver's left) turns the heading towards smaller angles. */
  const bend = new Float64Array(n)
  const left = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const p = (i - 1 + n) % n
    const q = (i + 1) % n
    let turn = Math.atan2(ys[q] - ys[i], xs[q] - xs[i]) - Math.atan2(ys[i] - ys[p], xs[i] - xs[p])
    while (turn > Math.PI) turn -= TAU
    while (turn < -Math.PI) turn += TAU
    bend[i] = Math.abs(turn) / ds
    left[i] = -turn / ds
  }
  const curv = smoothCyclic(bend, 2)
  const kappa = smoothCyclic(left, 2)
  /* The unit vector to the driver's left at each point, on the drawing. */
  const nx = new Float64Array(n)
  const ny = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const p = (i - 1 + n) % n
    const q = (i + 1) % n
    const dx = xs[q] - xs[p]
    const dy = ys[q] - ys[p]
    const len = Math.hypot(dx, dy) || 1
    nx[i] = dy / len
    ny[i] = -dx / len
  }
  const turns = COTA_TURNS.map((t) => ({ n: t.n, label: t.label, hand: t.hand, i: Math.round(t.s * n) % n, at: t.s * LAP_M }))
  return { n, ds, scale, xs, ys, curv, kappa, nx, ny, turns }
}

/**
 * The one circuit: `xs`/`ys` are in the drawing's units (cota.js); `curv` is the bend in 1/game
 * metre and `kappa` the same with its direction (positive for a left-hander); `nx`/`ny` point to
 * the driver's left; `ds` is game metres between points.
 */
export const TRACK = buildTrack()

/**
 * Work out the racing line: the lateral position at every point of the lap of the line that
 * bends least while staying on the tarmac (out wide before a corner, in to the apex, out wide
 * again). The line is relaxed towards less bending point by point, coarsely first and then finely.
 * It takes a few milliseconds, so the result is kept as data in line.js; a test checks that the two
 * agree. Returns the lateral positions rounded to centimetres.
 */
export function computeRacingLine() {
  const { n, xs, ys, nx, ny, scale } = TRACK
  const max = ROAD_HALF_M - LINE_MARGIN_M
  const lat = new Float64Array(n)
  /* Positions in game metres: the centreline plus the lateral position along the left-pointing normal. */
  const cx = Float64Array.from(xs, (x) => x * scale)
  const cy = Float64Array.from(ys, (y) => y * scale)
  const px = Float64Array.from(cx)
  const py = Float64Array.from(cy)
  const place = (i) => {
    px[i] = cx[i] + nx[i] * lat[i]
    py[i] = cy[i] + ny[i] * lat[i]
  }
  let coarse = 0
  for (const [stride, passes] of [[4, 3000], [2, 1500], [1, 600]]) {
    /* Fill in the points between those the coarser pass settled. */
    if (coarse) {
      for (let i = 0; i < n; i++) {
        if (i % coarse === 0) continue
        const a = i - (i % coarse)
        lat[i] = lat[a] + (lat[(a + coarse) % n] - lat[a]) * ((i % coarse) / coarse)
        place(i)
      }
    }
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 0; i < n; i += stride) {
        const a = (i - 2 * stride + n) % n
        const b = (i - stride + n) % n
        const c = (i + stride) % n
        const d = (i + 2 * stride) % n
        /* Where this point would sit for the least bending given its neighbours, measured along its normal. */
        const tx = (4 * (px[b] + px[c]) - (px[a] + px[d])) / 6
        const ty = (4 * (py[b] + py[c]) - (py[a] + py[d])) / 6
        const want = (tx - cx[i]) * nx[i] + (ty - cy[i]) * ny[i]
        lat[i] = Math.max(-max, Math.min(max, lat[i] + 0.6 * (want - lat[i])))
        place(i)
      }
    }
    coarse = stride
  }
  return Array.from(lat, (x) => Math.round(x * 100) / 100 + 0)
}

/** The racing line: lateral position (metres, positive to the left) at every point of the lap. */
export const RACING = Float32Array.from(RACING_LINE)

/**
 * The bend of a line across the road, at every point of the lap, with its direction (positive
 * for a left-hander): `lat` is the line's lateral position at each point. This is the bend a car
 * following that line really has to make, which on a good line is less than the road's own.
 */
export function bendOf(lat) {
  const { n, xs, ys, nx, ny, scale } = TRACK
  const px = new Float64Array(n)
  const py = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    px[i] = xs[i] * scale + nx[i] * lat[i]
    py[i] = ys[i] * scale + ny[i] * lat[i]
  }
  const raw = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const p = (i - 1 + n) % n
    const q = (i + 1) % n
    /* The turn between the steps either side of the point, over their mean length: cross and dot products, no angles. */
    const ax = px[i] - px[p]
    const ay = py[i] - py[p]
    const bx = px[q] - px[i]
    const by = py[q] - py[i]
    const la = Math.sqrt(ax * ax + ay * ay) || 1
    const lb = Math.sqrt(bx * bx + by * by) || 1
    const sin = (ax * by - ay * bx) / (la * lb)
    raw[i] = -sin / ((la + lb) / 2)
  }
  return smoothCyclic(raw, 1)
}

/** The point index at a distance along the lap (any distance: laps wrap, and a grid slot behind the line is negative). */
export function indexAt(dist) {
  const i = Math.floor(dist / TRACK.ds) % TRACK.n
  return i < 0 ? i + TRACK.n : i
}

/** A per-point series of the lap at any distance along it, between the two points either side. */
export function along(series, dist) {
  const { n, ds } = TRACK
  const f = (((dist / ds) % n) + n) % n
  const i = Math.floor(f) % n
  return series[i] + (series[(i + 1) % n] - series[i]) * (f - Math.floor(f))
}

/**
 * Where a car at `dist` game metres along the lap and `lat` metres across the road (positive to the
 * driver's left) is on the drawing, and which way the road points there (radians, x right, y down).
 * `into` is filled and returned when given, so a caller that asks every frame makes no garbage.
 */
export function pointAt(dist, lat = 0, into = {}) {
  const { n, ds, xs, ys, nx, ny, scale } = TRACK
  const f = (((dist / ds) % n) + n) % n
  const i = Math.floor(f) % n
  const j = (i + 1) % n
  const t = f - Math.floor(f)
  const side = lat / scale
  const lx = nx[i] + (nx[j] - nx[i]) * t
  const ly = ny[i] + (ny[j] - ny[i]) * t
  into.x = xs[i] + (xs[j] - xs[i]) * t + lx * side
  into.y = ys[i] + (ys[j] - ys[i]) * t + ly * side
  /* The road's direction turns smoothly between points: it is a quarter turn from the left-pointing normal. */
  into.heading = Math.atan2(lx, -ly)
  return into
}
