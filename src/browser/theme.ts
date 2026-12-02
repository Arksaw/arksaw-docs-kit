// The host's colours, read from the --ak-* custom properties where a figure is, as Mermaid theme
// variables. Runs in the host page; only CSSOM is used, which no content security policy blocks.

type Rgb = [number, number, number];

let canvasContext: CanvasRenderingContext2D | null | undefined;

/** Any CSS colour the browser understands, as [r, g, b]. */
function toRgb(cssColour: string): Rgb | null {
  if (canvasContext === undefined) {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    canvasContext = canvas.getContext('2d', { willReadFrequently: true });
  }
  const ctx = canvasContext;
  if (!ctx) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = '#000';
  ctx.fillStyle = cssColour;
  ctx.fillRect(0, 0, 1, 1);
  const d = ctx.getImageData(0, 0, 1, 1).data;
  return [d[0]!, d[1]!, d[2]!];
}

function hex(c: Rgb): string {
  return `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

/** `amount` of `a` mixed into `b`. */
function mix(a: Rgb, b: Rgb, amount: number): Rgb {
  return [0, 1, 2].map((i) => a[i]! * amount + b[i]! * (1 - amount)) as Rgb;
}

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The host's colours where the figure is, resolved through a probe element so inheritance,
 * var() fallbacks and any colour syntax work. Setting a style property from script is CSSOM,
 * which a content security policy does not block.
 */
function themeColours(at: Element): { colours: Record<string, Rgb>; font: string } {
  const probe = document.createElement('span');
  probe.style.display = 'none';
  at.appendChild(probe);
  const defaults: Record<string, string> = {
    fg: '#1c2330', bg: '#ffffff', muted: '#5a6474', border: '#dde2e8', accent: '#2f6fdb', 'code-bg': '#eef1f5',
  };
  const colours: Record<string, Rgb> = {};
  for (const [name, fallback] of Object.entries(defaults)) {
    probe.style.color = fallback;
    probe.style.color = `var(--ak-${name}, ${fallback})`;
    colours[name] = toRgb(getComputedStyle(probe).color) ?? toRgb(fallback) ?? [0, 0, 0];
  }
  const font = getComputedStyle(at).getPropertyValue('--ak-font-body').trim() || getComputedStyle(at).fontFamily;
  probe.remove();
  return { colours, font };
}

/** Mermaid's theme variables for the host's colours where `at` is, and the body font. */
export function themeFor(at: Element): { themeVariables: Record<string, string | boolean>; font: string } {
  const { colours: c, font } = themeColours(at);
  const fg = c.fg!;
  const bg = c.bg!;
  const accent = c.accent!;
  const muted = c.muted!;
  const border = c.border!;
  const codeBg = c['code-bg']!;
  const dark = luminance(bg) < luminance(fg);
  const node = mix(accent, bg, dark ? 0.22 : 0.12);
  const second = mix(fg, bg, dark ? 0.12 : 0.06);
  const themeVariables = {
    darkMode: dark,
    background: hex(bg),
    fontFamily: font,
    textColor: hex(fg),
    primaryColor: hex(node),
    primaryTextColor: hex(fg),
    primaryBorderColor: hex(accent),
    secondaryColor: hex(second),
    secondaryTextColor: hex(fg),
    secondaryBorderColor: hex(border),
    tertiaryColor: hex(codeBg),
    tertiaryTextColor: hex(fg),
    tertiaryBorderColor: hex(border),
    mainBkg: hex(node),
    nodeBorder: hex(accent),
    nodeTextColor: hex(fg),
    lineColor: hex(muted),
    clusterBkg: hex(codeBg),
    clusterBorder: hex(border),
    titleColor: hex(fg),
    edgeLabelBackground: hex(bg),
    noteBkgColor: hex(codeBg),
    noteTextColor: hex(fg),
    noteBorderColor: hex(border),
    actorBkg: hex(node),
    actorBorder: hex(accent),
    actorTextColor: hex(fg),
    actorLineColor: hex(muted),
    signalColor: hex(fg),
    signalTextColor: hex(fg),
    labelBoxBkgColor: hex(node),
    labelBoxBorderColor: hex(accent),
    labelTextColor: hex(fg),
    loopTextColor: hex(fg),
    activationBkgColor: hex(second),
    activationBorderColor: hex(border),
    sequenceNumberColor: hex(bg),
    errorBkgColor: hex(mix([208, 117, 28], bg, 0.2)),
    errorTextColor: hex(fg),
  };
  return { themeVariables, font };
}
