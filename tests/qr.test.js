/**
 * The QR code on the hub and the projector (public/js/qr.js): a driver's phone must be able to
 * read it. Checked here without a camera: the Reed–Solomon codewords against a published example,
 * the fixed patterns of the symbol, and a small decoder that reads the symbol back.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { qrMatrix, qrPath, errorCorrection, QR_MAX_BYTES } from "../public/js/qr.js"

const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0, (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0]

/** Read a symbol back: the format information, then the codewords, then the bytes. Written from the specification, not from the encoder. */
function decode(m) {
  const size = m.length
  const version = (size - 17) / 4
  const at = (x, y) => (m[y][x] ? 1 : 0)
  /* The 15 format bits beside the top-left finder: bit 14 first. */
  const cells = [[0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8], [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0]]
  const raw = cells.reduce((bits, [x, y]) => (bits << 1) | at(x, y), 0) ^ 0x5412
  let rem = raw
  for (let i = 14; i >= 10; i--) if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10)
  const format = { valid: rem === 0, level: raw >>> 13, mask: (raw >>> 10) & 7 }
  const isFunction = (x, y) => (x < 9 && y < 9) || (x >= size - 8 && y < 9) || (x < 9 && y >= size - 8) || x === 6 || y === 6 || (version > 1 && Math.abs(x - (size - 7)) <= 2 && Math.abs(y - (size - 7)) <= 2)
  const bits = []
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert
        if (!isFunction(x, y)) bits.push(at(x, y) ^ (MASKS[format.mask](x, y) ? 1 : 0))
      }
    }
  }
  const codewords = []
  for (let i = 0; i + 8 <= bits.length; i += 8) codewords.push(bits.slice(i, i + 8).reduce((byte, bit) => (byte << 1) | bit, 0))
  const [dataCount, eccCount] = [null, [19, 7], [34, 10], [55, 15], [80, 20], [108, 26]][version]
  const data = codewords.slice(0, dataCount)
  const stream = data.flatMap((byte) => Array.from({ length: 8 }, (_, i) => (byte >>> (7 - i)) & 1))
  const take = (from, n) => stream.slice(from, from + n).reduce((v, bit) => (v << 1) | bit, 0)
  const length = take(4, 8)
  const bytes = Array.from({ length }, (_, i) => take(12 + i * 8, 8))
  return { version, format, mode: take(0, 4), text: new TextDecoder().decode(new Uint8Array(bytes)), eccOk: errorCorrection(data, eccCount).join() === codewords.slice(dataCount, dataCount + eccCount).join(), total: codewords.length, dataCount, eccCount }
}

test("Reed–Solomon error correction matches the published worked example", () => {
  /* "HELLO WORLD" at version 1-M: sixteen data codewords and their ten error-correction codewords. */
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17]
  assert.deepEqual(errorCorrection(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23])
  assert.deepEqual(errorCorrection(new Array(19).fill(0), 7), new Array(7).fill(0), "nothing in, nothing out")
})

test("a QR code for the driver's address reads back as that address, at every size this encoder makes", () => {
  const texts = ["a", "HELLO", "http://192.168.1.20:8080/drive.html", "https://podium.example-team.workers.dev/drive.html", "https://podium.example-team.workers.dev/drive.html?team=t10", "Zürich ✓ ünïcödé", "x".repeat(QR_MAX_BYTES)]
  const versions = new Set()
  for (const text of texts) {
    const m = qrMatrix(text)
    const size = m.length
    assert.ok(m.every((row) => row.length === size && row.every((cell) => typeof cell === "boolean")), "a square of dark and light modules")
    const read = decode(m)
    versions.add(read.version)
    assert.ok(Number.isInteger(read.version) && read.version >= 1 && read.version <= 5, `version ${read.version}`)
    assert.deepEqual([read.format.valid, read.format.level, read.mode], [true, 1, 0b0100], "valid format information: level L, byte mode")
    assert.equal(read.eccOk, true, "the error-correction codewords match the data")
    assert.equal(read.total, read.dataCount + read.eccCount, "every data module is used")
    assert.equal(read.text, text, "and the text comes back")
    /* The fixed patterns: three finders, the timing lines, the dark module, the alignment pattern from version 2. */
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
      for (let d = -3; d <= 3; d++) for (let e = -3; e <= 3; e++) assert.equal(m[cy + e][cx + d], Math.max(Math.abs(d), Math.abs(e)) !== 2, "a finder pattern")
    }
    for (let i = 8; i < size - 8; i++) assert.deepEqual([m[6][i], m[i][6]], [i % 2 === 0, i % 2 === 0], "the timing lines")
    assert.equal(m[size - 8][8], true, "the dark module")
    if (read.version > 1) assert.deepEqual([m[size - 7][size - 7], m[size - 7][size - 6], m[size - 7][size - 5]], [true, false, true], "the alignment pattern")
    assert.deepEqual(qrMatrix(text), m, "the same text always gives the same symbol")
  }
  assert.deepEqual([...versions].sort(), [1, 2, 3, 4, 5], "all five versions are exercised")
  assert.equal(qrMatrix("x".repeat(QR_MAX_BYTES + 1)), null, "an address too long for it is not encoded: the screen shows the address alone")
  assert.equal(QR_MAX_BYTES, 106)

  const { d, side } = qrPath(qrMatrix("HELLO"))
  assert.equal(side, 21 + 8, "four modules of quiet zone on every side")
  assert.equal((d.match(/M/g) || []).length, qrMatrix("HELLO").flat().filter(Boolean).length, "one square per dark module")
  assert.match(d, /^(M\d+ \d+h1v1h-1z)+$/)
})
