/**
 * A tiny headless-Chrome driver over the DevTools protocol, with no dependencies: Node's built-in
 * WebSocket (Node 22+) talks to a Chrome started with --remote-debugging-port=0. Used by the
 * browser tests (scroll stability, the full table flow) and skipped when Chrome is not installed.
 */
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const CANDIDATES = [
  process.env.PODIUM_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean)

/** The Chrome binary to use, or null when none is installed. */
export function findChrome() {
  return CANDIDATES.find((path) => existsSync(path)) || null
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A starved machine (a small shared runner, a laptop busy with something else) is slow, not wrong.
 * Every wait is given this many times what the test asked for before it gives up; a wait ends the
 * moment its condition holds, so a healthy run is no slower for it.
 */
export const PATIENCE = 6
/** How long Chrome is given to answer one command, to open, or to load a page. */
const ANSWER_MS = 20_000 * PATIENCE
/** How long Chrome is given to quit when asked, and to die when killed. */
const QUIT_MS = 5000 * PATIENCE

/** Start headless Chrome and connect to its browser target. */
export async function launchChrome({ width = 1024, height = 768 } = {}) {
  const binary = findChrome()
  if (!binary) throw new Error("Chrome not found")
  const profile = mkdtempSync(join(tmpdir(), "podium-chrome-"))
  const proc = spawn(binary, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-gpu", "--disable-dev-shm-usage", "--hide-scrollbars", "--mute-audio", `--window-size=${width},${height}`, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] })
  let stderr = ""
  proc.stderr.on("data", (chunk) => { stderr += chunk })
  const gone = new Promise((resolve) => proc.once("exit", resolve))
  /** Wait until Chrome's process has gone, for `ms` at most. */
  const exited = (ms) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    gone.then(() => { clearTimeout(timer); resolve() })
  })
  const portFile = join(profile, "DevToolsActivePort")
  let port = 0
  for (let i = 0; i < 200 * PATIENCE && !port; i++) {
    if (existsSync(portFile)) {
      const [line] = readFileSync(portFile, "utf8").split("\n")
      port = Number(line) || 0
    }
    if (!port) await sleep(50)
  }
  if (!port) {
    proc.kill("SIGKILL")
    throw new Error(`Chrome did not publish a DevTools port: ${stderr.slice(-400)}`)
  }
  const info = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(ANSWER_MS) }).then((r) => r.json())
  const ws = new WebSocket(info.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error("Chrome did not open its DevTools connection")), ANSWER_MS)
    ws.onopen = () => { clearTimeout(late); resolve() }
    ws.onerror = () => { clearTimeout(late); reject(new Error("could not connect to Chrome")) }
  })
  let nextId = 1
  const waiting = new Map()
  const listeners = new Map()
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data)
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject, late } = waiting.get(msg.id)
      waiting.delete(msg.id)
      clearTimeout(late)
      if (msg.error) reject(new Error(`${msg.error.message}${msg.error.data ? `: ${msg.error.data}` : ""}`))
      else resolve(msg.result)
    } else if (msg.method) {
      for (const fn of listeners.get(`${msg.sessionId || ""}:${msg.method}`) || []) fn(msg.params)
    }
  }
  /* Chrome answers every command, usually within milliseconds. One that goes unanswered must fail the test by name, not leave it waiting in silence until the runner gives up. */
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = nextId++
    const late = setTimeout(() => {
      waiting.delete(id)
      reject(new Error(`Chrome did not answer ${method} within ${ANSWER_MS / 1000} s`))
    }, ANSWER_MS)
    late.unref()
    waiting.set(id, { resolve, reject, late })
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
  })
  const on = (sessionId, method, fn) => {
    const key = `${sessionId || ""}:${method}`
    listeners.set(key, [...(listeners.get(key) || []), fn])
  }

  /** Open a page (a new tab) and return a driver for it. `size` overrides the viewport for this page (a phone next to an iPad); `size.touch` makes it a touch screen. */
  async function page(size = {}) {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" })
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true })
    const errors = []
    on(sessionId, "Runtime.exceptionThrown", (p) => errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || "exception"))
    on(sessionId, "Runtime.consoleAPICalled", (p) => { if (p.type === "error") errors.push(p.args.map((a) => a.value ?? a.description ?? "").join(" ")) })
    on(sessionId, "Log.entryAdded", (p) => { if (p.entry.level === "error" && p.entry.source !== "network") errors.push(`${p.entry.source}: ${p.entry.text}`) })
    await send("Runtime.enable", {}, sessionId)
    await send("Page.enable", {}, sessionId)
    await send("Log.enable", {}, sessionId)
    await send("Emulation.setDeviceMetricsOverride", { width: size.width || width, height: size.height || height, deviceScaleFactor: size.scale || 1, mobile: Boolean(size.touch) }, sessionId)
    if (size.touch) {
      await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sessionId)
      await send("Emulation.setEmitTouchEventsForMouse", { enabled: false }, sessionId).catch(() => {})
    }
    /* The keys a test presses: real key events, as a keyboard sends them. */
    const KEYS = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Space: 32, KeyW: 87, KeyA: 65, KeyS: 83, KeyD: 68 }
    const keyEvent = (type, code) => send("Input.dispatchKeyEvent", { type, code, key: code === "Space" ? " " : code.startsWith("Key") ? code.slice(3).toLowerCase() : code, windowsVirtualKeyCode: KEYS[code], nativeVirtualKeyCode: KEYS[code] }, sessionId)
    const evaluate = async (expression) => {
      const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId)
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text)
      return res.result.value
    }
    const loaded = (url) => new Promise((resolve, reject) => {
      const late = setTimeout(() => reject(new Error(`${url} did not finish loading within ${ANSWER_MS / 1000} s`)), ANSWER_MS)
      late.unref()
      on(sessionId, "Page.loadEventFired", () => { clearTimeout(late); resolve() })
    })
    /** Wait until `expression` is truthy (polling), or fail after `ms` on a healthy machine (PATIENCE times that on any). */
    const waitFor = async (expression, ms = 8000, label = expression) => {
      const until = Date.now() + ms * PATIENCE
      for (;;) {
        if (await evaluate(`Boolean(${expression})`)) return true
        if (Date.now() >= until) throw new Error(`timed out waiting for ${label}`)
        await sleep(50)
      }
    }
    return {
      sessionId,
      errors,
      evaluate,
      waitFor,
      /**
       * Have the page itself note something the first time `condition` holds, so that a moment
       * that passes (five start lights, a three-second crash) is not missed by a test that was
       * kept waiting. `condition` and `note` are JavaScript in the page, after the statements in
       * `scope`. Returns a function that waits for the note and gives it back.
       */
      async witness(name, condition, note = "true", scope = "") {
        const key = JSON.stringify(`__witness_${name}`)
        await evaluate(`(() => { const timer = setInterval(() => { ${scope}; if (!(${condition})) return; window[${key}] = ${note}; clearInterval(timer) }, 40); return true })()`)
        return async (label = name, ms = 30_000) => {
          await waitFor(`window[${key}]`, ms, label)
          return evaluate(`window[${key}]`)
        }
      },
      async goto(url) {
        const done = loaded(url)
        done.catch(() => {})
        await send("Page.navigate", { url }, sessionId)
        await done
        await sleep(150)
      },
      async click(selector) {
        await evaluate(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) throw new Error("no element " + ${JSON.stringify(selector)}); n.click(); return true })()`)
      },
      async type(selector, text) {
        await evaluate(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) throw new Error("no element " + ${JSON.stringify(selector)}); n.focus(); n.value = ${JSON.stringify(text)}; n.dispatchEvent(new Event("input", { bubbles: true })); n.dispatchEvent(new Event("change", { bubbles: true })); return true })()`)
      },
      async screenshot(path) {
        const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, sessionId)
        mkdirSync(join(path, ".."), { recursive: true })
        writeFileSync(path, Buffer.from(data, "base64"))
        return path
      },
      /** Press and release a key, as a keyboard does (`code` as in KeyboardEvent.code: "ArrowUp", "Space", "KeyW"). */
      keyDown: (code) => keyEvent("rawKeyDown", code),
      keyUp: (code) => keyEvent("keyUp", code),
      /** Fingers on a touch screen: `type` is touchStart or touchMove with every finger now down in `points` ([{ x, y, id }]), or touchEnd with none, which lifts them all. */
      touch: (type, points = []) => send("Input.dispatchTouchEvent", { type, touchPoints: points.map((p) => ({ x: p.x, y: p.y, id: p.id, radiusX: 12, radiusY: 12, force: 1 })) }, sessionId),
      /** Make this the visible tab: only a visible tab animates, so a page that draws every frame needs it. */
      async front() {
        await send("Page.bringToFront", {}, sessionId)
      },
      async close() {
        await send("Target.closeTarget", { targetId }).catch(() => {})
      },
    }
  }

  return {
    page,
    async close() {
      /* Ask Chrome to quit, so that every one of its processes has stopped writing before its folder is removed; only a Chrome that does not is killed. */
      send("Browser.close").catch(() => {})
      await exited(QUIT_MS)
      for (const { late } of waiting.values()) clearTimeout(late)
      waiting.clear()
      try { ws.close() } catch {}
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGKILL")
        await exited(QUIT_MS)
      }
      /*
       * A process of a Chrome that was killed may still be writing as it dies: try again for a
       * while. A folder that will not go is left to the system's temporary files; closing never
       * fails a test, or leaves the Chromes and servers after it open and the run waiting on them.
       */
      for (let tries = 0; tries < 50; tries++) {
        try {
          rmSync(profile, { recursive: true, force: true })
          break
        } catch {
          await sleep(200)
        }
      }
    },
  }
}
