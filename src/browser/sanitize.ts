// The final gate for a Mermaid drawing, in the host page. Whatever Mermaid produced, the drawing is
// parsed inertly and rebuilt from allowlists: known drawing elements only, known attributes only,
// no links, no element that loads anything, no attribute or CSS value that references anything
// outside the drawing, every id prefixed so it can neither clash with nor clobber the host page,
// and CSS only in rules scoped to the drawing's root. Nothing Mermaid does can widen this.

const SVG_NS = 'http://www.w3.org/2000/svg';
const HTML_NS = 'http://www.w3.org/1999/xhtml';
const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';

const SVG_ELEMENTS = new Set([
  'svg', 'g', 'defs', 'title', 'desc', 'symbol', 'use', 'path', 'rect', 'circle', 'ellipse', 'line',
  'polyline', 'polygon', 'text', 'tspan', 'textPath', 'marker', 'linearGradient', 'radialGradient',
  'stop', 'pattern', 'clipPath', 'mask', 'filter', 'feGaussianBlur', 'feOffset', 'feBlend',
  'feFlood', 'feComposite', 'feMerge', 'feMergeNode', 'feColorMatrix', 'feDropShadow',
  'foreignObject',
]);
/** HTML allowed inside foreignObject labels: text formatting only. */
const HTML_ELEMENTS = new Set(['div', 'span', 'p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'code', 'sub', 'sup', 'small', 'ul', 'ol', 'li']);
const MATHML_ELEMENTS = new Set([
  'math', 'semantics', 'annotation', 'mrow', 'mi', 'mo', 'mn', 'ms', 'mtext', 'mspace', 'msup', 'msub',
  'msubsup', 'mfrac', 'msqrt', 'mroot', 'mover', 'munder', 'munderover', 'mtable', 'mtr', 'mtd',
  'mstyle', 'mpadded', 'mphantom', 'menclose',
]);
/** Elements whose content is kept as plain text: in HTML, title and desc are integration points. */
const TEXT_ONLY = new Set(['title', 'desc', 'annotation']);
/** Dropped, but their children kept (links: diagrams carry none). */
const UNWRAP = new Set(['a']);

const SVG_ATTRIBUTES = new Set([
  'class', 'style', 'id', 'role', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width',
  'height', 'd', 'points', 'dx', 'dy', 'rotate', 'textLength', 'lengthAdjust', 'viewBox',
  'preserveAspectRatio', 'transform', 'gradientTransform', 'gradientUnits', 'patternUnits',
  'patternContentUnits', 'patternTransform', 'spreadMethod', 'offset', 'refX', 'refY', 'markerWidth',
  'markerHeight', 'markerUnits', 'orient', 'clipPathUnits', 'maskUnits', 'maskContentUnits',
  'filterUnits', 'primitiveUnits', 'startOffset', 'fill', 'fill-opacity', 'fill-rule', 'stroke',
  'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray',
  'stroke-dashoffset', 'stroke-opacity', 'opacity', 'color', 'display', 'visibility', 'font-family',
  'font-size', 'font-weight', 'font-style', 'font-variant', 'letter-spacing', 'word-spacing',
  'text-anchor', 'text-decoration', 'dominant-baseline', 'alignment-baseline', 'baseline-shift',
  'writing-mode', 'direction', 'clip-path', 'clip-rule', 'mask', 'filter', 'marker-start',
  'marker-mid', 'marker-end', 'stop-color', 'stop-opacity', 'shape-rendering', 'text-rendering',
  'flood-color', 'flood-opacity', 'paint-order', 'vector-effect', 'in', 'in2', 'result',
  'stdDeviation', 'mode', 'operator', 'k1', 'k2', 'k3', 'k4', 'values', 'type', 'xml:space', 'href',
]);
const HTML_ATTRIBUTES = new Set(['class', 'style']);
const MATHML_ATTRIBUTES = new Set([
  'class', 'style', 'mathvariant', 'display', 'encoding', 'stretchy', 'fence', 'separator', 'lspace',
  'rspace', 'accent', 'accentunder', 'columnalign', 'rowspacing', 'columnspacing', 'width', 'height',
  'depth', 'scriptlevel', 'displaystyle', 'linethickness', 'notation', 'minsize', 'maxsize',
]);
/** References inside the drawing are the only references kept. */
const HREF_ELEMENTS = new Set(['use', 'textPath', 'linearGradient', 'radialGradient', 'pattern', 'filter']);

/** CSS values that can load something, whatever the property. Checked on serialised CSSOM. */
const LOADING_VALUE = /url\(|image-set\(|image\(|cross-fade\(|src\(|element\(|paint\(|expression\(/i;
/** Properties that could move a drawing over the host page. */
const BLOCKED_PROPERTY = /^(position|z-index|top|right|bottom|left|inset(-.*)?|float)$/i;
const LOCAL_URL = /url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/gi;
const MAX_NODES = 100_000;

export interface CleanDrawing {
  svg: SVGSVGElement;
  css: string;
}

/**
 * Rebuild Mermaid's output as nodes of `doc` from allowlists. `rootId` is the id the drawing was
 * rendered under; Mermaid's CSS is scoped to it.
 */
export function cleanDrawing(markup: string, css: string, rootId: string, doc: Document = document): CleanDrawing | null {
  const parsed = new DOMParser().parseFromString(`<!doctype html><body>${markup}`, 'text/html');
  const source = parsed.body.querySelector('svg');
  if (!source) return null;

  // Ids: the root keeps its own (Mermaid's CSS names it); every other id is prefixed.
  const ids = new Map<string, string>();
  for (const el of source.querySelectorAll('[id]')) {
    const id = el.getAttribute('id')!;
    if (!ids.has(id)) ids.set(id, `${rootId}-${id}`);
  }
  ids.set(source.getAttribute('id') ?? rootId, rootId);
  const mapId = (id: string) => ids.get(id) ?? null;
  const scratch = doc.createElement('span');
  let count = 0;

  const copyStyle = (raw: string, target: Element) => {
    scratch.style.cssText = raw;
    const style = (target as unknown as ElementCSSInlineStyle).style;
    for (let i = 0; i < scratch.style.length; i++) {
      const name = scratch.style.item(i);
      const value = scratch.style.getPropertyValue(name);
      if (BLOCKED_PROPERTY.test(name) || LOADING_VALUE.test(value)) continue;
      style.setProperty(name, value, scratch.style.getPropertyPriority(name));
    }
    scratch.style.cssText = '';
  };

  /** An attribute value with references to inside the drawing rewritten; null to drop it. */
  const cleanValue = (value: string): string | null => {
    let unsafe = false;
    const rewritten = value.replace(LOCAL_URL, (_m, _q: string, id: string) => {
      const mapped = mapId(id);
      if (!mapped) unsafe = true;
      return `url(#${mapped ?? ''})`;
    });
    if (unsafe || LOADING_VALUE.test(rewritten.replace(/url\(#[\w-]+\)/g, '')) || /javascript:|data:|\\/i.test(rewritten)) return null;
    return rewritten;
  };

  const build = (node: Node, parentNs: string): Node | Node[] | null => {
    if (++count > MAX_NODES) return null;
    if (node.nodeType === Node.TEXT_NODE) return doc.createTextNode(node.nodeValue ?? '');
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const el = node as Element;
    const ns = el.namespaceURI ?? parentNs;
    const name = el.localName;
    if (UNWRAP.has(name)) return buildChildren(el, parentNs);
    const allowed = ns === SVG_NS ? SVG_ELEMENTS.has(name) : ns === HTML_NS ? parentNs !== SVG_NS && HTML_ELEMENTS.has(name) : ns === MATHML_NS ? MATHML_ELEMENTS.has(name) : false;
    if (!allowed) return null;
    const out = doc.createElementNS(ns, name);
    const attributes = ns === SVG_NS ? SVG_ATTRIBUTES : ns === HTML_NS ? HTML_ATTRIBUTES : MATHML_ATTRIBUTES;
    for (const attr of [...el.attributes]) {
      let attrName = attr.name === 'xlink:href' ? 'href' : attr.name;
      const value = attr.value;
      const aria = /^aria-(label|labelledby|describedby|hidden|roledescription)$/.test(attrName);
      const data = /^data-[a-z][a-z0-9-]*$/.test(attrName);
      if (!attributes.has(attrName) && !aria && !data) continue;
      if (attrName === 'style') {
        copyStyle(value, out);
        continue;
      }
      if (attrName === 'id') {
        const mapped = mapId(value);
        if (mapped) out.setAttribute('id', mapped);
        continue;
      }
      if (attrName === 'href') {
        const id = value.trim().startsWith('#') ? mapId(value.trim().slice(1)) : null;
        if (id && HREF_ELEMENTS.has(name)) out.setAttribute('href', `#${id}`);
        continue;
      }
      if (attrName === 'aria-labelledby' || attrName === 'aria-describedby') {
        const list = value.split(/\s+/).map(mapId).filter(Boolean).join(' ');
        if (list) out.setAttribute(attrName, list);
        continue;
      }
      const clean = cleanValue(value);
      if (clean === null) continue;
      if (attrName === 'xml:space') attrName = 'xml:space';
      try {
        out.setAttribute(attrName, clean);
      } catch {
        /* an attribute name the DOM refuses */
      }
    }
    if (TEXT_ONLY.has(name)) {
      out.textContent = el.textContent ?? '';
      return out;
    }
    for (const child of buildChildren(el, ns)) out.appendChild(child);
    return out;
  };

  const buildChildren = (el: Element, ns: string): Node[] => {
    const nodes: Node[] = [];
    // foreignObject holds HTML; elsewhere children are in the parent's namespace.
    const childNs = el.localName === 'foreignObject' ? HTML_NS : ns;
    for (const child of el.childNodes) {
      const built = build(child, childNs);
      if (Array.isArray(built)) nodes.push(...built);
      else if (built) nodes.push(built);
    }
    return nodes;
  };

  const svg = build(source, SVG_NS);
  if (!svg || Array.isArray(svg) || count > MAX_NODES) return null;
  let styles = css;
  for (const style of source.querySelectorAll('style')) styles += `\n${style.textContent ?? ''}`;
  return { svg: svg as SVGSVGElement, css: cleanCss(styles, rootId, ids) };
}

/**
 * Keep only style rules whose every selector starts at the drawing's root (and does not step to its
 * siblings), only declarations that load nothing and cannot move the drawing, and only @media and
 * @supports around them. The CSS is parsed by the browser (a constructed sheet, never applied), so
 * escapes and comments cannot hide anything from the checks.
 */
export function cleanCss(css: string, rootId: string, ids: Map<string, string>): string {
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(css);
  } catch {
    return '';
  }
  const root = `#${rootId}`;
  const rewriteIds = (selector: string) => selector.replace(/#([A-Za-z_][\w-]*)/g, (m, id: string) => (ids.has(id) ? `#${ids.get(id)}` : m));
  const rules = (list: CSSRuleList): string => {
    let out = '';
    for (const rule of list) {
      if (rule instanceof CSSStyleRule) {
        const selectors = rule.selectorText.split(',').map((s) => s.trim());
        const scoped = selectors.every((s) => (s === root || /^[ .:>[]/.test(s.slice(root.length))) && s.startsWith(root) && !/[~+]/.test(s));
        if (!scoped) continue;
        let body = '';
        for (let i = 0; i < rule.style.length; i++) {
          const name = rule.style.item(i);
          const value = rule.style.getPropertyValue(name);
          if (BLOCKED_PROPERTY.test(name) || LOADING_VALUE.test(value)) continue;
          body += `${name}:${value}${rule.style.getPropertyPriority(name) ? ' !important' : ''};`;
        }
        if (body) out += `${selectors.map(rewriteIds).join(',')}{${body}}\n`;
      } else if (rule instanceof CSSMediaRule) {
        const inner = rules(rule.cssRules);
        if (inner) out += `@media ${rule.conditionText}{${inner}}\n`;
      } else if (rule instanceof CSSSupportsRule) {
        const inner = rules(rule.cssRules);
        if (inner) out += `@supports ${rule.conditionText}{${inner}}\n`;
      }
    }
    return out;
  };
  return rules(sheet.cssRules);
}
