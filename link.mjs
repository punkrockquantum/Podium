/**
 * Linked games, the loop on a linked computer (README, "Linked games"): send the changes made here to
 * the main host as they happen, and otherwise ask it every few seconds whether anything is new.
 * The game logic is in server.mjs (`app.link`); this file is the only place with a timer and an
 * outgoing request, and only `node server.mjs` loads it. A cloud host never does.
 *
 * It only ever asks the main host for /api/state and /api/sync, follows no redirect, and never
 * turns certificate checks off.
 */
import { linkWords } from "./public/js/linkwords.js"

/** Ask this often while the main host answers and something has happened lately; less often on a quiet game; and back off when it does not answer. */
export const POLL_MS = 2500
const QUIET_STEPS = [[30 * 60_000, 30_000], [5 * 60_000, 10_000]]
const BACKOFF_MAX_MS = 20_000
const LATER_MS = 5000
const TIMEOUT_MS = 8000
const ANSWER_MAX = 512 * 1024

/** The error codes Node gives when it does not trust a server's certificate (an office network that re-signs HTTPS, a self-signed address). */
const CERT_CODES = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|ERR_TLS|ERR_SSL/
const errorCode = (err) => String(err?.cause?.code || err?.code || err?.cause?.message || err?.name || "no answer").slice(0, 60)

/**
 * Start linking `app` (from createApp, with a `mainHost`) and keep going. `pin()` gives the
 * Solutions Architect PIN this computer was started with: it is read when an upgrade is sent, put
 * in that request's header, and kept nowhere. `fetch` and the timers can be replaced by a test.
 * Returns { cycle, kick, stop }: `cycle()` is one exchange, and resolves when it is done.
 */
export function startLink(app, { fetch = globalThis.fetch, pin = () => "", log = () => {}, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now, auto = true } = {}) {
  const link = app.link
  let timer = null
  let busy = false
  let stopped = false
  let failures = 0
  let quietSince = now()
  let said = ""

  /** One line in the launcher window whenever the link changes state, in the indicator's words. Changes waiting come and go with every tap: the window only says that the link is up. */
  const say = () => {
    const info = link.info()
    const key = !info.host ? "off" : info.status === "ok" ? "ok" : `${info.status} ${info.detail}`
    if (key === said) return
    said = key
    const words = linkWords(info)
    log(info.status === "ok" && info.host ? `Linked to the main host ${info.host}: what is done on this computer goes there, and its game comes here.` : `${words.text}${/[.\u2026]$/.test(words.text) ? "" : "."} ${words.more}`)
  }

  async function exchange(out) {
    const started = now()
    const url = out.ops ? `${out.host}/api/sync` : `${out.host}/api/state${out.first ? "" : `?since=${out.since}&game=${encodeURIComponent(out.game)}`}`
    const needsPin = out.ops?.some((op) => op.op === "upgrade")
    let res
    try {
      res = await fetch(url, {
        method: out.ops ? "POST" : "GET",
        headers: out.ops ? { "content-type": "application/json", ...(needsPin ? { "x-pin": pin() } : {}) } : {},
        body: out.ops ? JSON.stringify({ game: out.game, ops: out.ops }) : undefined,
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (err) {
      const code = errorCode(err)
      return link.failed(out, CERT_CODES.test(code) ? "cert" : "down", code)
    }
    if (res.status >= 300 && res.status < 400) return link.failed(out, "wrong", "redirect")
    let data = null
    try {
      const text = await res.text()
      if (text.length <= ANSWER_MAX) data = JSON.parse(text)
    } catch {}
    if (res.status === 409 && data?.linked) return link.failed(out, "wrong", "linked")
    if (res.status === 404 && out.ops) return link.failed(out, "wrong", "old")
    if (!res.ok || !data) return link.failed(out, res.status >= 500 ? "down" : "wrong", res.status >= 500 ? `HTTP ${res.status}` : "notpodium")
    return link.absorb(out, data, Math.round((started + now()) / 2))
  }

  /** One exchange with the main host, if this computer is linked. Resolves to true when the game here changed. */
  async function cycle() {
    if (busy || stopped) return false
    const out = link.outbox()
    if (!out) {
      say()
      return false
    }
    busy = true
    let changed = false
    try {
      changed = Boolean(await exchange(out))
    } catch (err) {
      link.failed(out, "down", errorCode(err))
    }
    busy = false
    const status = link.info().status
    failures = status === "ok" ? 0 : failures + 1
    if (changed) quietSince = now()
    say()
    return changed
  }

  /** How long until the next exchange: at once while changes are waiting, a few seconds otherwise, longer on a quiet game or a main host that does not answer. */
  function pause() {
    const info = link.info()
    if (!info.host) return null
    if (info.status !== "ok") return Math.min(BACKOFF_MAX_MS, POLL_MS * 2 ** Math.min(4, Math.max(0, failures - 1)))
    if (info.later) return LATER_MS
    if (info.pending) return 0
    const quiet = now() - quietSince
    return QUIET_STEPS.find(([after]) => quiet >= after)?.[1] || POLL_MS
  }

  function schedule(ms = pause()) {
    clearTimer(timer)
    timer = null
    if (stopped || !auto || ms === null) return
    timer = setTimer(async () => {
      link.retry()
      await cycle()
      schedule()
    }, ms)
  }

  /** Something changed here (a tap, or the address in Host controls): send it now. */
  function kick() {
    quietSince = now()
    if (!busy) schedule(0)
  }
  link.onChange = kick

  say()
  schedule(0)
  return {
    cycle,
    kick,
    stop: () => {
      stopped = true
      clearTimer(timer)
      link.onChange = null
    },
  }
}
