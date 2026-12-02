// Making text from the site safe to print and to paste. A project's authors control titles,
// paths, snippets, page sources and error messages; none of it may drive the terminal
// (escape sequences, OSC 52 clipboard writes, OSC 8 links, cursor movement, CR and BS overprint)
// or reorder what the reader sees (bidi controls), and none of it may become shell syntax.

/** Bidi controls: ALM, LRM, RLM, LRE..RLO, LRI..PDI. */
const BIDI = '\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069';

/** One-line values: every C0 (newline and tab included), DEL, C1, line separators and bidi controls. */
const LINE_UNSAFE = new RegExp(`[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029${BIDI}]`, 'g');

/** Bodies (page and update sources, Mermaid): the same, except newline and tab. */
const BODY_UNSAFE = new RegExp(`[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f${BIDI}]`, 'g');

/** Escaped in JSON output beyond what JSON.stringify escapes. */
const JSON_UNSAFE = new RegExp(`[\\u007f-\\u009f\\u2028\\u2029${BIDI}]`, 'g');

/** Fields whose value is a multi-line body. */
const BODY_FIELDS = new Set(['markdown', 'content']);

/** A one-line value: unsafe characters become spaces. */
export function cleanLine(text: string): string {
  return text.replace(LINE_UNSAFE, ' ');
}

/** A body: newline and tab kept, other unsafe characters removed (CRLF becomes LF). */
export function cleanBody(text: string): string {
  return text.replace(BODY_UNSAFE, '');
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
 * The last filter before the terminal: newline and tab pass, other C0, DEL, C1 and bidi controls
 * become spaces, and ESC passes only as the bold and dim sequences the commands write when colour
 * is on.
 */
export function cleanOutput(text: string, color: boolean): string {
  const unsafe = new RegExp(`[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f${BIDI}]`, 'g');
  if (!color) return text.replace(unsafe, ' ');
  return text.replace(unsafe, (c, offset: number) => (c === '\x1b' && /^\x1b\[(?:1|2|22)m/.test(text.slice(offset, offset + 5)) ? c : ' '));
}

/** JSON, two-space indented, with C1, line separators and bidi controls escaped as \uXXXX too. */
export function jsonText(value: unknown): string {
  const text = JSON.stringify(value, null, 2) ?? 'null';
  return `${text.replace(JSON_UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;
}

/**
 * A word for a POSIX shell: as is when it holds only letters, digits and @%+=:,./_- and does not
 * start with "-" or "=", else in single quotes. Control characters must be cleaned first.
 */
export function shellQuote(word: string): string {
  if (/^[A-Za-z0-9@%+:,./_][A-Za-z0-9@%+=:,./_-]*$/.test(word)) return word;
  return `'${word.replace(/'/g, `'\\''`)}'`;
}
