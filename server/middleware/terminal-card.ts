import {
  defineEventHandler,
  getRequestHeader,
  getRequestURL,
  getResponseHeader,
  setResponseHeader,
  setResponseHeaders,
} from "h3"

import {
  AI_READY_INTERNAL_HEADER,
  isTerminalCardRoute,
  mergeVary,
  prefersTerminalCard,
  renderTerminalCard,
  TERMINAL_CARD_VARY,
} from "~~/server/utils/terminal-card"

// The card never changes within a deployment, so render it once per isolate.
const TERMINAL_CARD = renderTerminalCard()

/**
 * Answers `curl syn.horse` with the terminal card instead of the home page. Browsers, crawlers
 * and link unfurlers fall through to Nuxt as usual; `server/utils/terminal-card.ts` explains how
 * the two are told apart.
 */
export default defineEventHandler((event) => {
  const { pathname } = getRequestURL(event)
  if (!isTerminalCardRoute({ method: event.method, pathname })) {
    return
  }

  // `/` answers differently by these two headers, so any cache must key on both, whichever
  // answer this request gets.
  setResponseHeader(event, "Vary", mergeVary(getResponseHeader(event, "vary"), TERMINAL_CARD_VARY))

  const wantsCard = prefersTerminalCard({
    accept: getRequestHeader(event, "accept"),
    aiReadyInternal: getRequestHeader(event, AI_READY_INTERNAL_HEADER),
    userAgent: getRequestHeader(event, "user-agent"),
  })
  if (!wantsCard) {
    return
  }

  setResponseHeaders(event, {
    "Content-Type": "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  })
  return TERMINAL_CARD
})
