// A TOML config read by its lines, as Deck reads Codex's config.toml
// without parsing it whole, in install and in the host scan: where each
// line's strings and brackets are, so a header or a key is told from text
// inside a value.

// The quote a TOML string opens with at i in a line, if one opens there.
const quoteAt = (line: string, i: number) => ['"""', "'''", '"', "'"].find(quote => line.startsWith(quote, i))

// Where a string opened with `quote` ends in a line, read from i: just past
// its closing quote, or -1 when the line ends first. A basic string's
// backslash escapes the character after it; a multi-line one's closing
// quote may follow up to two quotes more, its content.
const stringEnd = (line: string, i: number, quote: string) => {
  while (i < line.length) {
    if (quote[0] === '"' && line[i] === '\\') {
      i += 2
    } else if (line.startsWith(quote, i)) {
      i += quote.length
      while (quote.length === 3 && line[i] === quote[0]) {
        i++
      }
      return i
    } else {
      i++
    }
  }

  return -1
}

// How a config's values run over its lines: the lines, by index, that start
// inside a value, in a multi-line string or in an array or an inline table
// not closed yet, which are part of that value, however they look, never a
// header, a key or a comment; each bracket and comma outside strings and
// comments, by line, where it is in its line and how deep in brackets it
// leaves the value; and
// whether a value is still open at the end. Each line is read from where the
// last left off, its strings and comments skipped, the brackets in them not
// counted; a bracket closing none leaves the depth at 0. A header's own
// brackets close on its line.
export const scan = (lines: string[]) => {
  const inside = new Set<number>()
  const marks: { at: number; mark: string; depth: number }[][] = lines.map(() => [])
  let open: string | undefined
  let depth = 0
  lines.forEach((line, n) => {
    let i = 0
    if (open !== undefined || depth > 0) {
      inside.add(n)
    }
    if (open !== undefined) {
      i = stringEnd(line, 0, open)
      if (i === -1) {
        return
      }
      open = undefined
    }
    while (i < line.length && line[i] !== '#') {
      const quote = quoteAt(line, i)
      if (quote === undefined) {
        if (line[i] === '[' || line[i] === '{') {
          depth++
        } else if ((line[i] === ']' || line[i] === '}') && depth > 0) {
          depth--
        }
        if ('[]{},'.includes(line[i]!)) {
          marks[n]!.push({ at: i, mark: line[i]!, depth })
        }
        i++
        continue
      }
      i = stringEnd(line, i + quote.length, quote)
      if (i === -1) {
        open = quote.length === 3 ? quote : undefined
        break
      }
    }
  })

  return { inside, marks, isOpen: open !== undefined || depth > 0 }
}

// The dotted key a line starts with, each part unquoted, and the text after
// it; undefined when the line starts with no key.
export const keyAt = (text: string) => {
  const parts: string[] = []
  let rest = text
  for (;;) {
    const part = rest.match(/^\s*(?:([A-Za-z0-9_-]+)|"((?:[^"\\]|\\.)*)"|'([^']*)')\s*/)
    if (part === null) {
      return undefined
    }
    // A TOML basic string is a JSON string but for its escapes \UXXXXXXXX
    // and, since TOML 1.1, \xHH, written here as the JSON escape of that
    // character.
    let basic = part[2]
    try {
      basic =
        basic === undefined
          ? undefined
          : JSON.parse(
              `"${basic.replace(/\\(?:U([0-9A-Fa-f]{8})|x([0-9A-Fa-f]{2})|.)/g, (escape, long, short) =>
                long === undefined && short === undefined
                  ? escape
                  : JSON.stringify(String.fromCodePoint(parseInt(long ?? short, 16))).slice(1, -1),
              )}"`,
            )
    } catch {}
    parts.push(part[1] ?? basic ?? part[3]!)
    rest = rest.slice(part[0].length)
    if (!rest.startsWith('.')) {
      return { parts, rest }
    }
    rest = rest.slice(1)
  }
}
