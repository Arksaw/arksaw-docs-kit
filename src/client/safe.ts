// Making text from the site safe to print and to paste. A project's authors control titles,
// paths, snippets, page sources and error messages; none of it may drive the terminal
// (escape sequences, OSC 52 clipboard writes, OSC 8 links, cursor movement, CR and BS overprint),
// reorder what the reader sees (bidi controls), carry text a reader cannot see (tag characters,
// zero-width characters, variation selectors) or become shell syntax.

/** Bidi controls: ALM, LRM, RLM, LRE..RLO, LRI..PDI. */
const BIDI = '\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069';

/** Invisible in any text: zero-width space, non-joiner, joiner, word joiner, BOM, tag characters. */
const HIDDEN = '\\u200b-\\u200d\\u2060\\ufeff\\u{e0000}-\\u{e007f}';

/** Invisible, and dropped from one-line values only: soft hyphen and variation selectors. */
const HIDDEN_IN_LINES = '\\u00ad\\ufe00-\\ufe0f\\u{e0100}-\\u{e01ef}';

/** One-line values: every C0 (newline and tab included), DEL, C1, line separators and bidi controls. */
const LINE_SPACE = new RegExp(`[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029${BIDI}]`, 'gu');
// eslint-disable-next-line no-misleading-character-class -- joiners and selectors are listed one by one, on purpose
const LINE_DROP = new RegExp(`[${HIDDEN}${HIDDEN_IN_LINES}]`, 'gu');

/** Bodies (page and update sources, Mermaid): the same, except newline and tab, and all removed. */
const BODY_DROP = new RegExp(`[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f${BIDI}${HIDDEN}]`, 'gu');

/** Escaped in JSON output beyond what JSON.stringify escapes. */
// eslint-disable-next-line no-misleading-character-class -- as above
const JSON_UNSAFE = new RegExp(`[\\u007f-\\u009f\\u2028\\u2029${BIDI}${HIDDEN}${HIDDEN_IN_LINES}]`, 'gu');

/** Fields whose value is a multi-line body. */
const BODY_FIELDS = new Set(['markdown', 'content']);

/** A one-line value: control characters become spaces, invisible ones are removed. */
export function cleanLine(text: string): string {
  return text.replace(LINE_DROP, '').replace(LINE_SPACE, ' ');
}

/** A body: newline and tab kept, other control, bidi, zero-width and tag characters removed (CRLF becomes LF). */
export function cleanBody(text: string): string {
  return text.replace(BODY_DROP, '');
}

/** A copy of a response with every string made safe: bodies by cleanBody, the rest by cleanLine. */
export function deepClean<T>(value: T, key = ''): T {
  if (typeof value === 'string') return (BODY_FIELDS.has(key) ? cleanBody(value) : cleanLine(value)) as T;
  if (Array.isArray(value)) return value.map((v) => deepClean(v, key)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = deepClean(v, k);
    return out as T;
  }
  return value;
}

/**
 * The last filter before the terminal: newline and tab pass; other C0, DEL, C1 and bidi controls
 * become spaces; zero-width and tag characters go; ESC passes only as the bold and dim sequences
 * the commands write when colour is on.
 */
export function cleanOutput(text: string, color: boolean): string {
  const hidden = new RegExp(`[${HIDDEN}]`, 'gu');
  const unsafe = new RegExp(`[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f${BIDI}]`, 'g');
  const out = text.replace(hidden, '');
  if (!color) return out.replace(unsafe, ' ');
  return out.replace(unsafe, (c, offset: number) => (c === '\x1b' && /^\x1b\[(?:1|2|22)m/.test(out.slice(offset, offset + 5)) ? c : ' '));
}

/** JSON, two-space indented, with C1, line separators, bidi and invisible characters escaped as \uXXXX too. */
export function jsonText(value: unknown): string {
  const text = JSON.stringify(value, null, 2) ?? 'null';
  const escape = (c: string) => [...Array(c.length).keys()].map((i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`).join('');
  return `${text.replace(JSON_UNSAFE, escape)}\n`;
}

/** Characters left as a bare word: literal, unexpanded and one word in sh, bash, zsh, fish and PowerShell. */
const BARE = /^[A-Za-z0-9._/:+][A-Za-z0-9._/:=+-]*$/;

/**
 * Characters that are not literal inside single quotes in every one of those shells: the quote
 * itself (and PowerShell's typographic single quotes U+2018 to U+201B), and the backslash, which
 * escapes a quote or a backslash inside fish's single quotes. Everything else is literal there:
 * `$`, backticks, `"`, `;`, globs, `{}`, `~`, `!`, `#`, `%`, `@`, `,`, spaces.
 */
const NOT_QUOTABLE = /['\\\u2018-\u201b]|[\u0000-\u001f\u007f-\u009f]/;

/**
 * A word that every one of sh, bash, zsh, fish and PowerShell reads back as exactly `word`: bare
 * when it holds only letters, digits and ._/:=+- (and starts with none of = and -), else in single
 * quotes. Null when no such word exists (see NOT_QUOTABLE, and --%). cmd.exe is not covered: it has no
 * quoting that keeps every character literal.
 */
export function shellWord(word: string): string | null {
  if (BARE.test(word)) return word;
  // PowerShell drops the stop-parsing token --% even in quotes.
  if (NOT_QUOTABLE.test(word) || word === '--%') return null;
  return `'${word}'`;
}

/** A value in a listing: as shellWord prints it, else labelled as literal text that is not a shell word. */
export function shown(word: string): string {
  return shellWord(word) ?? `[literally: ${word}]`;
}
