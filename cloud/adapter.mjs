/**
 * The bridge between a Fetch `Request` (a Cloudflare Worker, or any other Fetch-style host) and the
 * Node-style `handle(req, res)` of the Podium server. It builds the few members `handle` really
 * touches, nothing more, and has no dependencies, so it runs and is tested in plain Node.
 *
 * req: method, url (path and query), headers (a plain object, lower-case names), socket.remoteAddress,
 *      on("data" | "end" | "error") for the body, and destroy().
 * res: writeHead(status, headers), setHeader(name, value) and end(body).
 */

/** The request as `handle` reads it. The body is streamed, so an oversized one is cut off, not buffered. */
export function nodeRequest(request, { remoteAddress = "unknown" } = {}) {
  const url = new URL(request.url)
  const listeners = { data: [], end: [], error: [] }
  let reader = null
  let started = false
  const emit = (event, value) => { for (const fn of listeners[event]) fn(value) }
  async function pump() {
    try {
      reader = request.body ? request.body.getReader() : null
      while (reader) {
        const { done, value } = await reader.read()
        if (done) break
        emit("data", value)
      }
      if (reader !== false) emit("end")
    } catch (err) {
      if (reader !== false) emit("error", err)
    }
  }
  return {
    method: request.method,
    url: `${url.pathname}${url.search}`,
    headers: Object.fromEntries([...request.headers].map(([name, value]) => [name.toLowerCase(), value])),
    socket: { remoteAddress },
    on(event, fn) {
      listeners[event]?.push(fn)
      /* The body starts flowing once someone listens for it, as a Node request does. */
      if (!started && (event === "data" || event === "end")) {
        started = true
        queueMicrotask(pump)
      }
      return this
    },
    /** Stop reading: the server gives up on a body that is too large. */
    destroy() {
      const open = reader
      reader = false
      if (open) open.cancel().catch(() => {})
    },
  }
}

/** Run one request through `handle` and return what it wrote, as a Fetch `Response`. */
export function respond(handle, request, options = {}) {
  return new Promise((resolve) => {
    const headers = new Headers()
    let status = 200
    let done = false
    const res = {
      setHeader(name, value) {
        headers.set(name, String(value))
      },
      writeHead(code, extra = {}) {
        status = code
        for (const [name, value] of Object.entries(extra)) headers.set(name, String(value))
      },
      end(body = "") {
        if (done) return
        done = true
        resolve(new Response(body, { status, headers }))
      },
    }
    const fail = () => {
      if (done) return
      done = true
      resolve(new Response(JSON.stringify({ error: "Server error" }), { status: 500, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } }))
    }
    Promise.resolve()
      .then(() => handle(nodeRequest(request, options), res))
      .then(fail, fail)
  })
}
