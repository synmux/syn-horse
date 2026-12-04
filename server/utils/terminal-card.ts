/**
 * The card that `curl syn.horse` prints instead of the site: syn's contact details as
 * ANSI-coloured plain text, after `curl ysap.sh`. The details are the ones `npx @synmux/npm`
 * prints, restyled to the site's voice (lowercase, no emoji) and palette.
 *
 * Deciding who gets the card takes both headers. curl, wget and friends send `Accept: *\/*`, but
 * so do link unfurlers, uptime monitors and `rel="me"` verifiers, which need the HTML, so Accept
 * alone cannot pick out a terminal. It can rule one out, though: a client that ranks html, plain
 * text or markdown above the others has said what it wants. Browsers name `text/html` and get the
 * site. Clients that name `text/plain` or `text/markdown` are mostly agents, and nuxt-ai-ready
 * (part of @nuxtjs/seo) answers them before this runs, redirecting to the page's markdown copy at
 * `/index.md`. The card goes only to what is left: a neutral Accept (`*\/*`, `text/*` or none)
 * from a known command-line user agent.
 */

// ---------------------------------------------------------------------------------------------
// content negotiation
// ---------------------------------------------------------------------------------------------

interface MediaRange {
  readonly quality: number
  readonly subtype: string
  readonly type: string
}

const WILDCARD = "*"
const MAX_QUALITY = 1

// How closely an Accept range matches a media type. Higher wins; a miss is -1.
const EXACT_MATCH = 2
const SUBTYPE_WILDCARD_MATCH = 1
const FULL_WILDCARD_MATCH = 0
const NO_MATCH = -1

/** Command-line HTTP clients whose output lands in a terminal. Anchored, so bots that mention curl further in don't match. */
const COMMAND_LINE_USER_AGENT = /^(?:curl|wget2?|httpie|xh|aria2)\/|^fetch libfetch\/|\bpowershell\//i

const TERMINAL_CARD_PATH = "/"
const TERMINAL_CARD_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"])

/** A `q` parameter as a number between 0 and 1. A value that does not parse counts as 1. */
const parseQuality = (value: string): number => {
  const quality = Number.parseFloat(value)
  if (Number.isNaN(quality)) {
    return MAX_QUALITY
  }
  return Math.min(Math.max(quality, 0), MAX_QUALITY)
}

const parseAcceptHeader = (accept: string): MediaRange[] => {
  const ranges: MediaRange[] = []
  for (const entry of accept.split(",")) {
    const [mediaType = "", ...parameters] = entry.split(";")
    const [type, subtype] = mediaType.trim().toLowerCase().split("/")
    if (!type || !subtype) {
      continue
    }
    let quality = MAX_QUALITY
    for (const parameter of parameters) {
      const [name = "", value = ""] = parameter.split("=")
      if (name.trim().toLowerCase() === "q") {
        quality = parseQuality(value.trim())
      }
    }
    ranges.push({ quality, subtype, type })
  }
  return ranges
}

const rangeSpecificity = (range: MediaRange, type: string, subtype: string): number => {
  if (range.type === type && range.subtype === subtype) {
    return EXACT_MATCH
  }
  if (range.type === type && range.subtype === WILDCARD) {
    return SUBTYPE_WILDCARD_MATCH
  }
  if (range.type === WILDCARD && range.subtype === WILDCARD) {
    return FULL_WILDCARD_MATCH
  }
  return NO_MATCH
}

/**
 * How much an Accept header wants `mediaType`, from 0 (refused) to 1, taken from the most
 * specific range that matches it. A missing or empty header accepts anything (RFC 9110 §12.5.1).
 */
export const mediaTypeQuality = (accept: string | null | undefined, mediaType: string): number => {
  const header = accept?.trim()
  if (!header) {
    return MAX_QUALITY
  }
  const [type = "", subtype = ""] = mediaType.toLowerCase().split("/")
  let bestSpecificity = NO_MATCH
  let bestQuality = 0
  for (const range of parseAcceptHeader(header)) {
    const specificity = rangeSpecificity(range, type, subtype)
    if (specificity > bestSpecificity) {
      bestSpecificity = specificity
      bestQuality = range.quality
    }
  }
  return bestQuality
}

/** Whether a user agent belongs to a command-line HTTP client such as curl or wget. */
export const isCommandLineUserAgent = (userAgent: string | null | undefined): boolean =>
  COMMAND_LINE_USER_AGENT.test(userAgent ?? "")

/**
 * Set by nuxt-ai-ready on the requests it makes to this site for a page's HTML, which it turns
 * into the page's markdown copy (`/index.md`). Those requests carry the caller's own headers, so
 * when curl asks for `/index.md` the inner request for `/` looks like curl too. It must get the
 * HTML, or the markdown copy comes back as a 404.
 */
export const AI_READY_INTERNAL_HEADER = "x-ai-ready-internal"

/** Whether a client would rather have the terminal card than the HTML page. */
export const prefersTerminalCard = ({
  accept,
  aiReadyInternal,
  userAgent,
}: {
  accept: string | null | undefined
  aiReadyInternal?: string | null | undefined
  userAgent: string | null | undefined
}): boolean => {
  if (aiReadyInternal) {
    return false
  }
  const htmlQuality = mediaTypeQuality(accept, "text/html")
  const acceptIsNeutral =
    htmlQuality > 0 &&
    mediaTypeQuality(accept, "text/plain") === htmlQuality &&
    mediaTypeQuality(accept, "text/markdown") === htmlQuality
  return acceptIsNeutral && isCommandLineUserAgent(userAgent)
}

/** The request headers the answer for `/` depends on, for its `Vary` header. */
export const TERMINAL_CARD_VARY = ["Accept", "User-Agent"] as const

/**
 * Adds header names to a `Vary` value, keeping each once (names compare case-insensitively).
 * nuxt-ai-ready has usually set `Vary: Accept` already, and appending would repeat it.
 */
export const mergeVary = (
  existing: string | number | readonly string[] | undefined,
  additions: readonly string[],
): string => {
  const existingNames = existing === undefined ? [] : [existing].flat().join(",").split(",")
  const names: string[] = []
  const seen = new Set<string>()
  for (const name of [...existingNames, ...additions]) {
    const trimmed = name.trim()
    if (trimmed === WILDCARD) {
      return WILDCARD
    }
    const key = trimmed.toLowerCase()
    if (trimmed.length > 0 && !seen.has(key)) {
      seen.add(key)
      names.push(trimmed)
    }
  }
  return names.join(", ")
}

/** Whether a request is for the one route that can answer with the terminal card. */
export const isTerminalCardRoute = ({ method, pathname }: { method: string; pathname: string }): boolean =>
  pathname === TERMINAL_CARD_PATH && TERMINAL_CARD_METHODS.has(method.toUpperCase())

// ---------------------------------------------------------------------------------------------
// colour
// ---------------------------------------------------------------------------------------------

type Rgb = readonly [red: number, green: number, blue: number]

const HEX_COLOUR = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i
const HEX_RADIX = 16

// xterm's 256-colour palette: 16-231 are a 6×6×6 cube over these channel levels, 232-255 a grey
// ramp from 8 to 238 in steps of 10. 0-15 are left out, because terminal themes redefine them.
const CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const
const CUBE_START = 16
const CUBE_SIDE = CUBE_LEVELS.length
const GREY_START = 232
const GREY_STEPS = 24
const GREY_FIRST_LEVEL = 8
const GREY_STEP = 10

const hexToRgb = (hex: string): Rgb => {
  const match = HEX_COLOUR.exec(hex)
  if (!match) {
    throw new Error(`expected a six-digit hex colour such as #ff71ce, got "${hex}"`)
  }
  const [, red = "", green = "", blue = ""] = match
  return [Number.parseInt(red, HEX_RADIX), Number.parseInt(green, HEX_RADIX), Number.parseInt(blue, HEX_RADIX)]
}

const buildAnsi256Palette = (): readonly { index: number; rgb: Rgb }[] => {
  const palette: { index: number; rgb: Rgb }[] = []
  for (const [redIndex, red] of CUBE_LEVELS.entries()) {
    for (const [greenIndex, green] of CUBE_LEVELS.entries()) {
      for (const [blueIndex, blue] of CUBE_LEVELS.entries()) {
        const index = CUBE_START + redIndex * CUBE_SIDE * CUBE_SIDE + greenIndex * CUBE_SIDE + blueIndex
        palette.push({ index, rgb: [red, green, blue] })
      }
    }
  }
  for (let step = 0; step < GREY_STEPS; step += 1) {
    const level = GREY_FIRST_LEVEL + step * GREY_STEP
    palette.push({ index: GREY_START + step, rgb: [level, level, level] })
  }
  return palette
}

const ANSI_256_PALETTE = buildAnsi256Palette()

const squaredDistance = ([fromRed, fromGreen, fromBlue]: Rgb, [toRed, toGreen, toBlue]: Rgb): number =>
  (fromRed - toRed) ** 2 + (fromGreen - toGreen) ** 2 + (fromBlue - toBlue) ** 2

const nearestAnsi256ToRgb = (rgb: Rgb): number => {
  let nearestIndex = CUBE_START
  let nearestDistance = Number.POSITIVE_INFINITY
  for (const candidate of ANSI_256_PALETTE) {
    const distance = squaredDistance(rgb, candidate.rgb)
    if (distance < nearestDistance) {
      nearestIndex = candidate.index
      nearestDistance = distance
    }
  }
  return nearestIndex
}

/**
 * The xterm 256-colour index closest to a hex colour. The card uses 256 colours rather than
 * 24-bit, which some terminals still lack (Terminal.app before macOS 26, for one).
 */
export const nearestAnsi256 = (hex: string): number => nearestAnsi256ToRgb(hexToRgb(hex))

const mixRgb = ([fromRed, fromGreen, fromBlue]: Rgb, [toRed, toGreen, toBlue]: Rgb, fraction: number): Rgb => [
  Math.round(fromRed + (toRed - fromRed) * fraction),
  Math.round(fromGreen + (toGreen - fromGreen) * fraction),
  Math.round(fromBlue + (toBlue - fromBlue) * fraction),
]

/** One 256-colour index per column, blending evenly through `stops` from first column to last. */
const gradientColours = (width: number, stops: readonly Rgb[]): number[] => {
  const [firstStop] = stops
  if (!firstStop) {
    throw new Error("a gradient needs at least one colour stop")
  }
  const colours: number[] = []
  const segments = stops.length - 1
  for (let column = 0; column < width; column += 1) {
    const position = width > 1 ? (column / (width - 1)) * segments : 0
    const segment = Math.min(Math.floor(position), Math.max(segments - 1, 0))
    const from = stops[segment] ?? firstStop
    const to = stops[segment + 1] ?? from
    colours.push(nearestAnsi256ToRgb(mixRgb(from, to, position - segment)))
  }
  return colours
}

// The synhorse theme tokens in app/assets/css/main.css.
const THEME = {
  cool: "#01cdfe",
  hot: "#ff71ce",
  lilac: "#b967ff",
  muted: "#8b7aa8", // --color-paper-3
  ok: "#62ffaa",
} as const

const HOT = nearestAnsi256(THEME.hot)
const COOL = nearestAnsi256(THEME.cool)
const LILAC = nearestAnsi256(THEME.lilac)
const MUTED = nearestAnsi256(THEME.muted)
const OK = nearestAnsi256(THEME.ok)
const BRAND_GRADIENT: readonly Rgb[] = [hexToRgb(THEME.hot), hexToRgb(THEME.lilac), hexToRgb(THEME.cool)]

// ---------------------------------------------------------------------------------------------
// text with SGR styling
// ---------------------------------------------------------------------------------------------

const CONTROL_SEQUENCE = "\u001B["
const RESET = `${CONTROL_SEQUENCE}0m`
const BOLD = 1
const ITALIC = 3
const FOREGROUND_256 = [38, 5] as const

/** A run of text and the SGR codes that style it. Plain text in the terminal's own colour has no codes. */
interface Span {
  readonly codes: readonly number[]
  readonly text: string
}

type Line = readonly Span[]

const plain = (text: string): Span => ({ codes: [], text })
const coloured = (text: string, colour: number, ...extraCodes: number[]): Span => ({
  codes: [...extraCodes, ...FOREGROUND_256, colour],
  text,
})

/** Columns a string fills. Everything on the card is one column wide, so code points will do. */
const columns = (text: string): number => [...text].length

const lineWidth = (line: Line): number => line.reduce((total, span) => total + columns(span.text), 0)

/** Pads a line with spaces to `width` columns. */
const padLine = (line: Line, width: number): Line => {
  const padding = width - lineWidth(line)
  return padding > 0 ? [...line, plain(" ".repeat(padding))] : line
}

/** Colours each visible character by the brand gradient, running from the first column to the last. */
const gradientLine = (text: string): Line => {
  const characters = [...text]
  const colours = gradientColours(characters.length, BRAND_GRADIENT)
  const spans: Span[] = []
  let runText = ""
  let runColour: number | undefined
  const flush = () => {
    if (runText.length > 0) {
      spans.push(runColour === undefined ? plain(runText) : coloured(runText, runColour))
    }
    runText = ""
  }
  for (const [column, character] of characters.entries()) {
    const colour = character === " " ? undefined : colours[column]
    if (colour !== runColour) {
      flush()
      runColour = colour
    }
    runText += character
  }
  flush()
  return spans
}

/** Renders a line, dropping trailing spaces so nothing invisible hangs off the end. */
const renderLine = (line: Line): string => {
  const spans = [...line]
  let last = spans.at(-1)
  while (last && last.codes.length === 0 && last.text.trimEnd() !== last.text) {
    const trimmed = last.text.trimEnd()
    spans.pop()
    if (trimmed.length > 0) {
      spans.push(plain(trimmed))
      break
    }
    last = spans.at(-1)
  }
  return spans
    .map((span) =>
      span.codes.length === 0 ? span.text : `${CONTROL_SEQUENCE}${span.codes.join(";")}m${span.text}${RESET}`,
    )
    .join("")
}

// ---------------------------------------------------------------------------------------------
// the wordmark
// ---------------------------------------------------------------------------------------------

// "syn.horse" as a pixel font: `#` is lit. Rows 0-1 hold ascenders, 2-6 the x-height and 7-8
// descenders. Each pair of rows becomes one line of half blocks, so every pixel comes out square.
const WORDMARK_TEXT = "syn.horse"
const WORDMARK_GLYPHS: Readonly<Record<string, readonly string[]>> = {
  ".": ["..", "..", "..", "..", "..", "##", "##", "..", ".."],
  e: ["....", "....", ".##.", "#..#", "####", "#...", ".###", "....", "...."],
  h: ["#...", "#...", "###.", "#..#", "#..#", "#..#", "#..#", "....", "...."],
  n: ["....", "....", "###.", "#..#", "#..#", "#..#", "#..#", "....", "...."],
  o: ["....", "....", ".##.", "#..#", "#..#", "#..#", ".##.", "....", "...."],
  r: ["....", "....", "#.##", "##..", "#...", "#...", "#...", "....", "...."],
  s: ["....", "....", ".###", "#...", ".##.", "...#", "###.", "....", "...."],
  y: ["....", "....", "#..#", "#..#", "#..#", "#..#", ".###", "...#", "###."],
}
const GLYPH_HEIGHT = 9
const LIT_PIXEL = "#"

const halfBlock = (top: boolean, bottom: boolean): string => {
  if (top && bottom) {
    return "█"
  }
  if (top) {
    return "▀"
  }
  return bottom ? "▄" : " "
}

/** The wordmark as rows of half-block characters, every row the same width. */
const wordmarkText = (): string[] => {
  const pixelRows: string[] = []
  for (let row = 0; row < GLYPH_HEIGHT; row += 1) {
    const glyphRows = [...WORDMARK_TEXT].map((letter) => {
      const glyph = WORDMARK_GLYPHS[letter]
      if (glyph?.length !== GLYPH_HEIGHT) {
        throw new Error(`the wordmark has no ${GLYPH_HEIGHT}-row glyph for "${letter}"`)
      }
      return glyph[row] ?? ""
    })
    pixelRows.push(glyphRows.join("."))
  }
  const textRows: string[] = []
  for (let row = 0; row < pixelRows.length; row += 2) {
    const top = pixelRows[row] ?? ""
    const bottom = pixelRows[row + 1] ?? ""
    textRows.push(
      [...top].map((pixel, column) => halfBlock(pixel === LIT_PIXEL, bottom[column] === LIT_PIXEL)).join(""),
    )
  }
  return textRows
}

// ---------------------------------------------------------------------------------------------
// the card
// ---------------------------------------------------------------------------------------------

export interface TerminalCardRow {
  readonly label: string
  readonly tone: "link" | "pronouns" | "aside"
  readonly value: string
}

const ABOUT_ROWS: readonly TerminalCardRow[] = [
  { label: "web", tone: "link", value: "https://syn.horse" },
  { label: "cv", tone: "link", value: "https://public.syn.horse/files/cv.pdf" },
  { label: "pronouns", tone: "pronouns", value: "they/them" },
]

const SOCIAL_ROWS: readonly TerminalCardRow[] = [
  { label: "bluesky", tone: "link", value: "https://bsky.app/profile/syn.horse" },
  { label: "facebook", tone: "link", value: "https://facebook.com/synmux" },
  { label: "github", tone: "link", value: "https://github.com/synmux" },
  { label: "instagram", tone: "link", value: "https://instagram.com/synmux" },
  { label: "linkedin", tone: "link", value: "https://linkedin.com/in/dcwilliams" },
  { label: "mastodon", tone: "link", value: "https://basilisk.gallery/@syn" },
  { label: "threads", tone: "link", value: "https://threads.com/@synmux" },
  { label: "youtube", tone: "link", value: "https://youtube.com/@synmux" },
  { label: "twitter", tone: "aside", value: "not any more." },
]

/** Every link the card prints. */
export const TERMINAL_CARD_LINKS: readonly TerminalCardRow[] = [...ABOUT_ROWS, ...SOCIAL_ROWS].filter(
  (row) => row.tone === "link",
)

/**
 * Other plain-text paths the site serves, listed at the foot of the card. They spell out
 * `https://` because Cloudflare redirects plain http to https before the Worker runs, and curl
 * does not follow redirects unless told to.
 */
const LEGEND_ROWS = [
  { path: "", description: "this card" },
  { path: "/ssh", description: "my public ssh keys" },
  { path: "/gpg", description: "my public gpg keys" },
  { path: "/sudo", description: "a sudoers line, if you wish to give me root" },
] as const

const NAME = "syn"
const TAGLINE = ["weapons-grade devops engineer,", "developer, and tinkerer."] as const
const SIGN_OFF = "everything else lives at https://syn.horse. bring a browser."

const INDENT = "  "
const WORDMARK_GAP = 4
const CARD_WIDTH = 76
const LABEL_WIDTH = 11
const LEGEND_COMMAND_WIDTH = 29
const SITE_URL = "https://syn.horse"

const toneSpan = (row: TerminalCardRow): Span => {
  switch (row.tone) {
    case "link": {
      return coloured(row.value, COOL)
    }
    case "pronouns": {
      return coloured(row.value, LILAC)
    }
    case "aside": {
      return coloured(row.value, MUTED, ITALIC)
    }
  }
}

const headerLines = (): Line[] => {
  const wordmark = wordmarkText()
  const wordmarkWidth = Math.max(...wordmark.map(columns))
  const beside: readonly Line[] = [[], [coloured(NAME, HOT, BOLD)], [plain(TAGLINE[0])], [plain(TAGLINE[1])], []]
  return wordmark.map((row, rowIndex) => [
    ...padLine(gradientLine(row), wordmarkWidth + WORDMARK_GAP),
    ...(beside[rowIndex] ?? []),
  ])
}

const boxLines = (title: string, rows: readonly TerminalCardRow[]): Line[] => {
  const topFill = CARD_WIDTH - columns(title) - 5
  const lines: Line[] = [
    [coloured("┌─ ", MUTED), coloured(title, HOT, BOLD), coloured(` ${"─".repeat(topFill)}┐`, MUTED)],
  ]
  for (const row of rows) {
    const content: Line = [coloured(row.label.padEnd(LABEL_WIDTH), MUTED), toneSpan(row)]
    const padding = CARD_WIDTH - 4 - lineWidth(content)
    if (padding < 0) {
      throw new Error(`"${row.value}" is too long for the ${CARD_WIDTH}-column card`)
    }
    lines.push([coloured("│ ", MUTED), ...content, plain(" ".repeat(padding)), coloured(" │", MUTED)])
  }
  lines.push([coloured(`└${"─".repeat(CARD_WIDTH - 2)}┘`, MUTED)])
  return lines
}

const legendLines = (): Line[] =>
  LEGEND_ROWS.map(({ path, description }) => [
    coloured("$ ", MUTED),
    coloured("curl", OK),
    plain(` ${SITE_URL}${path}`.padEnd(LEGEND_COMMAND_WIDTH - "curl".length)),
    coloured(description, MUTED, ITALIC),
  ])

/** The whole card: ANSI-coloured, at most 80 columns wide, ending in a reset and a newline. */
export const renderTerminalCard = (): string => {
  const lines: Line[] = [
    [],
    ...headerLines(),
    gradientLine("▀".repeat(CARD_WIDTH)),
    [],
    ...boxLines("about", ABOUT_ROWS),
    ...boxLines("socials", SOCIAL_ROWS),
    [],
    ...legendLines(),
    [],
    [coloured(SIGN_OFF, MUTED, ITALIC)],
    [],
  ]
  const rendered = lines.map((line) => {
    const body = renderLine(line)
    return body.length === 0 ? "" : `${INDENT}${body}`
  })
  return `${rendered.join("\n")}${RESET}\n`
}
