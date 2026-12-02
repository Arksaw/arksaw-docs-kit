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
import postcss, { type AtRule, type ChildNode as CssNode, type Root, type Rule } from 'postcss';
import { escapeHtml } from '../util';

const MAX_SVG_BYTES = 1_000_000;
const MAX_ELEMENTS = 20_000;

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
  'lighting-color', 'paint-order', 'vector-effect', 'overflow', 'white-space', 'transform-origin',
  'transform-box',
  // filter primitives
  'in', 'in2', 'result', 'stdDeviation', 'mode', 'operator', 'k1', 'k2', 'k3', 'k4', 'values',
  'tableValues', 'slope', 'intercept', 'amplitude', 'exponent', 'radius', 'scale',
  'xChannelSelector', 'yChannelSelector', 'baseFrequency', 'numOctaves', 'seed', 'stitchTiles',
  'kernelMatrix', 'order', 'divisor', 'bias', 'targetX', 'targetY', 'edgeMode', 'preserveAlpha',
  'surfaceScale', 'specularConstant', 'specularExponent', 'diffuseConstant', 'azimuth', 'elevation',
  'pointsAtX', 'pointsAtY', 'pointsAtZ', 'limitingConeAngle', 'z',
]);

/** Attributes holding references to other elements, rewritten with the id prefix. */
const ID_LIST_ATTRS = new Set(['aria-labelledby', 'aria-describedby']);

/** CSS properties that could move the diagram out of its box or over the host page. */
const BLOCKED_PROPERTIES = /^(position|z-index|inset(-.*)?|top|right|bottom|left|float|content|cursor|pointer-events|behavior|-moz-binding|src|animation.*|transition.*)$/i;

/** Values that load, run or obfuscate something. url() is handled separately. */
const BLOCKED_VALUE = /\\|expression\s*\(|javascript:|vbscript:|data:|@import|image-set\s*\(|(?:^|[^-\w])image\s*\(|cross-fade\s*\(|element\s*\(|-webkit-image-set|\burl\s*\(\s*['"]?\s*[^#'"\s)]/i;

const LOCAL_URL = /\burl\(\s*(['"]?)#([A-Za-z_][\w.:-]*)\1\s*\)/g;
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
  count: number;
}

/**
 * Sanitise an SVG file's text and return markup ready to inline into HTML, with the light/dark
 * handling of the Python builder's theme_svg_css. `alt` becomes the accessible name.
 */
export function inlineSvg(source: string, alt: string): InlineSvgResult {
  if (Buffer.byteLength(source) > MAX_SVG_BYTES) {
    return { html: '', removed: [], error: `SVG is larger than ${MAX_SVG_BYTES / 1_000_000} MB` };
  }
  let doc;
  try {
    doc = parseDocument(source, { xmlMode: true, decodeEntities: true, recognizeCDATA: true });
  } catch (err) {
    return { html: '', removed: [], error: `cannot parse SVG: ${String(err)}` };
  }
  const root = doc.children.find((n): n is Element => n.type === 'tag');
  if (!root || root.name !== 'svg') {
    return { html: '', removed: [], error: 'not an SVG document (the root element must be <svg>)' };
  }

  const scope = `ak-svg-${createHash('sha256').update(source).digest('hex').slice(0, 10)}`;
  const ctx: Context = { scope, ids: new Map(), removed: new Set(), count: 0 };
  collectIds(root, ctx);

  let body: string;
  try {
    body = serializeChildren(root, ctx);
  } catch (err) {
    return { html: '', removed: [], error: String(err instanceof Error ? err.message : err) };
  }
  const attrs = serializeAttributes(root, ctx, true);
  const classes = [scope];
  const label = alt ? ` role="img" aria-label="${escapeHtml(alt)}"` : ' aria-hidden="true"';
  const html = `<svg${attrs.replace(/ class="([^"]*)"/, (_, c: string) => {
    classes.push(c);
    return '';
  })} class="${classes.join(' ')}"${label}>${body}</svg>`;
  return { html, removed: [...ctx.removed].sort() };
}

function collectIds(node: Element, ctx: Context): void {
  const id = node.attribs.id;
  if (id && /^[A-Za-z_][\w.:-]*$/.test(id) && ELEMENTS.has(node.name)) {
    ctx.ids.set(id, `${ctx.scope}-${id}`);
  }
  for (const child of node.children) if (child.type === 'tag') collectIds(child, ctx);
}

function serializeChildren(node: Element, ctx: Context): string {
  let out = '';
  for (const child of node.children) out += serializeNode(child, ctx);
  return out;
}

function serializeNode(node: ChildNode, ctx: Context): string {
  if (++ctx.count > MAX_ELEMENTS) throw new Error(`SVG has more than ${MAX_ELEMENTS} nodes`);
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
  const children = serializeChildren(el, ctx);
  return children ? `<${el.name}${attrs}>${children}</${el.name}>` : `<${el.name}${attrs}/>`;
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
    if (!ATTRIBUTES.has(name)) {
      ctx.removed.add(/^on/i.test(name) ? `event handler ${name}` : `attribute ${name}`);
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

/** Rewrite url(#id) references; return null for anything that leaves the document. */
function cleanValue(value: string, ctx: Context): string | null {
  if (BLOCKED_VALUE.test(value)) return null;
  const rewritten = value.replace(LOCAL_URL, (_, _q: string, id: string) => `url(#${ctx.ids.get(id) ?? `${ctx.scope}-${id}`})`);
  if (/\burl\s*\(/i.test(rewritten.replace(/\burl\(#[\w.:-]+\)/g, ''))) return null;
  return rewritten;
}

function sanitizeDeclarations(style: string, ctx: Context): string {
  let root: Root;
  try {
    root = postcss.parse(`a{${style}}`);
  } catch {
    ctx.removed.add('unparseable style attribute');
    return '';
  }
  const rule = root.first as Rule | undefined;
  if (!rule || rule.type !== 'rule') return '';
  cleanDeclarations(rule, ctx);
  return rule.nodes.map((n) => n.toString()).join('; ');
}

function cleanDeclarations(container: Rule | AtRule | Root, ctx: Context): void {
  container.each((node) => {
    if (node.type === 'comment') {
      node.remove();
    } else if (node.type === 'decl') {
      if (BLOCKED_PROPERTIES.test(node.prop) || /[\\]/.test(node.prop)) {
        ctx.removed.add(`CSS property ${node.prop}`);
        node.remove();
        return;
      }
      const clean = cleanValue(node.value, ctx);
      if (clean === null) {
        ctx.removed.add(`CSS value ${node.prop}: ${node.value.slice(0, 40)}`);
        node.remove();
        return;
      }
      node.value = clean;
      node.important = false;
    } else if (node.type !== 'rule' && node.type !== 'atrule') {
      (node as CssNode).remove();
    }
  });
}

function sanitizeStylesheet(css: string, ctx: Context): string {
  let root: Root;
  try {
    root = postcss.parse(css);
  } catch {
    ctx.removed.add('unparseable <style>');
    return '';
  }
  root.walkComments((c) => {
    c.remove();
  });
  // Only @media and @supports blocks of plain rules are kept.
  root.walkAtRules((at) => {
    if (!/^(media|supports)$/i.test(at.name) || /[\\]|url\s*\(/i.test(at.params)) {
      ctx.removed.add(`@${at.name}`);
      at.remove();
    }
  });
  root.walkDecls((decl) => {
    if (decl.parent?.type === 'root' || decl.parent?.type === 'atrule') {
      decl.remove();
    }
  });
  root.walkRules((rule) => {
    cleanDeclarations(rule, ctx);
    if (/\\/.test(rule.selector)) {
      ctx.removed.add('CSS rule with an escaped selector');
      rule.remove();
      return;
    }
    rule.selectors = rule.selectors.flatMap((sel) => scopeSelector(sel, ctx));
  });
  themeDarkBlocks(root);
  return root.toString();
}

/**
 * Limit a selector to the diagram: descendants of the diagram's root, or the root itself. The
 * scope uses :where() so specificity, and so the diagram's own cascade, is unchanged.
 */
function scopeSelector(selector: string, ctx: Context): string[] {
  const sel = selector
    .trim()
    .replace(/#([A-Za-z_][\w-]*)/g, (m, id: string) => (ctx.ids.has(id) ? `#${ctx.ids.get(id)}` : m));
  const scope = `:where(.${ctx.scope})`;
  const out = [`${scope} ${sel}`];
  if (!/::|:(before|after|first-line|first-letter|marker|placeholder|selection)\b|[>+~]\s*$/i.test(sel)) {
    out.push(`${sel}${scope}`);
  }
  return out;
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
