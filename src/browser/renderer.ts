// The renderer: runs in a hidden, sandboxed srcdoc frame the host-page script creates
// (sandbox="allow-scripts": an opaque origin, so nothing here can reach the host page, its DOM or
// its cookies), never in the host page itself. The frame's own policy (a meta CSP of default-src
// 'none') blocks every load, so nothing Mermaid puts in the frame's DOM while drawing can make a
// request; the frame's policy also combines with the host's, so Mermaid's CSS is routed through
// CSSOM here, where the changes to DOM prototypes are visible to nobody but Mermaid. Requests and
// drawings travel over a MessageChannel the host hands over once; the drawing goes back as markup,
// which sanitize.ts rebuilds from allowlists in the host page.

/** The message the host page sends, once, with the port to use. */
export const INIT = 'arksaw-mermaid-init';

export interface RenderRequest {
  request: number;
  id: string;
  source: string;
  themeVariables: Record<string, string | boolean>;
  font: string;
}

export type RenderReply = { request: number; ok: true; svg: string; css: string } | { request: number; ok: false; message: string };

export interface Renderer {
  render(id: string, source: string, themeVariables: Record<string, string | boolean>, font: string): Promise<{ svg: string; css: string }>;
}

/** Elements and attributes that load something; removed before anything reaches the frame's DOM. */
const LOADING = 'img, image, picture, source, video, audio, iframe, frame, object, embed, script, link, meta, base, input, form, button, textarea, select, a, use';
const RESOURCE_ATTRIBUTES = ['src', 'srcset', 'href', 'xlink:href', 'poster', 'background', 'action', 'formaction', 'data'];

/**
 * CSS values refused in the frame too, so a load is never even attempted: anything that can load,
 * indirect (var() to a custom property, attr()) or hide either (a backslash escape). Custom
 * properties are removed altogether.
 */
const UNSAFE_VALUE = /\\|var\(|url\(|image-set\(|image\(|cross-fade\(|src\(|element\(|paint\(|attr\(|expression\(|env\(/i;
const unsafe = (name: string, value: string) => name.startsWith('--') || UNSAFE_VALUE.test(value);

function stripLoading(holder: Element): void {
  for (const el of [...holder.querySelectorAll(LOADING)]) el.remove();
  for (const el of holder.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      if (RESOURCE_ATTRIBUTES.includes(attr.name) || attr.name.startsWith('on')) el.removeAttribute(attr.name);
    }
  }
}

const LABEL_TAGS = ['b', 'strong', 'i', 'em', 'u', 's', 'sub', 'sup', 'small', 'br', 'span', 'p', 'div', 'code'];
const ICON_TAGS = ['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'title', 'desc'];
const MATH_TAGS = [
  'math', 'semantics', 'annotation', 'mrow', 'mi', 'mo', 'mn', 'ms', 'mtext', 'mspace', 'msup', 'msub', 'msubsup', 'mfrac',
  'msqrt', 'mroot', 'mover', 'munder', 'munderover', 'mtable', 'mtr', 'mtd', 'mstyle', 'mpadded', 'mphantom', 'menclose',
];
const LABEL_ATTRIBUTES = [
  'class', 'style', 'id', 'viewBox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points',
  'fill', 'fill-rule', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity', 'opacity',
  'transform', 'clip-path', 'clip-rule', 'offset', 'stop-color', 'stop-opacity', 'gradientUnits', 'gradientTransform', 'preserveAspectRatio',
  'aria-hidden', 'role', 'xmlns', 'mathvariant', 'display', 'encoding', 'stretchy', 'fence', 'separator', 'lspace', 'rspace', 'accent',
  'accentunder', 'columnalign', 'rowspacing', 'columnspacing', 'depth', 'scriptlevel', 'displaystyle', 'linethickness', 'notation',
  'minsize', 'maxsize', 'movablelimits', 'largeop', 'symmetric',
];

export function startRenderer(): void {
  const element = Element.prototype;
  const node = Node.prototype;
  const setAttribute = element.setAttribute;
  const insertBefore = node.insertBefore;
  const appendChild = node.appendChild;
  const innerHTML = Object.getOwnPropertyDescriptor(element, 'innerHTML')!;
  let css: string[] = [];

  // Mermaid's CSS applies in the frame while it measures, as constructed sheets with every
  // declaration that could load removed first.
  const sheets: CSSStyleSheet[] = [];
  const adopt = (text: string) => {
    css.push(text);
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      const clean = (rules: CSSRuleList) => {
        for (const rule of rules) {
          if (rule instanceof CSSStyleRule) removeLoading(rule.style);
          else if (rule instanceof CSSGroupingRule) clean(rule.cssRules);
        }
      };
      clean(sheet.cssRules);
      sheets.push(sheet);
      document.adoptedStyleSheets = [...sheets];
    } catch {
      /* unparseable: not applied */
    }
  };
  const divert = (child: Node): Node => {
    if (child instanceof Element && child.localName === 'style') {
      adopt(child.textContent ?? '');
      return document.createComment('style');
    }
    return child;
  };
  element.setAttribute = function (this: Element, name: string, value: string) {
    const lower = name.toLowerCase();
    if (lower === 'style' && 'style' in this) {
      (this as unknown as ElementCSSInlineStyle).style.cssText = String(value);
      return;
    }
    // No handlers, and nothing that loads, ever set on an element.
    if (lower.startsWith('on') || (RESOURCE_ATTRIBUTES.includes(lower) && !String(value).trim().startsWith('#'))) return;
    setAttribute.call(this, name, value);
  };
  // Inline styles: any declaration that could load is removed before a style recalculation can
  // happen, whichever API set it (style attribute, cssText, setProperty, d3's .style()).
  const declaration = CSSStyleDeclaration.prototype;
  const setProperty = declaration.setProperty;
  const cssText = Object.getOwnPropertyDescriptor(declaration, 'cssText')!;
  const removeLoading = (style: CSSStyleDeclaration) => {
    for (let i = style.length - 1; i >= 0; i--) {
      const prop = style.item(i);
      if (unsafe(prop, style.getPropertyValue(prop))) style.removeProperty(prop);
    }
  };
  declaration.setProperty = function (this: CSSStyleDeclaration, prop: string, value: string | null, priority?: string) {
    if (value !== null && unsafe(String(prop), String(value))) return;
    setProperty.call(this, prop, value, priority);
  };
  Object.defineProperty(declaration, 'cssText', {
    ...cssText,
    set(this: CSSStyleDeclaration, value: string) {
      cssText.set!.call(this, value);
      removeLoading(this);
    },
  });
  node.insertBefore = function <N extends Node>(this: Node, child: N, ref: Node | null): N {
    insertBefore.call(this, divert(child), ref);
    return child;
  };
  node.appendChild = function <N extends Node>(this: Node, child: N): N {
    appendChild.call(this, divert(child));
    return child;
  };
  // Every innerHTML write goes through an inert parse: loading elements and attributes removed,
  // <style> moved to the collected CSS, style attributes applied through CSSOM.
  Object.defineProperty(element, 'innerHTML', {
    ...innerHTML,
    set(this: Element, value: string) {
      const svgContext = this.namespaceURI === 'http://www.w3.org/2000/svg' && this.localName !== 'foreignObject';
      const doc = new DOMParser().parseFromString(`<!doctype html><body>${svgContext ? `<svg>${String(value)}</svg>` : `<div>${String(value)}</div>`}`, 'text/html');
      const holder = doc.body.firstElementChild;
      if (!holder) {
        innerHTML.set!.call(this, '');
        return;
      }
      stripLoading(holder);
      for (const style of [...holder.querySelectorAll('style')]) {
        adopt(style.textContent ?? '');
        style.remove();
      }
      const styled = new Map<Element, string>();
      for (const el of holder.querySelectorAll('[style]')) {
        styled.set(el, el.getAttribute('style') ?? '');
        el.removeAttribute('style');
      }
      const originals = [...holder.querySelectorAll('*')];
      const nodes = [...holder.childNodes].map((n) => document.importNode(n, true));
      const copies = nodes.flatMap((n) => (n instanceof Element ? [n, ...n.querySelectorAll('*')] : []));
      originals.forEach((el, i) => {
        const v = styled.get(el);
        const copy = copies[i];
        if (v !== undefined && copy && 'style' in copy) (copy as unknown as ElementCSSInlineStyle).style.cssText = v;
      });
      this.replaceChildren(...nodes);
    },
  });
  // Image shapes: Mermaid loads the image to measure it. Refuse, with a reason.
  const imageSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!;
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    ...imageSrc,
    set() {
      throw new Error('images in Mermaid diagrams are not supported; use a screenshot or an SVG diagram instead');
    },
  });

  let lastKey = '';
  const mermaidModule = import('mermaid');
  const renderer: Renderer = {
    async render(id, source, themeVariables, font) {
      const { default: mermaid } = await mermaidModule;
      const key = JSON.stringify([themeVariables, font]);
      if (key !== lastKey) {
        lastKey = key;
        document.body.style.fontFamily = font;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'base',
          themeVariables,
          fontFamily: font,
          suppressErrorRendering: true,
          // What Mermaid passes through DOMPurify (labels, icons, KaTeX output): text formatting,
          // drawing SVG and MathML; nothing that loads, links, or submits. The host page's own
          // allowlist (sanitize.ts) is the final gate.
          dompurifyConfig: {
            ALLOWED_TAGS: [...LABEL_TAGS, ...ICON_TAGS, ...MATH_TAGS],
            ALLOWED_ATTR: LABEL_ATTRIBUTES,
            FORBID_ATTR: ['src', 'srcset', 'poster', 'background', 'href', 'xlink:href', 'action', 'formaction', 'name'],
            ALLOW_DATA_ATTR: false,
          },
          // A diagram's %%{init}%% directive cannot change any of these.
          secure: [
            'secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges',
            'dompurifyConfig', 'theme', 'themeCSS', 'themeVariables', 'fontFamily', 'altFontFamily',
            'htmlLabels', 'darkMode', 'look', 'handDrawnSeed', 'deterministicIds', 'deterministicIDSeed',
          ],
        });
      }
      css = [];
      try {
        const { svg } = await mermaid.render(id, source);
        return { svg, css: css.join('\n') };
      } finally {
        css = [];
        sheets.length = 0;
        document.adoptedStyleSheets = [];
        document.getElementById(id)?.remove();
        document.getElementById(`d${id}`)?.remove();
      }
    },
  };
  // The host page hands over a port once; every request comes over it, every reply goes back
  // over it. Nothing else is listened to.
  let port: MessagePort | null = null;
  window.addEventListener('message', (event) => {
    if (port || event.source !== window.parent || (event.data as { type?: unknown } | null)?.type !== INIT || !event.ports[0]) return;
    port = event.ports[0];
    port.postMessage({ ready: true });
    let queue = Promise.resolve();
    port.onmessage = (message) => {
      const data = message.data as Partial<RenderRequest> | null;
      if (!data || typeof data.request !== 'number' || typeof data.id !== 'string' || typeof data.source !== 'string') return;
      const req = data as RenderRequest;
      queue = queue.then(async () => {
        let reply: RenderReply;
        try {
          const { svg, css } = await renderer.render(req.id, req.source, req.themeVariables ?? {}, String(req.font ?? ''));
          reply = { request: req.request, ok: true, svg, css };
        } catch (err) {
          const text = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : String(err);
          reply = { request: req.request, ok: false, message: text };
        }
        port!.postMessage(reply);
      });
    };
  });
}
