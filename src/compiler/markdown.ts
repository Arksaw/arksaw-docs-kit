// CommonMark with raw HTML disabled, plus tables, strikethrough, task lists, callouts and the
// directive syntax:
//
//   ::name{key="value" other="value"}      a leaf directive, alone on its line
//   :::name{key="value"}                   a container directive, closed by a line ":::"
//   ...Markdown...
//   :::
//
// Links, images and directives are resolved by the compiler, which stores the HTML for each in
// token.meta.html before rendering; the renderer rules here only emit it.

import MarkdownIt from 'markdown-it';
import { escapeHtml, slugify } from '../util';
import { highlightCode } from './highlight';

type Token = MarkdownIt.Token;
type StateBlock = MarkdownIt.StateBlock;

export interface DirectiveMeta {
  name: string;
  attrs: Record<string, string>;
  /** Syntax error in the attribute list, if any. */
  error?: string;
  container: boolean;
  /** Container directives: false when no closing ":::" was found. */
  closed?: boolean;
  /** Set by the compiler. */
  html?: string;
  htmlClose?: string;
}

export interface HeadingInfo {
  level: 2 | 3 | 4;
  id: string;
  text: string;
  /** 0-based line in the body. */
  line: number;
  /** Written by the compiler (an OpenAPI reference), not by the page: section schemas ignore it. */
  generated?: boolean;
}

const LEAF = /^::([a-zA-Z][\w-]*)[ \t]*(\{.*\})?[ \t]*$/;
const CONTAINER = /^:::([a-zA-Z][\w-]*)[ \t]*(\{.*\})?[ \t]*$/;
const CONTAINER_END = /^:::[ \t]*$/;

/** Parse `{key="value" key='value' key=value}`. */
export function parseDirectiveAttributes(source: string | undefined): { attrs: Record<string, string>; error?: string } {
  const attrs: Record<string, string> = {};
  if (!source) return { attrs };
  const inner = source.slice(1, -1);
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /\s/.test(inner[i]!)) i++;
    if (i >= inner.length) break;
    const key = /^[a-zA-Z][\w-]*/.exec(inner.slice(i));
    if (!key) return { attrs, error: `unexpected "${inner.slice(i, i + 12)}" in the attribute list` };
    i += key[0].length;
    if (inner[i] !== '=') {
      return { attrs, error: `attribute "${key[0]}" needs a value: ${key[0]}="..."` };
    }
    i++;
    let value = '';
    const quote = inner[i];
    if (quote === '"' || quote === "'") {
      i++;
      let closed = false;
      while (i < inner.length) {
        const ch = inner[i]!;
        if (ch === '\\' && i + 1 < inner.length && (inner[i + 1] === quote || inner[i + 1] === '\\')) {
          value += inner[i + 1];
          i += 2;
          continue;
        }
        if (ch === quote) {
          closed = true;
          i++;
          break;
        }
        value += ch;
        i++;
      }
      if (!closed) return { attrs, error: `unclosed quote in attribute "${key[0]}"` };
    } else {
      const bare = /^[^\s"'=<>`{}]+/.exec(inner.slice(i));
      if (!bare) return { attrs, error: `attribute "${key[0]}" needs a value` };
      value = bare[0];
      i += bare[0].length;
    }
    if (key[0] in attrs) return { attrs, error: `attribute "${key[0]}" is given twice` };
    attrs[key[0]] = value;
  }
  return { attrs };
}

function lineText(state: StateBlock, line: number): string {
  return state.src.slice(state.bMarks[line]! + state.tShift[line]!, state.eMarks[line]);
}

function directiveBlock(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
  const text = lineText(state, startLine);
  const container = CONTAINER.exec(text);
  const leaf = container ? null : LEAF.exec(text);
  const m = container ?? leaf;
  if (!m) return false;
  if (silent) return true;
  const { attrs, error } = parseDirectiveAttributes(m[2]);
  const meta: DirectiveMeta = { name: m[1]!, attrs, container: Boolean(container) };
  if (error) meta.error = error;

  if (!container) {
    const token = state.push('ak_directive', '', 0);
    token.map = [startLine, startLine + 1];
    token.meta = meta;
    token.block = true;
    state.line = startLine + 1;
    return true;
  }

  let next = startLine + 1;
  let closed = false;
  for (; next < endLine; next++) {
    if (state.sCount[next]! < state.blkIndent) break;
    if (state.sCount[next]! - state.blkIndent < 4 && CONTAINER_END.test(lineText(state, next))) {
      closed = true;
      break;
    }
  }
  meta.closed = closed;
  const open = state.push('ak_container_open', 'div', 1);
  open.map = [startLine, next];
  open.meta = meta;
  open.block = true;
  const oldParent = state.parentType;
  const oldLineMax = state.lineMax;
  state.parentType = 'ak_container' as typeof state.parentType;
  state.lineMax = next;
  state.md.block.tokenize(state, startLine + 1, next);
  state.parentType = oldParent;
  state.lineMax = oldLineMax;
  const close = state.push('ak_container_close', 'div', -1);
  close.meta = meta;
  close.block = true;
  state.line = closed ? next + 1 : next;
  return true;
}

const CALLOUT_KINDS: Record<string, 'note' | 'warning'> = {
  note: 'note',
  tip: 'note',
  important: 'note',
  warning: 'warning',
  caution: 'warning',
};

/**
 * Blockquotes that start with "**Note:**" (or Tip, Important, Warning, Caution) or GitHub's
 * "[!NOTE]" form become callouts, as in the Python builder.
 */
function callouts(tokens: Token[], TokenCtor: typeof MarkdownIt.prototype.core.State.prototype.Token): void {
  for (let i = 0; i < tokens.length - 2; i++) {
    const bq = tokens[i]!;
    if (bq.type !== 'blockquote_open' || tokens[i + 1]!.type !== 'paragraph_open') continue;
    const inline = tokens[i + 2]!;
    const children = inline.children;
    if (inline.type !== 'inline' || !children?.length) continue;
    while (children.length > 1 && children[0]!.type === 'text' && !children[0]!.content) children.shift();
    let kind: string | undefined;
    const first = children[0]!;
    const gh = first.type === 'text' ? /^\[!(note|tip|important|warning|caution)\][ \t]*/i.exec(first.content) : null;
    if (gh) {
      kind = gh[1]!.toLowerCase();
      first.content = first.content.slice(gh[0].length);
      if (!first.content) {
        children.shift();
        if (children[0]?.type === 'softbreak') children.shift();
      }
      const label = kind.charAt(0).toUpperCase() + kind.slice(1);
      const open = new TokenCtor('strong_open', 'strong', 1);
      const text = new TokenCtor('text', '', 0);
      text.content = `${label}:`;
      const close = new TokenCtor('strong_close', 'strong', -1);
      const space = new TokenCtor('text', '', 0);
      space.content = ' ';
      children.unshift(open, text, close, ...(children.length ? [space] : []));
    } else if (first.type === 'strong_open' && children[1]?.type === 'text' && children[2]?.type === 'strong_close') {
      const label = /^(note|tip|important|warning|caution)(:?)$/i.exec(children[1].content);
      if (label && (label[2] || (children[3]?.type === 'text' && children[3].content.startsWith(':')))) {
        kind = label[1]!.toLowerCase();
      }
    }
    if (kind) {
      bq.attrJoin('class', `ak-callout ak-callout-${CALLOUT_KINDS[kind]}`);
      bq.attrSet('data-kind', kind);
    }
  }
}

/** "- [ ] item" and "- [x] item" become disabled checkboxes. */
function taskLists(tokens: Token[], TokenCtor: typeof MarkdownIt.prototype.core.State.prototype.Token): void {
  for (let i = 0; i < tokens.length - 2; i++) {
    if (tokens[i]!.type !== 'list_item_open' || tokens[i + 1]!.type !== 'paragraph_open') continue;
    const inline = tokens[i + 2]!;
    const first = inline.children?.[0];
    if (inline.type !== 'inline' || first?.type !== 'text') continue;
    const m = /^\[([ xX])\][ \t]+/.exec(first.content);
    if (!m) continue;
    first.content = first.content.slice(m[0].length);
    const box = new TokenCtor('html_inline', '', 0);
    box.content = m[1] === ' ' ? '<input type="checkbox" disabled> ' : '<input type="checkbox" checked disabled> ';
    inline.children!.unshift(box);
    tokens[i]!.attrJoin('class', 'ak-task');
  }
}

function createMarkdown(): MarkdownIt {
  const md = new MarkdownIt('commonmark', {
    html: false,
    linkify: false,
    typographer: false,
    langPrefix: 'ak-lang-',
    highlight: (code, lang) => highlightCode(code, lang.split(/\s+/)[0] ?? ''),
  }).enable(['table', 'strikethrough']);

  md.block.ruler.before('fence', 'ak_directive', directiveBlock, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  });
  md.core.ruler.push('ak_callouts', (state) => {
    callouts(state.tokens, state.Token);
    taskLists(state.tokens, state.Token);
  });

  const rules = md.renderer.rules;
  rules.ak_directive = (tokens, idx) => (tokens[idx]!.meta as DirectiveMeta).html ?? '';
  rules.ak_container_open = (tokens, idx) => (tokens[idx]!.meta as DirectiveMeta).html ?? '';
  rules.ak_container_close = (tokens, idx) => (tokens[idx]!.meta as DirectiveMeta).htmlClose ?? '';
  rules.image = (tokens, idx) => (tokens[idx]!.meta as { html?: string } | null)?.html ?? '';
  // A fenced block the compiler turned into something else (a Mermaid figure) carries its HTML.
  const fence = rules.fence!;
  rules.fence = (tokens, idx, options, env, self) => {
    const html = (tokens[idx]!.meta as { html?: string } | null)?.html;
    return html ?? fence(tokens, idx, options, env, self);
  };

  const renderToken = md.renderer.renderToken.bind(md.renderer);
  rules.link_open = (tokens, idx, options) => {
    const meta = tokens[idx]!.meta as { drop?: boolean } | null;
    return meta?.drop ? '' : renderToken(tokens, idx, options);
  };
  rules.link_close = (tokens, idx, options) => {
    const meta = tokens[idx]!.meta as { drop?: boolean } | null;
    return meta?.drop ? '' : renderToken(tokens, idx, options);
  };
  rules.heading_close = (tokens, idx, options) => {
    const id = (tokens[idx]!.meta as { anchor?: string } | null)?.anchor;
    const link = id ? `<a class="ak-anchor" href="#${escapeHtml(id)}" aria-label="Link to this section">#</a>` : '';
    return link + renderToken(tokens, idx, options);
  };
  rules.table_open = (tokens, idx, options) => `<div class="ak-table-wrap">${renderToken(tokens, idx, options)}`;
  rules.table_close = (tokens, idx, options) => `${renderToken(tokens, idx, options)}</div>\n`;
  return md;
}

export const markdown = createMarkdown();

/** A second parser with HTML on, used only to find raw HTML that will now render as text. */
const htmlFinder = new MarkdownIt('commonmark', { html: true }).enable(['table', 'strikethrough']);

export function parseMarkdown(body: string): Token[] {
  return markdown.parse(body, {});
}

export function renderTokens(tokens: Token[]): string {
  return markdown.renderer.render(tokens, markdown.options, {});
}

/** Raw HTML in the source (outside code): [0-based line, snippet]. */
export function findRawHtml(body: string): { line: number; snippet: string }[] {
  const found: { line: number; snippet: string }[] = [];
  for (const tok of htmlFinder.parse(body, {})) {
    if (tok.type === 'html_block') {
      found.push({ line: tok.map?.[0] ?? 0, snippet: tok.content.trim() });
    } else if (tok.type === 'inline' && tok.children) {
      let line = tok.map?.[0] ?? 0;
      for (const child of tok.children) {
        if (child.type === 'softbreak' || child.type === 'hardbreak') line++;
        if (child.type === 'html_inline') found.push({ line, snippet: child.content });
      }
    }
  }
  return found;
}

/** Text of an inline token's children, without markup (Python builder's plain_text). */
export function plainText(children: Token[] | null | undefined): string {
  let out = '';
  for (const tok of children ?? []) {
    if (tok.type === 'text' || tok.type === 'code_inline') out += tok.content;
    else if (tok.type === 'softbreak' || tok.type === 'hardbreak') out += ' ';
    else if (tok.children) out += plainText(tok.children);
  }
  return out;
}

/** The first h1's text and 0-based line, if any. */
export function findTitle(tokens: Token[]): { text: string; line: number } | null {
  for (let i = 0; i < tokens.length - 1; i++) {
    const tok = tokens[i]!;
    if (tok.type === 'heading_open' && tok.tag === 'h1') {
      return { text: plainText(tokens[i + 1]!.children).trim(), line: tok.map?.[0] ?? 0 };
    }
  }
  return null;
}

/**
 * Give h2-h4 unique GitHub-style ids, as the Python builder does: repeats get -1, -2, ...
 * Returns them in page order.
 */
export function assignHeadingIds(tokens: Token[]): HeadingInfo[] {
  const headings: HeadingInfo[] = [];
  const seen = new Map<string, number>();
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok.type !== 'heading_open' || !['h2', 'h3', 'h4'].includes(tok.tag)) continue;
    const text = plainText(tokens[i + 1]!.children).trim();
    const base = slugify(text);
    let slug = base;
    let n = seen.get(base) ?? 0;
    while (seen.has(slug)) {
      n += 1;
      slug = `${base}-${n}`;
    }
    seen.set(base, n);
    seen.set(slug, 0);
    tok.attrSet('id', slug);
    const close = tokens[i + 2]!;
    close.meta = { ...(close.meta ?? {}), anchor: slug };
    headings.push({ level: Number(tok.tag[1]) as 2 | 3 | 4, id: slug, text, line: tok.map?.[0] ?? 0 });
  }
  return headings;
}

/**
 * The first top-level paragraph of at least minChars characters (else the first paragraph), as
 * plain text, cut to maxChars at a word boundary (Python builder's first_paragraph).
 */
export function firstParagraph(tokens: Token[], minChars = 50, maxChars = 200): string {
  const paragraphs: string[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    const tok = tokens[i]!;
    if (tok.type === 'paragraph_open' && tok.level === 0) {
      paragraphs.push(plainText(tokens[i + 1]!.children).split(/\s+/).filter(Boolean).join(' '));
    }
  }
  let text = paragraphs.find((p) => p.length >= minChars) ?? paragraphs[0] ?? '';
  if (text.length > maxChars) {
    const cut = text.slice(0, maxChars - 1);
    const space = cut.lastIndexOf(' ');
    text = `${(space > 0 ? cut.slice(0, space) : cut).replace(/[,;:]+$/, '')}…`;
  }
  return text;
}

/**
 * Walk inline children of every inline token, with the 0-based source line of each child.
 */
export function* inlineChildren(tokens: Token[]): Generator<{ token: Token; parent: Token; line: number; index: number }> {
  for (const parent of tokens) {
    if (parent.type !== 'inline' || !parent.children) continue;
    let line = parent.map?.[0] ?? 0;
    for (let index = 0; index < parent.children.length; index++) {
      const token = parent.children[index]!;
      if (token.type === 'softbreak' || token.type === 'hardbreak') line++;
      yield { token, parent, line, index };
    }
  }
}

/**
 * If tokens[i] opens a paragraph whose only content is one image, return the image token.
 */
export function standaloneImage(tokens: Token[], i: number): Token | null {
  if (tokens[i]?.type !== 'paragraph_open') return null;
  const inline = tokens[i + 1];
  if (inline?.type !== 'inline' || !inline.children) return null;
  const content = inline.children.filter((c) => !(c.type === 'text' && !c.content.trim()) && c.type !== 'softbreak');
  return content.length === 1 && content[0]!.type === 'image' ? content[0]! : null;
}

export type { Token };
