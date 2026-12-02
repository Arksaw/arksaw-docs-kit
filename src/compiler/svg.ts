// Inline SVG diagrams, sanitised.
//
// Diagrams are inlined into pages served from the same origin as an authenticated admin area, so
// the SVG source is untrusted. This is an allowlist sanitiser: only known drawing elements and
// attributes survive; scripts, foreignObject, animation, event handlers and every reference that
// leaves the document (href, url(), @import, fonts) are removed. Its <style> is re-scoped so it
// can only style the diagram itself, and ids are prefixed so they cannot clash with (or clobber)
// anything on the host page.

import { createHash } from 'node:crypto';
import type { ChildNode, Element } from 'domhandler';
import { parseDocument } from 'htmlparser2';
import postcss, { type ChildNode as CssNode, type Declaration, type Root, type Rule } from 'postcss';
import { escapeHtml } from '../util';

const MAX_SVG_BYTES = 1_000_000;
const MAX_ELEMENTS = 20_000;
const MAX_DEPTH = 200;
const MAX_CSS_NESTING = 16;

const ELEMENTS = new Set([
  'svg', 'g', 'defs', 'title', 'desc', 'style', 'symbol', 'use', 'path', 'rect', 'circle', 'ellipse',
  'line', 'polyline', 'polygon', 'text', 'tspan', 'textPath', 'marker', 'linearGradient',
  'radialGradient', 'stop', 'pattern', 'clipPath', 'mask', 'filter', 'feBlend', 'feColorMatrix',
  'feComponentTransfer', 'feComposite', 'feConvolveMatrix', 'feDiffuseLighting', 'feDisplacementMap',
  'feDistantLight', 'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR',
  'feGaussianBlur', 'feMerge', 'feMergeNode', 'feMorphology', 'feOffset', 'fePointLight',
  'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
]);

/** Elements whose children are kept but which are themselves dropped. */
const UNWRAP = new Set(['a', 'switch']);

const ATTRIBUTES = new Set([
  // core
  'id', 'class', 'style', 'lang', 'xml:space', 'xml:lang', 'role', 'aria-label', 'aria-labelledby',
  'aria-describedby', 'aria-hidden', 'focusable', 'type', 'media',
  // geometry and structure
  'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'fr', 'width', 'height',
  'd', 'points', 'dx', 'dy', 'rotate', 'textLength', 'lengthAdjust', 'pathLength', 'viewBox',
  'preserveAspectRatio', 'transform', 'gradientTransform', 'gradientUnits', 'patternTransform',
  'patternUnits', 'patternContentUnits', 'spreadMethod', 'offset', 'refX', 'refY', 'markerWidth',
  'markerHeight', 'markerUnits', 'orient', 'clipPathUnits', 'maskUnits', 'maskContentUnits',
  'filterUnits', 'primitiveUnits', 'startOffset', 'method', 'spacing', 'side', 'href',
  // presentation
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity', 'opacity', 'color',
  'display', 'visibility', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant',
  'font-stretch', 'letter-spacing', 'word-spacing', 'text-anchor', 'text-decoration',
  'dominant-baseline', 'alignment-baseline', 'baseline-shift', 'writing-mode', 'direction',
  'unicode-bidi', 'clip-path', 'clip-rule', 'mask', 'filter', 'marker-start', 'marker-mid',
  'marker-end', 'stop-color', 'stop-opacity', 'shape-rendering', 'text-rendering', 'image-rendering',
  'color-interpolation', 'color-interpolation-filters', 'flood-color', 'flood-opacity',
  'lighting-color', 'paint-order', 'vector-effect', 'white-space', 'transform-origin',
  'transform-box',
  // filter primitives
  'in', 'in2', 'result', 'stdDeviation', 'mode', 'operator', 'k1', 'k2', 'k3', 'k4', 'values',
  'tableValues', 'slope', 'intercept', 'amplitude', 'exponent', 'radius', 'scale',
  'xChannelSelector', 'yChannelSelector', 'baseFrequency', 'numOctaves', 'seed', 'stitchTiles',
  'kernelMatrix', 'order', 'divisor', 'bias', 'targetX', 'targetY', 'edgeMode', 'preserveAlpha',
  'surfaceScale', 'specularConstant', 'specularExponent', 'diffuseConstant', 'azimuth', 'elevation',
  'pointsAtX', 'pointsAtY', 'pointsAtZ', 'limitingConeAngle', 'z',
]);

/**
 * Attributes allowed on the root <svg>. Nothing that sizes, moves, clips or hides the diagram's
 * own box (width, height, style, overflow, transform, display...): CSS sizes the root, and the
 * root must stay inside its figure.
 */
const ROOT_ATTRIBUTES = new Set([
  'id', 'class', 'lang', 'xml:space', 'xml:lang', 'viewBox', 'preserveAspectRatio', 'aria-labelledby',
  'aria-describedby', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant',
  'font-stretch', 'letter-spacing', 'word-spacing', 'fill', 'fill-opacity', 'fill-rule', 'stroke',
  'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray',
  'stroke-dashoffset', 'stroke-opacity', 'color', 'text-anchor', 'dominant-baseline',
  'shape-rendering', 'text-rendering', 'color-interpolation', 'color-interpolation-filters',
  'paint-order', 'direction', 'writing-mode', 'unicode-bidi',
]);

/** Attributes holding references to other elements, rewritten with the id prefix. */
const ID_LIST_ATTRS = new Set(['aria-labelledby', 'aria-describedby']);

/**
 * CSS properties never allowed: anything that positions, offsets, overflows, sizes the page,
 * loads, animates or changes interaction. Applies to every element of the diagram.
 */
const BLOCKED_PROPERTIES =
  /^(position|z-index|inset(-.*)?|top|right|bottom|left|float|clear|margin(-.*)?|padding(-.*)?|offset(-.*)?|overflow(-.*)?|contain|content|cursor|pointer-events|behavior|-moz-binding|src|animation(-.*)?|transition(-.*)?|zoom|will-change|appearance|-webkit-.*|-moz-.*|-ms-.*|mix-blend-mode|isolation|backdrop-filter|container(-.*)?|anchor-.*|position-.*|view-transition-.*)$/i;

/**
 * CSS properties allowed in rules that can match the root <svg> itself: custom properties and
 * paint and text properties. Nothing that sizes, moves or transforms the root's box.
 */
const ROOT_PROPERTIES =
  /^(--[\w-]+|color|fill(-opacity|-rule)?|stroke(-.*)?|font(-.*)?|text-anchor|text-rendering|dominant-baseline|letter-spacing|word-spacing|line-height|paint-order|shape-rendering|color-interpolation(-filters)?|direction|writing-mode|unicode-bidi|opacity)$/i;

/** CSS functions allowed in values (and attribute values). url() is further limited to #id. */
const ALLOWED_FUNCTIONS = new Set([
  'var', 'calc', 'min', 'max', 'clamp', 'rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab',
  'oklch', 'color', 'color-mix', 'url', 'translate', 'translatex', 'translatey', 'translatez',
  'translate3d', 'scale', 'scalex', 'scaley', 'scalez', 'scale3d', 'rotate', 'rotatex', 'rotatey',
  'rotatez', 'rotate3d', 'skew', 'skewx', 'skewy', 'matrix', 'matrix3d', 'perspective',
  'cubic-bezier', 'steps', 'circle', 'ellipse', 'polygon', 'inset', 'path',
]);

/** Text that loads, runs or obfuscates something, whatever function holds it. */
const BLOCKED_VALUE = /\\|javascript:|vbscript:|data:|@import|<|\/\*/i;

/** Longest attribute or CSS value kept; longer ones are removed. */
const MAX_VALUE_LENGTH = 10_000;
const LOCAL_URL = /\burl\(\s*(['"]?)#([A-Za-z_][\w.:-]*)\1\s*\)/gi;
const LOCAL_HREF = /^#([A-Za-z_][\w.:-]*)$/;

export interface InlineSvgResult {
  html: string;
  /** Human-readable notes on what the sanitiser removed, for warnings. */
  removed: string[];
  error?: string;
}

interface Context {
  scope: string;
  ids: Map<string, string>;
  removed: Set<string>;
}

/**
 * Sanitise an SVG file's text and return markup ready to inline into HTML, with the light/dark
 * handling of the Python builder's theme_svg_css. `alt` becomes the accessible name. Never
 * throws: anything unexpected becomes `error`.
 */
export function inlineSvg(source: string, alt: string): InlineSvgResult {
  return sanitize(source, alt, false);
}

/**
 * The standalone, safe form of a diagram (CONTRACT.md section 3): the same sanitising as inlining,
 * as a complete SVG document with its namespace and its own width and height, for a host to
 * publish in place of the original file. Throws when the source is not a usable SVG.
 */
export function sanitizeSvg(source: string): string {
  const result = sanitize(source, '', true);
  if (result.error) throw new Error(result.error);
  return result.html;
}

function sanitize(source: string, alt: string, standalone: boolean): InlineSvgResult {
  try {
    return sanitizeUnsafe(source, alt, standalone);
  } catch (err) {
    const message = err instanceof RangeError ? 'SVG is nested too deeply' : `cannot process SVG: ${err instanceof Error ? err.message : String(err)}`;
    return { html: '', removed: [], error: message };
  }
}

function sanitizeUnsafe(source: string, alt: string, standalone: boolean): InlineSvgResult {
  if (Buffer.byteLength(source) > MAX_SVG_BYTES) {
    return { html: '', removed: [], error: `SVG is larger than ${MAX_SVG_BYTES / 1_000_000} MB` };
  }
  const doc = parseDocument(source, { xmlMode: true, decodeEntities: true, recognizeCDATA: true });
  const root = doc.children.find((n): n is Element => n.type === 'tag');
  if (!root || root.name !== 'svg') {
    return { html: '', removed: [], error: 'not an SVG document (the root element must be <svg>)' };
  }

  const scope = `ak-svg-${createHash('sha256').update(source).digest('hex').slice(0, 10)}`;
  const ctx: Context = { scope, ids: new Map(), removed: new Set() };
  // One iterative pass bounds depth and size before anything recursive runs, and collects ids.
  const problem = survey(root, ctx);
  if (problem) return { html: '', removed: [], error: problem };

  const body = serializeChildren(root, ctx);
  let attrs = serializeAttributes(root, ctx, true);
  const classes = [scope];
  let label = alt ? ` role="img" aria-label="${escapeHtml(alt)}"` : ' aria-hidden="true"';
  if (standalone) {
    // A document of its own: the namespace, and a size from the original's width and height when
    // they are plain lengths.
    label = '';
    let size = '';
    for (const name of ['width', 'height']) {
      const value = root.attribs[name]?.trim();
      if (value && /^\d{1,6}(\.\d{1,4})?(px|%)?$/.test(value)) size += ` ${name}="${value}"`;
    }
    attrs = ` xmlns="http://www.w3.org/2000/svg"${size}${attrs}`;
  }
  const html = `<svg${attrs.replace(/ class="([^"]*)"/, (_, c: string) => {
    classes.push(c);
    return '';
  })} class="${classes.join(' ')}"${label}>${body}</svg>`;
  return { html, removed: [...ctx.removed].sort() };
}

/** Walk the tree without recursion: limit depth and node count, and collect ids to prefix. */
function survey(root: Element, ctx: Context): string | null {
  const stack: { node: ChildNode; depth: number }[] = [{ node: root, depth: 0 }];
  let count = 0;
  while (stack.length) {
    const { node, depth } = stack.pop()!;
    if (++count > MAX_ELEMENTS) return `SVG has more than ${MAX_ELEMENTS} nodes`;
    if (depth > MAX_DEPTH) return `SVG is nested more than ${MAX_DEPTH} levels deep`;
    if (node.type !== 'tag' && node.type !== 'script' && node.type !== 'style' && node.type !== 'cdata') continue;
    if (node.type !== 'cdata') {
      const el = node as Element;
      const id = el.attribs.id;
      if (id && /^[A-Za-z_][\w.:-]*$/.test(id) && ELEMENTS.has(el.name)) ctx.ids.set(id, `${ctx.scope}-${id}`);
    }
    for (const child of node.children) stack.push({ node: child as ChildNode, depth: depth + 1 });
  }
  return null;
}

function serializeChildren(node: Element, ctx: Context): string {
  let out = '';
  for (const child of node.children) out += serializeNode(child, ctx);
  return out;
}

function serializeNode(node: ChildNode, ctx: Context): string {
  switch (node.type) {
    case 'text':
      return escapeText(node.data);
    case 'cdata':
      return node.children.map((c) => (c.type === 'text' ? escapeText(c.data) : '')).join('');
    case 'tag':
    case 'script':
    case 'style':
      break;
    default:
      return ''; // comments, processing instructions, doctypes
  }
  const el = node as Element;
  if (UNWRAP.has(el.name)) {
    ctx.removed.add(`<${el.name}> (kept its content)`);
    return serializeChildren(el, ctx);
  }
  if (!ELEMENTS.has(el.name)) {
    ctx.removed.add(`<${el.name}>`);
    return '';
  }
  if (el.name === 'style') {
    const css = el.children
      .map((c) => (c.type === 'text' ? c.data : c.type === 'cdata' ? c.children.map((t) => (t.type === 'text' ? t.data : '')).join('') : ''))
      .join('');
    const clean = sanitizeStylesheet(css, ctx);
    return clean.trim() ? `<style>${escapeText(clean)}</style>` : '';
  }
  const attrs = serializeAttributes(el, ctx, false);
  // In HTML, <title> and <desc> inside an SVG are integration points: an element in them would be
  // parsed as HTML and could leave the rest of the host page inside the diagram. Text only.
  if (TEXT_ONLY.has(el.name)) {
    const text = textOf(el);
    if (el.children.some((c) => c.type !== 'text' && c.type !== 'cdata' && c.type !== 'comment')) ctx.removed.add(`markup inside <${el.name}> (kept its text)`);
    return `<${el.name}${attrs}>${escapeText(text)}</${el.name}>`;
  }
  const children = serializeChildren(el, ctx);
  return children ? `<${el.name}${attrs}>${children}</${el.name}>` : `<${el.name}${attrs}/>`;
}

const TEXT_ONLY = new Set(['title', 'desc']);

/** All text under a node, iteratively (no recursion on hostile depth). */
function textOf(root: Element): string {
  let out = '';
  const stack: ChildNode[] = [...root.children].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (n.type === 'text') out += n.data;
    else if (n.type === 'tag' || n.type === 'cdata' || n.type === 'script' || n.type === 'style') stack.push(...[...(n as Element).children].reverse());
  }
  return out;
}

function escapeText(text: string): string {
  return text.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
}

function serializeAttributes(el: Element, ctx: Context, isRoot: boolean): string {
  let out = '';
  for (const [rawName, rawValue] of Object.entries(el.attribs)) {
    let name = rawName;
    if (name === 'xlink:href') name = 'href';
    if (name === 'xmlns' || name.startsWith('xmlns:') || name === 'version') continue;
    if (isRoot && (name === 'width' || name === 'height')) continue; // CSS sizes it instead
    if (isRoot && (name === 'role' || name === 'aria-label' || name === 'aria-hidden')) continue;
    if (!(isRoot ? ROOT_ATTRIBUTES : ATTRIBUTES).has(name)) {
      ctx.removed.add(/^on/i.test(name) ? `event handler ${name}` : `attribute ${name}${isRoot ? ' on the root <svg>' : ''}`);
      continue;
    }
    let value = rawValue;
    if (name === 'href') {
      const m = LOCAL_HREF.exec(value.trim());
      if (!m || (el.name !== 'use' && el.name !== 'textPath' && !/Gradient$|^pattern$|^filter$/.test(el.name))) {
        ctx.removed.add(`href="${value.slice(0, 40)}"`);
        continue;
      }
      value = `#${ctx.ids.get(m[1]!) ?? `${ctx.scope}-${m[1]}`}`;
    } else if (name === 'id') {
      const mapped = ctx.ids.get(value);
      if (!mapped) {
        ctx.removed.add(`id="${value.slice(0, 40)}"`);
        continue;
      }
      value = mapped;
    } else if (ID_LIST_ATTRS.has(name)) {
      value = value
        .split(/\s+/)
        .filter(Boolean)
        .map((id) => ctx.ids.get(id) ?? `${ctx.scope}-${id}`)
        .join(' ');
    } else if (name === 'style') {
      value = sanitizeDeclarations(value, ctx);
      if (!value) continue;
    } else {
      const clean = cleanValue(value, ctx);
      if (clean === null) {
        ctx.removed.add(`attribute ${name}="${value.slice(0, 40)}"`);
        continue;
      }
      value = clean;
    }
    out += ` ${name}="${escapeHtml(value)}"`;
  }
  return out;
}

/**
 * Allow only listed CSS functions, url() only as url(#id) (rewritten with the id prefix), and
 * nothing that loads or obfuscates. Returns null to drop the value.
 */
function cleanValue(value: string, ctx: Context): string | null {
  if (value.length > MAX_VALUE_LENGTH || BLOCKED_VALUE.test(value)) return null;
  for (const name of functionNames(value)) {
    if (!ALLOWED_FUNCTIONS.has(name)) return null;
  }
  const rewritten = value.replace(LOCAL_URL, (_, _q: string, id: string) => `url(#${ctx.ids.get(id) ?? `${ctx.scope}-${id}`})`);
  // Any url() left is not a plain local reference.
  if (/\burl\s*\(/i.test(rewritten.replace(/\burl\(#[\w.:-]+\)/g, ''))) return null;
  return rewritten;
}

/**
 * Names of the functions called in a CSS value, lower-cased, in one linear pass: an identifier
 * followed (after optional spaces) by "(". A bare parenthesis, as in calc((1 + 2) * 3), names none.
 */
function functionNames(value: string): string[] {
  const names: string[] = [];
  let i = 0;
  while (i < value.length) {
    const start = i;
    while (i < value.length && /[\w-]/.test(value[i]!)) i++;
    const ident = value.slice(start, i);
    let j = i;
    while (j < value.length && /\s/.test(value[j]!)) j++;
    if (value[j] === '(' && /^-?[a-zA-Z_]/.test(ident)) names.push(ident.toLowerCase());
    i = Math.max(j, i === start ? i + 1 : i);
    if (value[i] === '(') i++;
  }
  return names;
}

function cleanDeclaration(decl: Declaration, ctx: Context): boolean {
  if (BLOCKED_PROPERTIES.test(decl.prop) || !/^(--)?[a-zA-Z][\w-]*$/.test(decl.prop)) {
    ctx.removed.add(`CSS property ${decl.prop.slice(0, 40)}`);
    return false;
  }
  const clean = cleanValue(decl.value, ctx);
  if (clean === null) {
    ctx.removed.add(`CSS value ${decl.prop}: ${decl.value.slice(0, 40)}`);
    return false;
  }
  decl.value = clean;
  decl.important = false;
  return true;
}

/** Keep only clean declarations in a rule: no comments, no nested rules or at-rules. */
function keepDeclarationsOnly(container: Rule, ctx: Context): void {
  for (const node of [...(container.nodes ?? [])]) {
    if (node.type === 'decl') {
      if (!cleanDeclaration(node, ctx)) node.remove();
    } else {
      if (node.type === 'rule' || node.type === 'atrule') ctx.removed.add('nested CSS rule');
      node.remove();
    }
  }
}

function cssNesting(css: string): number {
  let depth = 0;
  let max = 0;
  for (const ch of css) {
    if (ch === '{') max = Math.max(max, ++depth);
    else if (ch === '}') depth--;
  }
  return max;
}

function sanitizeDeclarations(style: string, ctx: Context): string {
  if (/[{}]/.test(style)) {
    ctx.removed.add('style attribute with nested rules');
    return '';
  }
  let rule: Rule | undefined;
  try {
    const first = postcss.parse(`a{${style}}`).first;
    rule = first?.type === 'rule' ? first : undefined;
  } catch {
    rule = undefined;
  }
  if (!rule) {
    ctx.removed.add('unparseable style attribute');
    return '';
  }
  keepDeclarationsOnly(rule, ctx);
  return rule.nodes.map((n) => n.toString()).join('; ');
}

function sanitizeStylesheet(css: string, ctx: Context): string {
  try {
    return sanitizeStylesheetUnsafe(css, ctx);
  } catch {
    ctx.removed.add('unprocessable <style>');
    return '';
  }
}

function sanitizeStylesheetUnsafe(css: string, ctx: Context): string {
  if (cssNesting(css) > MAX_CSS_NESTING) {
    ctx.removed.add('<style> nested too deeply');
    return '';
  }
  let root: Root;
  try {
    root = postcss.parse(css);
  } catch {
    ctx.removed.add('unparseable <style>');
    return '';
  }
  // Top level: rules, and @media/@supports blocks holding only rules.
  for (const node of [...root.nodes]) {
    if (node.type === 'rule') continue;
    if (node.type === 'atrule' && /^(media|supports)$/i.test(node.name) && !/[\\]|url\s*\(|[{}]/i.test(node.params)) {
      for (const child of [...(node.nodes ?? [])]) {
        if (child.type !== 'rule') {
          if (child.type !== 'comment') ctx.removed.add(child.type === 'atrule' ? `@${child.name}` : 'CSS outside a rule');
          child.remove();
        }
      }
      continue;
    }
    if (node.type === 'atrule') ctx.removed.add(`@${node.name}`);
    node.remove();
  }
  const rules: Rule[] = [];
  root.walkRules((rule) => {
    rules.push(rule);
  });
  for (const rule of rules) scopeRule(rule, ctx);
  themeDarkBlocks(root);
  return root.toString();
}

const COMBINATOR_START = /^[>+~]/;
const PSEUDO_ELEMENT = /::|:(before|after|first-line|first-letter|marker|placeholder|selection|backdrop)\b/i;

/**
 * Limit a rule to the diagram. Every selector becomes `:where(.scope) sel`, which matches only
 * descendants of the diagram's root; rules whose selectors could match the root itself get a
 * second copy `sel:where(.scope)` holding only the properties allowed on the root. :where()
 * keeps specificity, and so the diagram's own cascade, unchanged.
 */
function scopeRule(rule: Rule, ctx: Context): void {
  keepDeclarationsOnly(rule, ctx);
  const selectors: string[] = [];
  for (const raw of rule.selectors) {
    const sel = raw.trim();
    // A selector that starts with a combinator would apply to the root's siblings; '&' nests;
    // escapes could hide either.
    if (!sel || COMBINATOR_START.test(sel) || /[&\\]|:host|::slotted|::part/i.test(sel)) {
      ctx.removed.add(`CSS selector ${sel.slice(0, 40)}`);
      continue;
    }
    selectors.push(sel.replace(/#([A-Za-z_][\w-]*)/g, (m, id: string) => (ctx.ids.has(id) ? `#${ctx.ids.get(id)}` : m)));
  }
  if (!selectors.length || !rule.nodes.length) {
    rule.remove();
    return;
  }
  const scope = `:where(.${ctx.scope})`;
  const rootSelectors = selectors.filter((s) => !PSEUDO_ELEMENT.test(s) && !/[>+~]\s*$/.test(s)).map((s) => `${s}${scope}`);
  // A selector such as ".diagram .label" names the root <svg> in its first compound. Scoped as
  // ":where(.scope) .diagram .label" it would need a .diagram inside the root and match nothing,
  // so a copy with that compound on the root itself is added: ".diagram:where(.scope) .label".
  // Only for descendant and child combinators: what follows still lies inside the diagram.
  const rooted: string[] = [];
  for (const s of selectors) {
    const split = splitFirstCompound(s);
    if (split && !PSEUDO_ELEMENT.test(split.first)) rooted.push(`${split.first}${scope}${split.rest}`);
  }
  rule.selectors = [...selectors.map((s) => `${scope} ${s}`), ...rooted];
  if (!rootSelectors.length) return;
  const rootRule = rule.clone();
  rootRule.selectors = rootSelectors;
  for (const decl of [...(rootRule.nodes ?? [])]) {
    if (decl.type === 'decl' && !ROOT_PROPERTIES.test(decl.prop)) decl.remove();
  }
  if (rootRule.nodes.length) rule.after(rootRule);
}

/**
 * Split a selector after its first compound selector when a descendant or child combinator
 * follows it: ".a .b > c" -> { first: ".a", rest: " .b > c" }. Null when the selector is a single
 * compound, the first combinator is a sibling combinator, or the text is not understood. One
 * linear pass; brackets, parentheses and quotes are skipped as units.
 */
export function splitFirstCompound(selector: string): { first: string; rest: string } | null {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]!;
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && (ch === ' ' || ch === '\t' || ch === '\n' || ch === '>' || ch === '+' || ch === '~')) {
      const first = selector.slice(0, i);
      let j = i;
      while (j < selector.length && /\s/.test(selector[j]!)) j++;
      const combinator = selector[j];
      if (!first || combinator === '+' || combinator === '~' || j >= selector.length) return null;
      return { first, rest: selector.slice(i) };
    }
  }
  return null;
}

const DARK = /prefers-color-scheme\s*:\s*dark/i;

/**
 * Port of theme_svg_css: each rule in a "prefers-color-scheme: dark" block is scoped to
 * :root:not([data-theme=light]) inside the block, and repeated unconditionally for
 * :root[data-theme=dark], so the diagram follows the host's light/dark toggle as well as the
 * system setting. Blocks holding anything but plain rules are left alone.
 */
function themeDarkBlocks(root: Root): void {
  root.each((node: CssNode) => {
    if (node.type !== 'atrule' || node.name.toLowerCase() !== 'media' || !DARK.test(node.params)) return;
    const rules = node.nodes ?? [];
    if (!rules.length || rules.some((r) => r.type !== 'rule')) return;
    const copies: Rule[] = [];
    for (const rule of rules as Rule[]) {
      const original = rule.selectors;
      rule.selectors = original.map((s) => `:root:not([data-theme="light"]) ${s}`);
      const copy = rule.clone();
      copy.selectors = original.map((s) => `:root[data-theme="dark"] ${s}`);
      copies.push(copy);
    }
    node.after(copies);
  });
}
