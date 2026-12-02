import { isMap, isPair, isScalar, isSeq, LineCounter, parseDocument, type Document } from 'yaml';

export interface ParsedYaml {
  value: unknown;
  errors: { message: string; line?: number }[];
  /** 1-based line of a key (top level or dotted path), offset by the caller's line offset. */
  lineOf(path: string[]): number | undefined;
}

/**
 * Parse YAML with the core (YAML 1.2) schema, so dates stay strings, and keep enough position
 * information to report diagnostics by line. `firstLine` is the 1-based line of the text's first
 * line in its file.
 */
export function parseYaml(text: string, firstLine = 1): ParsedYaml {
  const lineCounter = new LineCounter();
  let doc: Document.Parsed;
  try {
    // Duplicate keys are found below in one linear pass; the parser's own check is quadratic.
    doc = parseDocument(text, { lineCounter, schema: 'core', prettyErrors: false, uniqueKeys: false });
  } catch (err) {
    return { value: undefined, errors: [{ message: String(err), line: firstLine }], lineOf: () => undefined };
  }
  const lineAt = (offset: number | undefined): number | undefined =>
    offset === undefined ? undefined : lineCounter.linePos(offset).line + firstLine - 1;

  const errors: { message: string; line?: number }[] = doc.errors.map((e) => ({
    message: e.message.split('\n')[0] ?? e.message,
    line: lineAt(e.pos?.[0]),
  }));
  if (!errors.length) errors.push(...duplicateKeys(doc, lineAt));

  const indexes = new WeakMap<object, Map<string, { key: unknown; value: unknown }>>();
  return {
    value: errors.length ? undefined : doc.toJS({ maxAliasCount: 50 }),
    errors,
    lineOf(path) {
      let node: unknown = doc.contents;
      let line: number | undefined;
      for (const key of path) {
        if (!isMap(node)) return line;
        // Each mapping is indexed once, on first use, so a lookup per key stays constant time
        // however many keys the file has (one diagnostic per unknown key is common).
        let index = indexes.get(node);
        if (!index) {
          index = new Map();
          for (const p of node.items) if (isPair(p) && isScalar(p.key) && !index.has(String(p.key.value))) index.set(String(p.key.value), p);
          indexes.set(node, index);
        }
        const pair = index.get(key);
        if (!pair) return line;
        line = lineAt(isScalar(pair.key) ? pair.key.range?.[0] : undefined) ?? line;
        node = pair.value;
      }
      return line;
    },
  };
}

/** Split leading `---` front matter from a Markdown file. Lines are 1-based. */
export function splitFrontMatter(source: string): {
  yaml: string | null;
  yamlFirstLine: number;
  body: string;
  /** Number of lines before the body starts. */
  bodyOffset: number;
  unterminated: boolean;
} {
  const text = source.replace(/^\uFEFF/, '');
  const m = /^---[ \t]*\r?\n/.exec(text);
  if (!m) return { yaml: null, yamlFirstLine: 0, body: text, bodyOffset: 0, unterminated: false };
  const rest = text.slice(m[0].length);
  const end = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!end) return { yaml: null, yamlFirstLine: 0, body: text, bodyOffset: 0, unterminated: true };
  const yaml = rest.slice(0, end.index);
  const consumed = m[0] + yaml + end[0];
  const bodyOffset = consumed.split('\n').length - 1;
  return { yaml, yamlFirstLine: 2, body: text.slice(consumed.length), bodyOffset, unterminated: false };
}

/** Keys given twice in one mapping (at most 20 reported), in one pass over the document. */
function duplicateKeys(doc: Document.Parsed, lineAt: (offset: number | undefined) => number | undefined): { message: string; line?: number }[] {
  const found: { message: string; line?: number }[] = [];
  const stack: unknown[] = [doc.contents];
  while (stack.length && found.length < 20) {
    const node = stack.pop();
    if (isMap(node)) {
      const seen = new Set<string>();
      for (const pair of node.items) {
        if (isScalar(pair.key)) {
          const key = String(pair.key.value);
          if (seen.has(key) && found.length < 20) found.push({ message: `Map keys must be unique; "${key.slice(0, 80)}" is repeated`, line: lineAt(pair.key.range?.[0]) });
          seen.add(key);
        }
        stack.push(pair.value);
      }
    } else if (isSeq(node)) {
      for (const item of node.items) stack.push(item);
    }
  }
  return found;
}
