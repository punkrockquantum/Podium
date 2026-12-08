/**
 * The words for the link between this computer's game and a main host (README, "Linked games"): one
 * wording for the indicator on every screen and for the launcher window. `link` is the `link` part
 * of the game state; a game that cannot be linked (a cloud host) has none.
 */

const changes = (n) => `${n} change${n === 1 ? "" : "s"}`
/** The main host's address without the scheme: what a person reads out or types. */
export const hostLabel = (host) => String(host || "").replace(/^https?:\/\//, "")

const WRONG = {
  self: "That address is this computer itself.",
  linked: "That computer is linked to a main host itself, so it cannot be one.",
  redirect: "That address sends visitors somewhere else: use the address it ends up at (usually starting https://).",
  old: "The game there is an older Podium that cannot take linked computers: update it.",
  notpodium: "The address answers, but not as a Podium game.",
}

/**
 * { tone, text, more } for a link: `text` is the one line the indicator shows, `more` the sentence
 * of explanation, `tone` one of off, ok, waiting, down, bad. Null when the game cannot be linked.
 */
export function linkWords(link) {
  if (!link) return null
  const at = hostLabel(link.host)
  if (!link.host) {
    /* A computer that others are linked to is the main host: its own screens say so. */
    if (link.heard) return { tone: "ok", text: `Main host: ${link.heard} linked computer${link.heard === 1 ? " sends its" : "s send their"} results here`, more: "This computer runs the event: the timer, the teams, the race and restart are in its Host controls, and its Projector is the big screen." }
    return { tone: "off", text: "Not linked: results stay on this computer", more: link.problem ? `The main host address could not be used (${link.problem}).` : "This game is played on this computer only. To send its results to a main host, the organiser sets the main host's address in Host controls." }
  }
  const n = link.pending || 0
  if (link.status === "ok") {
    if (!n) return { tone: "ok", text: "Linked to the main host: up to date", more: `Everything done on this computer is on the main host (${at}).` }
    return { tone: "waiting", text: `Linked: ${changes(n)} waiting to reach the main host`, more: link.later ? `The main host (${at}) asked this computer to wait. ${link.later}.` : `Being sent to the main host (${at}) now.` }
  }
  if (link.status === "cert") {
    return { tone: "bad", text: "Main host's certificate not trusted here: playing on this computer", more: `This computer's network inspects secure traffic and Podium does not trust its certificate, so it cannot reach the main host (${at}). Start Podium with start.command or start.bat, or ask the organiser. ${n ? `${changes(n)} will be sent` : "Everything catches up"} once it can.` }
  }
  if (link.status === "wrong") {
    return { tone: "bad", text: "Main host address is not a Podium main host: playing on this computer", more: `${WRONG[link.detail] || WRONG.notpodium} The address is ${link.host} (set by ${link.source}). Results stay on this computer until it is put right.` }
  }
  if (link.status === "down") {
    return { tone: "down", text: `Main host not reachable: playing on this computer, ${n ? `${changes(n)} will catch up` : "it will catch up"}`, more: `The main host (${at}) is not answering. Carry on playing: this computer keeps everything and sends it when the main host answers again.` }
  }
  return { tone: "waiting", text: "Linking to the main host\u2026", more: `Looking for the main host (${at}).` }
}
