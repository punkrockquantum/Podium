/**
 * A small QR code encoder, for the one thing Podium needs it for: getting a driver's phone to the
 * driver's page without typing an address. Pure, no dependencies: bytes in, a square of dark and
 * light modules out. It covers what a short address needs and nothing more: byte mode, error
 * correction level L, versions 1 to 5 (up to 106 bytes, one block of codewords).
 */

/** Per version 1–5 at level L: data codewords and error-correction codewords. */
const VERSIONS = [null, [19, 7], [34, 10], [55, 15], [80, 20], [108, 26]]
export const QR_MAX_BYTES = VERSIONS[5][0] - 2

/* GF(256) with the QR polynomial x⁸ + x⁴ + x³ + x² + 1. */
const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x
  LOG[x] = i
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0)
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0)

/** The Reed–Solomon error-correction codewords for `data`: the remainder of data · xⁿ divided by the generator of degree n. */
export function errorCorrection(data, n) {
  let gen = [1]
  for (let i = 0; i < n; i++) {
    const next = new Array(gen.length + 1).fill(0)
    gen.forEach((g, j) => {
      next[j] ^= g
      next[j + 1] ^= mul(g, EXP[i])
    })
    gen = next
  }
  const rem = new Array(n).fill(0)
  for (const byte of data) {
    const factor = byte ^ rem.shift()
    rem.push(0)
    for (let j = 0; j < n; j++) rem[j] ^= mul(gen[j + 1], factor)
  }
  return rem
}

/** The data codewords for `bytes` in byte mode, padded to the version's capacity. */
function dataCodewords(bytes, capacity) {
  const bits = []
  const push = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1) }
  push(0b0100, 4)
  push(bytes.length, 8)
  for (const b of bytes) push(b, 8)
  push(0, Math.min(4, capacity * 8 - bits.length))
  while (bits.length % 8) bits.push(0)
  const out = []
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((byte, bit) => (byte << 1) | bit, 0))
  for (let pad = 0xec; out.length < capacity; pad ^= 0xec ^ 0x11) out.push(pad)
  return out
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
]

/** How hard a finished symbol is to read: long runs of one colour, 2 × 2 blocks, and an uneven share of dark modules. Lower is better. */
function penalty(m) {
  const size = m.length
  let score = 0
  let dark = 0
  for (let a = 0; a < size; a++) {
    for (const line of [m[a], m.map((row) => row[a])]) {
      let run = 1
      for (let b = 1; b <= size; b++) {
        if (b < size && line[b] === line[b - 1]) run += 1
        else {
          if (run >= 5) score += run - 2
          run = 1
        }
      }
    }
    for (let b = 0; b < size; b++) {
      if (m[a][b]) dark += 1
      if (a && b && m[a][b] === m[a - 1][b] && m[a][b] === m[a][b - 1] && m[a][b] === m[a - 1][b - 1]) score += 3
    }
  }
  return score + Math.floor(Math.abs((dark * 20) / (size * size) - 10)) * 10
}

/**
 * The QR code for `text` as rows of booleans (true is a dark module), or null when the text is too
 * long for the versions this encoder knows. The quiet zone around it is the caller's to draw.
 */
export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(String(text))]
  const version = VERSIONS.findIndex((v) => v && bytes.length <= v[0] - 2)
  if (version < 1) return null
  const [capacity, ecc] = VERSIONS[version]
  const data = dataCodewords(bytes, capacity)
  const codewords = [...data, ...errorCorrection(data, ecc)]
  const size = 17 + 4 * version
  const base = Array.from({ length: size }, () => new Array(size).fill(false))
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false))
  const set = (x, y, dark) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return
    base[y][x] = dark
    reserved[y][x] = true
  }
  /* The three finder patterns with their separators, the timing lines, and (from version 2) one alignment pattern. */
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 2 && Math.max(Math.abs(dx), Math.abs(dy)) !== 4)
  for (let i = 8; i < size - 8; i++) {
    set(i, 6, i % 2 === 0)
    set(6, i, i % 2 === 0)
  }
  if (version > 1) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(size - 7 + dx, size - 7 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
  /* The format information: level L and the mask, protected by a (15, 5) code, written twice. */
  const format = (mask, grid) => {
    const value = (1 << 3) | mask
    let rem = value
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
    const bits = ((value << 10) | rem) ^ 0x5412
    const bit = (i) => ((bits >>> i) & 1) === 1
    const put = (x, y, dark) => { grid[y][x] = dark }
    for (let i = 0; i <= 5; i++) put(8, i, bit(i))
    put(8, 7, bit(6))
    put(8, 8, bit(7))
    put(7, 8, bit(8))
    for (let i = 9; i < 15; i++) put(14 - i, 8, bit(i))
    for (let i = 0; i < 8; i++) put(size - 1 - i, 8, bit(i))
    for (let i = 8; i < 15; i++) put(8, size - 15 + i, bit(i))
    put(8, size - 8, true)
  }
  for (let i = 0; i < 9; i++) {
    reserved[8][i] = reserved[i][8] = true
    if (i < 8) reserved[8][size - 1 - i] = reserved[size - 1 - i][8] = true
  }
  /* The codewords, bit by bit, in the zigzag from the bottom right corner. */
  let i = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert
        if (reserved[y][x] || i >= codewords.length * 8) continue
        base[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) === 1
        i += 1
      }
    }
  }
  /* Try the eight masks and keep the one that reads best. */
  let best = null
  for (let mask = 0; mask < 8; mask++) {
    const grid = base.map((row, y) => row.map((dark, x) => (reserved[y][x] ? dark : dark !== MASKS[mask](x, y))))
    format(mask, grid)
    const score = penalty(grid)
    if (!best || score < best.score) best = { grid, score }
  }
  return best.grid
}

/** The symbol as one SVG path of unit squares, with a quiet zone of `quiet` modules, and the side of the whole square. */
export function qrPath(matrix, quiet = 4) {
  let d = ""
  matrix.forEach((row, y) => row.forEach((dark, x) => { if (dark) d += `M${x + quiet} ${y + quiet}h1v1h-1z` }))
  return { d, side: matrix.length + quiet * 2 }
}
