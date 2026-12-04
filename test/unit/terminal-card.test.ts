import { describe, expect, it } from "vitest"

import {
  isCommandLineUserAgent,
  isTerminalCardRoute,
  mediaTypeQuality,
  mergeVary,
  nearestAnsi256,
  prefersTerminalCard,
  renderTerminalCard,
  TERMINAL_CARD_LINKS,
  TERMINAL_CARD_VARY,
} from "../../server/utils/terminal-card"

const CHROME_ACCEPT =
  "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7"
const FIREFOX_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
const CHROME_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"

// Every escape sequence in the card must be an SGR (colour/style) sequence.
// eslint-disable-next-line no-control-regex -- matching the ESC that starts each sequence is the point
const SGR_SEQUENCE = /\u001B\[[\d;]*m/g
const EMOJI = /\p{Extended_Pictographic}/u
const MAX_COLUMNS = 80

const visibleLines = (card: string): string[] => card.replaceAll(SGR_SEQUENCE, "").split("\n")

describe("mediaTypeQuality", () => {
  it("treats a missing Accept header as accepting anything", () => {
    expect(mediaTypeQuality(undefined, "text/plain")).toBe(1)
    expect(mediaTypeQuality("", "text/html")).toBe(1)
  })

  it("uses the most specific matching range", () => {
    expect(mediaTypeQuality(FIREFOX_ACCEPT, "text/html")).toBe(1)
    expect(mediaTypeQuality(FIREFOX_ACCEPT, "text/plain")).toBe(0.8)
    expect(mediaTypeQuality("text/*;q=0.5, text/plain", "text/plain")).toBe(1)
    expect(mediaTypeQuality("text/*;q=0.5, text/plain", "text/html")).toBe(0.5)
  })

  it("returns zero for a type no range matches, or one refused with q=0", () => {
    expect(mediaTypeQuality("application/json", "text/plain")).toBe(0)
    expect(mediaTypeQuality("text/plain;q=0, */*", "text/plain")).toBe(0)
  })

  it("ignores case and whitespace, and clamps nonsense quality values", () => {
    expect(mediaTypeQuality(" Text/Plain ; Q=0.4 ", "text/plain")).toBe(0.4)
    expect(mediaTypeQuality("text/plain;q=banana", "text/plain")).toBe(1)
    expect(mediaTypeQuality("text/plain;q=7", "text/plain")).toBe(1)
  })
})

describe("isCommandLineUserAgent", () => {
  it.each([
    "curl/8.7.1",
    "Wget/1.21.4",
    "wget2/2.1.0",
    "HTTPie/3.2.4",
    "xh/0.22.2",
    "aria2/1.37.0",
    "fetch libfetch/2.0",
    "Mozilla/5.0 (Windows NT 10.0; Microsoft Windows 10.0.26100; en-GB) PowerShell/7.5.0",
  ])("recognises %s", (userAgent) => {
    expect(isCommandLineUserAgent(userAgent)).toBe(true)
  })

  it.each([
    CHROME_USER_AGENT,
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
    "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
    "Go-http-client/2.0",
    "node",
    "",
  ])("does not treat %j as a command-line client", (userAgent) => {
    expect(isCommandLineUserAgent(userAgent)).toBe(false)
  })

  it("does not match a tool name that only appears later in the string", () => {
    expect(isCommandLineUserAgent("SomeBot/1.0 (like curl/8.0)")).toBe(false)
  })

  it("handles a missing user agent", () => {
    expect(isCommandLineUserAgent(undefined)).toBe(false)
    expect(isCommandLineUserAgent(null)).toBe(false)
  })
})

describe("prefersTerminalCard", () => {
  it.each([
    ["curl defaults", "*/*", "curl/8.7.1", true],
    ["wget defaults", "*/*", "Wget/1.21.4", true],
    ["curl with no Accept header", undefined, "curl/8.7.1", true],
    ["curl with text/*", "text/*", "curl/8.7.1", true],
    ["HTTPie defaults", "*/*", "HTTPie/3.2.4", true],
    ["chrome", CHROME_ACCEPT, CHROME_USER_AGENT, false],
    ["firefox", FIREFOX_ACCEPT, CHROME_USER_AGENT, false],
    ["curl asking for html", "text/html", "curl/8.7.1", false],
    ["curl preferring html", "text/html, text/plain;q=0.5", "curl/8.7.1", false],
    ["a link unfurler sending */*", "*/*", "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)", false],
    ["no headers at all", undefined, undefined, false],
    ["curl refusing text/plain", "text/plain;q=0, */*", "curl/8.7.1", false],
    ["curl asking only for json", "application/json", "curl/8.7.1", false],
    // nuxt-ai-ready answers these with the page's markdown copy before the card is considered.
    ["curl asking for text/plain", "text/plain", "curl/8.7.1", false],
    ["curl preferring markdown", "text/markdown, */*;q=0.5", "curl/8.7.1", false],
    ["an agent asking for text/plain", "text/plain", "Go-http-client/2.0", false],
  ])("%s", (_label, accept, userAgent, expected) => {
    expect(prefersTerminalCard({ accept, userAgent })).toBe(expected)
  })

  it("leaves nuxt-ai-ready's own request for the page html alone, even when it carries curl's headers", () => {
    expect(prefersTerminalCard({ accept: "*/*", aiReadyInternal: "1", userAgent: "curl/8.7.1" })).toBe(false)
    expect(prefersTerminalCard({ accept: "*/*", aiReadyInternal: undefined, userAgent: "curl/8.7.1" })).toBe(true)
  })
})

describe("isTerminalCardRoute", () => {
  it("matches GET and HEAD on the root path", () => {
    expect(isTerminalCardRoute({ method: "GET", pathname: "/" })).toBe(true)
    expect(isTerminalCardRoute({ method: "HEAD", pathname: "/" })).toBe(true)
  })

  it("leaves every other path and method to the site", () => {
    expect(isTerminalCardRoute({ method: "GET", pathname: "/blog" })).toBe(false)
    expect(isTerminalCardRoute({ method: "GET", pathname: "/index.html" })).toBe(false)
    expect(isTerminalCardRoute({ method: "POST", pathname: "/" })).toBe(false)
  })
})

describe("mergeVary", () => {
  it("adds the card's headers to an existing Vary without repeating any", () => {
    expect(mergeVary("Accept", TERMINAL_CARD_VARY)).toBe("Accept, User-Agent")
    expect(mergeVary("accept-encoding, ACCEPT", TERMINAL_CARD_VARY)).toBe("accept-encoding, ACCEPT, User-Agent")
    expect(mergeVary(["Accept", "Origin"], TERMINAL_CARD_VARY)).toBe("Accept, Origin, User-Agent")
  })

  it("starts from nothing when there is no Vary yet", () => {
    expect(mergeVary(undefined, TERMINAL_CARD_VARY)).toBe("Accept, User-Agent")
    expect(mergeVary("", TERMINAL_CARD_VARY)).toBe("Accept, User-Agent")
  })

  it("keeps a wildcard Vary as it is", () => {
    expect(mergeVary("*", TERMINAL_CARD_VARY)).toBe("*")
  })
})

describe("nearestAnsi256", () => {
  it.each([
    ["#ff71ce", 206],
    ["#01cdfe", 45],
    ["#b967ff", 135],
    ["#8b7aa8", 103],
    ["#000000", 16],
    ["#ffffff", 231],
    ["#808080", 244],
  ])("maps %s to %i", (hex, expected) => {
    expect(nearestAnsi256(hex)).toBe(expected)
  })

  it("rejects something that is not a six-digit hex colour", () => {
    expect(() => nearestAnsi256("hotpink")).toThrow(Error)
  })
})

describe("renderTerminalCard", () => {
  const card = renderTerminalCard()

  it("uses only SGR escape sequences, so it never moves the cursor", () => {
    expect(card.replaceAll(SGR_SEQUENCE, "")).not.toContain("\u001B")
  })

  it("fits an 80-column terminal", () => {
    for (const line of visibleLines(card)) {
      expect([...line].length, line).toBeLessThanOrEqual(MAX_COLUMNS)
    }
  })

  it("has no trailing whitespace on any line", () => {
    for (const line of visibleLines(card)) {
      expect(line).toBe(line.trimEnd())
    }
  })

  it("resets styling and ends with a newline", () => {
    expect(card.endsWith("\u001B[0m\n")).toBe(true)
  })

  it("contains no emoji", () => {
    expect(card).not.toMatch(EMOJI)
  })

  it("prints every link in full", () => {
    const plain = visibleLines(card).join("\n")
    for (const link of TERMINAL_CARD_LINKS) {
      expect(plain).toContain(link.value)
    }
    expect(plain).toContain("https://syn.horse")
    expect(plain).toContain("they/them")
  })

  it("renders the same card every time", () => {
    expect(renderTerminalCard()).toBe(card)
  })
})
