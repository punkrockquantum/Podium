/**
 * Running Podium on the day (the top of the README): the three-step quick start, and the two
 * launchers a colleague double-clicks, start.command on a Mac and start.bat on Windows. The Mac
 * launcher is run for real here (in a folder with spaces in its name, with a stand-in for `open`);
 * the Windows one cannot be run outside Windows, so its text is checked and the two Node
 * one-liners inside it are run.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync, cpSync, chmodSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, dirname, delimiter } from "node:path"
import { fileURLToPath } from "node:url"
import { createApp, DEFAULT_PINS } from "../server.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const read = (path) => readFileSync(join(root, path), "utf8")
const windows = process.platform === "win32"
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** A port nothing is listening on. */
async function freePort() {
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve))
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  return port
}

/** Wait until `check()` is truthy, or fail with `what`. */
async function until(check, what, ms = 15_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await check()
    if (value) return value
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${what}`)
}

/** A folder of stand-ins for the programs that open a browser: each writes the address it was given to `log`. */
function fakeOpeners(dir, log) {
  const bin = join(dir, "bin")
  mkdirSync(bin)
  for (const name of ["open", "xdg-open"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "$1" >> "${log}"\n`)
    chmodSync(join(bin, name), 0o755)
  }
  return bin
}
const opened = (log) => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [])

test("the README opens with Run it on the day: download, install, run, in three steps a colleague can follow", () => {
  const readme = read("README.md")
  assert.match(readme, /^# Podium 2027\n\n## Run it on the day\n/, "the quick start is the first thing on the page")
  const quick = readme.slice(0, readme.indexOf("\n## ", readme.indexOf("## Run it on the day") + 5))
  assert.ok(quick.split("\n").length <= 50, `the quick start fits on one screen (${quick.split("\n").length} lines)`)
  assert.ok(quick.includes("https://github.com/punkrockquantum/Podium/archive/refs/heads/main.zip"), "the direct ZIP link")
  assert.ok(quick.includes("https://nodejs.org"), "where Node.js comes from")
  for (const word of ["**Download**", "**Install**", "**Run**", "`start.command`", "`start.bat`", "LTS", "Unzip", "Extract All"]) assert.ok(quick.includes(word), `the quick start lacks ${word}`)
  assert.deepEqual(quick.match(/^\d\. /gm), ["1. ", "2. ", "3. "], "three numbered steps")
  /* Honest about the first run: macOS and Windows both question a downloaded file. */
  for (const word of ["right-click", "**Open**", "Privacy & Security", "sh ", "More info", "Run anyway"]) assert.ok(quick.includes(word), `the first-run help lacks "${word}"`)
  /* The event itself: the window, the teams, the host and the projector, stopping, and what to do if it does not start. */
  for (const word of ["http://localhost:8080/", "Host controls", "Projector", "To stop", "If it does not start", "Port 8080", "main host"]) assert.ok(quick.includes(word), `the quick start lacks "${word}"`)
  assert.ok(!/\bclone\b|git |npm start|npm run|terminal\b(?! app)/.test(quick.replace(/\*\*Terminal\*\* app|Terminal window/g, "")), "plain words: no clone, no git, no npm commands")
  assert.ok(!quick.toLowerCase().includes(DEFAULT_PINS.host.toLowerCase()), "the quick start points to the PIN section; it does not repeat the value")
  assert.ok(quick.includes("(#the-host-pin)") && readme.includes("\n### The host PIN\n"), "and that section exists")
  assert.ok(readme.indexOf("## Contents") > readme.indexOf("If it does not start"), "the reference material comes after the quick start")
  assert.ok(!/\b8090\b/.test(readme))
})

test("start.bat: Windows line endings, plain ASCII, the same port and health check as start.command, clear words when Node is missing, and a pause before the window closes on an error", async () => {
  const raw = readFileSync(join(root, "start.bat"))
  const text = raw.toString("latin1")
  assert.ok(raw.every((byte) => byte < 128), "plain ASCII: the Windows console may not show anything else")
  assert.equal(text.replace(/\r\n/g, "").includes("\n") || text.replace(/\r\n/g, "").includes("\r"), false, "every line ends CRLF: a batch file with other line endings can misread its labels")
  assert.ok(text.endsWith("\r\n"))
  const lines = text.split("\r\n")
  assert.equal(lines[0], "@echo off")
  assert.match(read(".gitattributes"), /^start\.bat -text$/m, "git never converts its line endings")
  assert.match(read(".gitattributes"), /^start\.command text eol=lf$/m)

  /* The same port and health check as the Mac launcher, and never the retired spare port. */
  const mac = read("start.command")
  assert.ok(text.includes('if not defined PORT set "PORT=8080"') && mac.includes('PORT="${PORT:-8080}"'), "port 8080 unless PORT is set")
  assert.ok(text.includes('set "HEALTH=http://127.0.0.1:%PORT%/api/health"') && mac.includes('"${URL}api/health"'), "both ask /api/health whether Podium is already running")
  assert.ok(!/8090/.test(text) && !/8090/.test(mac))
  assert.ok(lines.includes('set "NODE_USE_SYSTEM_CA=1"') && /^export NODE_USE_SYSTEM_CA=1$/m.test(mac), "both let Node trust the computer's certificates")
  assert.ok(!/NODE_TLS_REJECT_UNAUTHORIZED|--insecure|rejectUnauthorized/.test(text + mac), "and neither turns certificate checks off")
  assert.ok(lines.includes('set "PODIUM_OPEN=1"'), "the server opens the browser once it is ready")
  assert.ok(lines.includes('"%NODE%" server.mjs'), "the path to Node is quoted")
  assert.ok(lines.includes('pushd "%~dp0" 2>nul'), "it works from its own folder, wherever that is, spaces included")
  assert.ok(lines.includes('if not exist "server.mjs" goto notunzipped'), "run from inside the ZIP, it says so")
  assert.ok(lines.includes('start "" "%URL%"'), "already running: it only opens the browser")

  /* Defensive, not clever: no blocks, no delayed expansion, every label used exists, every failure pauses. */
  assert.ok(!/enabledelayedexpansion/i.test(text) && !lines.some((line) => /^\s*\)|\($/.test(line)), "no parenthesised blocks and no delayed expansion")
  const labels = lines.filter((line) => line.startsWith(":")).map((line) => line.slice(1))
  const targets = [...text.matchAll(/goto (\w+)/g)].map((m) => m[1])
  for (const target of targets) assert.ok(labels.includes(target), `goto ${target} has its label`)
  for (const label of ["nofolder", "notunzipped", "nonode", "oldnode", "failed"]) assert.ok(targets.includes(label), `the ${label} case is handled`)
  const failure = text.slice(text.indexOf(":failedpause"))
  assert.match(failure, /^:failedpause\r\necho\.\r\npause\r\n/, "a pause before the window closes on any error")
  for (const label of ["nofolder", "notunzipped", "nonode", "oldnode", "failed"]) assert.match(text.slice(text.indexOf(`\r\n:${label}\r\n`)).split("\r\n:")[1], /goto failedpause\r\n$/, `:${label} ends at the pause`)
  assert.match(text, /Podium needs Node\.js, and it is not installed on this computer\./)
  assert.match(text, /https:\/\/nodejs\.org .* LTS installer/)
  assert.match(text, /Podium needs Node\.js 18 or newer/)
  for (const line of lines.filter((l) => l.startsWith("echo "))) assert.ok(!/[&|<>^]/.test(line), `nothing the Windows shell would misread in: ${line}`)

  /* The two Node one-liners, run here as Windows would run them. */
  const snippets = lines.filter((line) => line.startsWith('"%NODE%" -e "')).map((line) => /^"%NODE%" -e "(.*?)"( "%HEALTH%")?( >nul 2>nul)?$/.exec(line))
  assert.equal(snippets.length, 3)
  assert.ok(snippets.every(Boolean), "each is one quoted argument")
  for (const [, code] of snippets) assert.ok(!/["%!^]|=>/.test(code), `nothing in the script that the Windows shell treats specially: ${code}`)
  const run = (code, ...args) => new Promise((resolve) => spawn(process.execPath, ["-e", code, ...args], { stdio: "ignore" }).on("exit", resolve))
  assert.equal(await run(snippets[0][1]), 0, "is Node there at all")
  assert.equal(await run(snippets[1][1]), 0, "this Node is 18 or newer")
  assert.equal(await run(snippets[1][1].replace("process.versions.node", "'16.20.2'")), 1, "Node 16 is too old")
  assert.equal(await run(snippets[1][1].replace("process.versions.node", "'18.0.0'")), 0)
  const dir = await mkdtemp(join(tmpdir(), "podium-bat-"))
  const game = createServer(createApp({ dataDir: dir, env: {} }).handle)
  const other = createServer((req, res) => res.end('{"app":"something else"}'))
  await new Promise((resolve) => game.listen(0, "127.0.0.1", resolve))
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve))
  try {
    const health = (port) => `http://127.0.0.1:${port}/api/health`
    assert.equal(await run(snippets[2][1], health(game.address().port)), 0, "Podium is running there")
    assert.equal(await run(snippets[2][1], health(other.address().port)), 1, "another program is not Podium")
    assert.equal(await run(snippets[2][1], health(await freePort())), 1, "nothing is running there")
  } finally {
    await new Promise((resolve) => game.close(resolve))
    await new Promise((resolve) => other.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})

test("start.command is executable in git and on disk, and a valid shell script for bash and for sh", { skip: windows }, () => {
  if (existsSync(join(root, ".git"))) {
    const listed = spawnSync("git", ["ls-files", "-s", "start.command"], { cwd: root, encoding: "utf8" })
    if (listed.status === 0) assert.match(listed.stdout, /^100755 [0-9a-f]{40} 0\tstart\.command$/m, "mode 100755 in the index: a downloaded copy can be double-clicked")
  }
  assert.ok(statSync(join(root, "start.command")).mode & 0o100, "the executable bit is set on disk")
  const text = read("start.command")
  assert.ok(text.startsWith("#!/bin/bash\n") && !text.includes("\r"), "a bash script with Unix line endings")
  for (const shell of ["sh", "bash"]) {
    const check = spawnSync(shell, ["-n", join(root, "start.command")], { encoding: "utf8" })
    if (check.error) continue
    assert.equal(check.status, 0, `${shell} -n start.command: ${check.stderr}`)
  }
  assert.ok(!/read -r -p|\bexec\b/.test(text), "it works under plain sh too, and stays to say why the game stopped")
  assert.match(text, /status=\$\?\nif \[ "\$status" -ne 0 \]; then\n(.*\n)*?  pause\nfi/, "a pause before the window closes on an error")
})

for (const shell of ["bash", "sh"]) test(`start.command, run for real with ${shell} from a folder with spaces in its name: it starts the game and opens the browser, a second run only opens the browser, and Ctrl+C stops it cleanly`, { skip: windows || spawnSync("curl", ["--version"]).status !== 0 || spawnSync(shell, ["-c", "exit 0"]).status !== 0, timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "podium launch "))
  const folder = join(dir, "Podium main (copy)")
  mkdirSync(folder)
  for (const name of ["start.command", "server.mjs", "package.json", "public", "main-host.txt"]) if (existsSync(join(root, name))) cpSync(join(root, name), join(folder, name), { recursive: true })
  const log = join(dir, "opened.txt")
  const port = await freePort()
  const env = { ...process.env, PATH: [fakeOpeners(dir, log), dirname(process.execPath), process.env.PATH].join(delimiter), PORT: String(port), DATA_DIR: join(dir, "data"), MAIN_HOST: "" }
  delete env.PODIUM_NO_OPEN
  const url = `http://localhost:${port}/`
  let output = ""
  const first = spawn(shell, [join(folder, "start.command")], { env, cwd: dir, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  first.stdout.on("data", (chunk) => { output += chunk })
  first.stderr.on("data", (chunk) => { output += chunk })
  const exited = new Promise((resolve) => first.on("exit", (code, signal) => resolve({ code, signal })))
  try {
    await until(() => opened(log).length, `the browser to be opened (${output})`)
    assert.deepEqual(opened(log), [url], "the browser opens once, on the game")
    const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()
    assert.equal(health.app, "podium")
    assert.ok(existsSync(join(folder, "public", "index.html")) && (await fetch(url)).status === 200, "served from the folder with spaces")
    assert.match(output, /Starting Podium with v\d+/)
    assert.match(output, /Leave this window open while you play/)
    assert.match(output, /\[podium\] .*(Not linked to a main host: results stay on this computer|Linked to the main host)/, "the window says whether this game is linked")

    const second = spawnSync(shell, [join(folder, "start.command")], { env, cwd: "/", encoding: "utf8", timeout: 20_000 })
    assert.equal(second.status, 0)
    assert.match(second.stdout, new RegExp(`Podium is already running at ${url.replace(/[.]/g, "\\.")}, opening it\\.`))
    assert.deepEqual(opened(log), [url, url], "already running: it only opens the browser")

    process.kill(-first.pid, "SIGINT")
    const end = await exited
    assert.deepEqual(end, { code: 0, signal: null }, `stopping is not an error (${output})`)
    assert.ok(!output.includes("Press Return"), "so nothing waits for a key")
  } finally {
    try { process.kill(-first.pid, "SIGKILL") } catch {}
    await rm(dir, { recursive: true, force: true })
  }

  /* Outside the unzipped folder it says so, and waits for Return before the window closes. */
  const lonely = await mkdtemp(join(tmpdir(), "podium lonely "))
  try {
    cpSync(join(root, "start.command"), join(lonely, "start.command"))
    const alone = spawnSync(shell, [join(lonely, "start.command")], { env, input: "\n", encoding: "utf8", timeout: 20_000 })
    assert.equal(alone.status, 1)
    assert.match(alone.stdout, /only works inside the unzipped Podium folder[\s\S]*Press Return to close\./)
  } finally {
    await rm(lonely, { recursive: true, force: true })
  }
})

test("the server opens the browser itself when a launcher asks (PODIUM_OPEN), which is how the Windows launcher does it; a plain npm start does not", { skip: windows, timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "podium-open-"))
  const log = join(dir, "opened.txt")
  const start = async (extra) => {
    const port = await freePort()
    const env = { ...process.env, PATH: [fakeOpeners(await mkdtemp(join(dir, "f")), log), process.env.PATH].join(delimiter), PORT: String(port), DATA_DIR: join(dir, `data-${port}`), MAIN_HOST: "", ...extra }
    for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key]
    const child = spawn(process.execPath, [join(root, "server.mjs")], { env, stdio: ["ignore", "pipe", "pipe"] })
    let output = ""
    child.stdout.on("data", (chunk) => { output += chunk })
    child.stderr.on("data", (chunk) => { output += chunk })
    await until(() => /PINs in use/.test(output), `the server to start (${output})`)
    return { child, port, output: () => output, stop: () => new Promise((resolve) => { child.on("exit", resolve); child.kill("SIGTERM") }) }
  }
  try {
    const asked = await start({ PODIUM_OPEN: "1", PODIUM_NO_OPEN: undefined })
    await until(() => opened(log).length, "the browser to be opened")
    assert.deepEqual(opened(log), [`http://localhost:${asked.port}/`])
    assert.match(asked.output(), /Podium 2027 is running on this computer/)
    /* A second start on the same port finds Podium there, opens it and stops without an error. */
    const again = spawnSync(process.execPath, [join(root, "server.mjs")], { env: { ...process.env, PATH: [dirname(log) + "/none", join(dir, "bin2"), process.env.PATH].join(delimiter), PORT: String(asked.port), PODIUM_OPEN: "1", PODIUM_NO_OPEN: "1", DATA_DIR: join(dir, "data-again") }, encoding: "utf8", timeout: 20_000 })
    assert.equal(again.status, 0)
    assert.match(again.stdout, /Podium is already running at .* Opening it\./)
    await asked.stop()

    const plain = await start({ PODIUM_OPEN: undefined, PODIUM_NO_OPEN: undefined })
    await sleep(400)
    assert.equal(opened(log).length, 1, "npm start opens nothing")
    await plain.stop()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
