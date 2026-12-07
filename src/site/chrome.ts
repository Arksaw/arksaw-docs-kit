// The local preview's chrome, made to look like a docs page on the site (projects.arksaw.com):
// the same palette (dark first, warm paper in light), IBM Plex Mono, masthead, breadcrumb, the
// 220px contents column, the content column and the "on this page" column. The rules are copied
// from the site's stylesheets (web/src/styles/site.css and docs.css in Arksaw/arksaw-docs) and
// are kept in step with them by hand; the preview has no search, no media pages and no project
// page, and says "local preview" where the site's navigation is.

/** The IBM Plex Mono faces the site loads, as served from _assets/fonts/ (see build-site.ts). */
export const FONT_FACES: { file: string; weight: number; style: 'normal' | 'italic'; range: string }[] = (() => {
  const latin = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
  const latinExt = 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C4,U+2113,U+2C60-2C7F,U+A720-A7FF';
  const faces: { file: string; weight: number; style: 'normal' | 'italic'; range: string }[] = [];
  for (const [weight, style] of [[400, 'normal'], [500, 'normal'], [600, 'normal'], [400, 'italic']] as const) {
    faces.push({ file: `ibm-plex-mono-latin-ext-${weight}-${style}.woff2`, weight, style, range: latinExt });
    faces.push({ file: `ibm-plex-mono-latin-${weight}-${style}.woff2`, weight, style, range: latin });
  }
  return faces;
})();

/** @font-face rules for the faces whose files are there. site.css and the fonts share _assets/. */
export function fontCss(files: string[]): string {
  return FONT_FACES.filter((f) => files.includes(f.file))
    .map(
      (f) =>
        `@font-face { font-family: "IBM Plex Mono"; font-style: ${f.style}; font-display: swap; font-weight: ${f.weight}; src: url(fonts/${f.file}) format("woff2"); unicode-range: ${f.range}; }`,
    )
    .join('\n');
}

const PAPER = `--ground: #f2ede4; --panel: #f7f3ec; --rule: #d8d1c4; --ink: #2b2723; --muted: #6b645a; --dim: #a29a8c;
    --accent: #7a4492; --code-bg: #e9e2d6; --warn: #8a5300; color-scheme: light;`;

export const siteCss = String.raw`
:root {
  --ground: #141210; --panel: #1b1917; --rule: #2c2925; --ink: #e9e4da; --muted: #8a837a; --dim: #565049;
  --accent: #ae85c0; --code-bg: #1c1a17; --warn: #e0b070;
  --font: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  color-scheme: dark;
}
@media (prefers-color-scheme: light) {
  :root:not([data-theme="dark"]) {
    ${PAPER}
  }
}
:root[data-theme="light"] {
    ${PAPER}
}
:root[data-theme="dark"] { color-scheme: dark; }
/* The properties contentCss reads (CONTRACT.md section 4), mapped as the site maps them. */
:root {
  --ak-fg: var(--ink); --ak-bg: var(--ground); --ak-muted: var(--muted); --ak-border: var(--rule);
  --ak-accent: var(--accent); --ak-code-bg: var(--code-bg); --ak-font-body: var(--font); --ak-font-mono: var(--font);
}

*, *::before, *::after { box-sizing: border-box; }
html { background: var(--ground); -webkit-text-size-adjust: 100%; }
@media (prefers-reduced-motion: no-preference) { html { scroll-behavior: smooth; } }
body { margin: 0; background: var(--ground); color: var(--ink); font-family: var(--font); font-size: 14px; line-height: 1.8; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
button { font: inherit; color: inherit; }
a { color: var(--accent); }
h1 { font-size: 24px; font-weight: 600; line-height: 1.35; margin: 26px 0 6px; }
.skip-link { position: absolute; left: 8px; top: -40px; z-index: 50; padding: 4px 10px; background: var(--panel); border: 1px solid var(--accent); color: var(--ink); }
.skip-link:focus { top: 8px; }

.sheet { max-width: 880px; margin: 0 auto; padding: 40px 48px 32px; }
.sheet.docs-sheet { max-width: 1440px; }
@media (max-width: 720px) { .sheet { padding: 28px 16px 24px; } }

.masthead { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 4px 16px; padding-bottom: 12px; border-bottom: 1px solid var(--rule); }
.wordmark { font-size: 19px; font-weight: 600; color: var(--ink); text-decoration: none; white-space: nowrap; }
.wordmark .bracket { color: var(--accent); }
.masthead nav { font-size: 13px; color: var(--muted); display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 8px; }
.masthead nav a, .masthead nav button { color: var(--muted); text-decoration: none; background: none; border: none; padding: 0; cursor: pointer; font-size: 13px; }
.masthead nav a[aria-current="page"] { color: var(--ink); }
.masthead nav a:hover, .masthead nav button:hover { color: var(--accent); }
.masthead .sep { color: var(--dim); }
.masthead .tools { display: inline-flex; gap: 12px; margin-left: 4px; align-items: baseline; }
.badge { font-size: 11px; color: var(--warn); border: 1px solid currentColor; padding: 0 5px; white-space: nowrap; }
.theme-toggle { display: none; }
.js .theme-toggle { display: inline; }

.crumb { font-size: 12px; color: var(--muted); margin: 18px 0 4px; }
.crumb a { color: var(--muted); }
.crumb a:hover { color: var(--accent); }
.aside { color: var(--muted); font-size: 12px; }
.tag { font-size: 12px; color: var(--accent); white-space: nowrap; }

.colophon { margin-top: 40px; padding-top: 12px; border-top: 1px solid var(--rule); font-size: 11px; color: var(--muted); }

.ak-content p { max-width: none; }
.ak-content img, .ak-content video { max-width: 100%; height: auto; }
.ak-content :target, .ak-content h2, .ak-content h3, .ak-content h4 { scroll-margin-top: 16px; }

/* Docs pages: a 220px nav, a fluid content column and a 200px "on this page" column that only
   earns its place on wide screens. */
.docs-layout { display: grid; grid-template-columns: 220px minmax(0, 1fr) 200px; gap: 36px; margin-top: 18px; align-items: start; }
.docs-layout.no-toc { grid-template-columns: 220px minmax(0, 1fr); }
.docs-main { min-width: 0; }
.docs-nav, .docs-toc { font-size: 12px; line-height: 1.6; position: sticky; top: 16px; max-height: calc(100vh - 32px); overflow-y: auto; padding: 2px; }
.docs-nav ul, .docs-toc ul { list-style: none; margin: 0; padding: 0; }
.docs-nav ul ul { padding-left: 12px; border-left: 1px solid var(--rule); margin-left: 4px; }
.docs-nav li { margin: 3px 0; }
.docs-nav a, .docs-toc a { color: var(--muted); text-decoration: none; }
.docs-nav a:hover, .docs-toc a:hover { color: var(--accent); }
.docs-nav a[aria-current="page"] { color: var(--ink); font-weight: 600; }
.docs-nav-home { display: block; margin-bottom: 8px; }
.docs-nav summary { cursor: pointer; color: var(--muted); }
.docs-nav summary::marker { color: var(--dim); }
.docs-toc h2 { font-size: 11px; font-weight: 400; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); border-bottom: 1px solid var(--rule); padding-bottom: 4px; margin: 0 0 8px; }
.docs-toc li { margin: 3px 0; }
.docs-toc .level-3 { padding-left: 10px; }
.docs-toc .level-4 { padding-left: 20px; }
.docs-toc a[aria-current="location"] { color: var(--ink); border-left: 2px solid var(--accent); margin-left: -10px; padding-left: 8px; }
.docs-nav-compact { display: none; }
.docs-pager { display: flex; justify-content: space-between; gap: 16px; margin-top: 32px; padding-top: 12px; border-top: 1px solid var(--rule); font-size: 13px; }
.docs-pager a { text-decoration: none; }
.docs-pager .aside { display: block; }
.docs-next { text-align: right; margin-left: auto; }
.docs-source { margin-top: 14px; font-size: 11px; color: var(--muted); }
@media (max-width: 1280px) {
  .docs-layout, .docs-layout.no-toc { grid-template-columns: 200px minmax(0, 1fr); }
  .docs-toc { display: none; }
}
/* Phones: one column, the nav behind a disclosure above the page. */
@media (max-width: 760px) {
  .docs-layout, .docs-layout.no-toc { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .docs-nav-wide { display: none; }
  .docs-nav-compact { display: block; position: static; max-height: none; border: 1px solid var(--rule); padding: 6px 10px; }
  .docs-nav-compact > summary { color: var(--ink); }
  .docs-nav-compact nav { margin-top: 8px; }
}

/* Updates: a note on the site, in the narrow sheet. */
.note-meta { margin: 18px 0 14px; font-size: 12px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: baseline; }
.listing { display: grid; grid-template-columns: auto 1fr; gap: 6px 18px; align-items: baseline; margin: 18px 0 0; padding: 0; list-style: none; }
.listing > li { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: baseline; }
.listing .when { color: var(--muted); white-space: nowrap; font-size: 12px; }
.summary-line { display: block; color: var(--muted); font-size: 12px; line-height: 1.6; }
@media (max-width: 620px) { .listing { grid-template-columns: minmax(0, 1fr); gap: 0; } .listing .when { margin-top: 8px; } }

/* Only in the preview: the problems check reports for the page being shown. */
.diag-banner { margin: 0 0 20px; border-left: 2px solid var(--warn); padding: 4px 0 4px 14px; font-size: 12px; }
.diag-banner strong { color: var(--warn); }
.diag-banner ul { margin: 4px 0 0; padding-left: 1.2em; }
.diag-banner code { font-family: var(--font); overflow-wrap: anywhere; }
@media print {
  .masthead, .crumb, .docs-nav, .docs-toc, .docs-pager, .docs-source, .colophon, .skip-link { display: none !important; }
  .docs-layout, .docs-layout.no-toc { display: block; } .sheet { max-width: none; padding: 0; }
}
`;

export const siteJs = String.raw`
(function () {
  var root = document.documentElement;
  function save(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  var systemDark = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function theme() {
    var explicit = root.getAttribute("data-theme");
    if (explicit === "light" || explicit === "dark") return explicit;
    return systemDark && systemDark.matches ? "dark" : "light";
  }
  // As on the site: the button names the theme it switches to.
  var themeButton = document.querySelector(".theme-toggle");
  function label() {
    if (!themeButton) return;
    var next = theme() === "dark" ? "light" : "dark";
    themeButton.textContent = "[" + next + "]";
    themeButton.setAttribute("aria-label", "Switch to " + next + " theme");
  }
  if (themeButton) themeButton.addEventListener("click", function () {
    var next = theme() === "dark" ? "light" : "dark";
    root.setAttribute("data-theme", next);
    save("ak-theme", next);
    label();
  });
  if (systemDark && systemDark.addEventListener) systemDark.addEventListener("change", label);
  label();

  // The heading the reader is at: the last one whose top has passed the top of the view; at the
  // very bottom, the last one on screen.
  var links = Array.prototype.slice.call(document.querySelectorAll(".docs-toc a"));
  var targets = links.map(function (a) {
    try { return document.getElementById(decodeURIComponent(a.getAttribute("href").slice(1))); } catch (e) { return null; }
  });
  if (links.length) {
    var frame = 0;
    var measure = function () {
      frame = 0;
      var active = 0;
      for (var i = 0; i < targets.length; i++) if (targets[i] && targets[i].getBoundingClientRect().top <= 80) active = i;
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
        for (var j = 0; j < targets.length; j++) if (targets[j] && targets[j].getBoundingClientRect().top < window.innerHeight) active = j;
      }
      links.forEach(function (a, i) { if (i === active) a.setAttribute("aria-current", "location"); else a.removeAttribute("aria-current"); });
    };
    var onScroll = function () { if (!frame) frame = requestAnimationFrame(measure); };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    measure();
  }
})();
`;

/** Runs before first paint: apply a saved theme. */
export const themeBootJs = `(function(){var r=document.documentElement;r.classList.add("js");try{var t=localStorage.getItem("ak-theme");if(t==="light"||t==="dark")r.setAttribute("data-theme",t);}catch(e){}})();`;

export const liveReloadJs = `(function(){var s=new EventSource("/__reload");s.onmessage=function(){location.reload();};})();`;

export interface PageShell {
  title: string;
  description: string;
  /** The project's name, escaped. */
  projectName: string;
  homeHref: string;
  /** The updates list, when the project has updates. */
  updatesHref: string | null;
  /** Which masthead link is the current section. */
  section: 'docs' | 'updates';
  assetsHref: string;
  /** Everything inside <main>: a docs layout or an update. */
  main: string;
  liveReload: boolean;
  /** Extra scripts the page needs (relative URLs), such as the Mermaid script. */
  scripts?: string[];
}

export function pageShell(p: PageShell): string {
  const current = (section: PageShell['section']) => (p.section === section ? ' aria-current="page"' : '');
  const updates = p.updatesHref === null ? '' : `<span class="sep" aria-hidden="true">|</span>\n<a href="${p.updatesHref}"${current('updates')}>updates</a>\n`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${p.title}</title>
<meta name="description" content="${p.description}">
<meta name="color-scheme" content="dark light">
<script>${themeBootJs}</script>
<link rel="stylesheet" href="${p.assetsHref}site.css">
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
<div class="sheet${p.section === 'docs' ? ' docs-sheet' : ''}">
<header class="masthead">
<a class="wordmark" href="${p.homeHref}" aria-label="arksaw, ${p.projectName} docs home"><span class="bracket">[</span>a<span class="bracket">]</span>rksaw</a>
<nav aria-label="Preview">
<a href="${p.homeHref}"${current('docs')}>docs</a>
${updates}<span class="tools">
<span class="badge">local preview</span>
<button class="theme-toggle" type="button"></button>
</span>
</nav>
</header>
<main id="main">
${p.main}
</main>
<footer class="colophon">local preview of ${p.projectName} · not published</footer>
</div>
<script src="${p.assetsHref}site.js"></script>
${(p.scripts ?? []).map((src) => `<script src="${src.replace(/[&"<>]/g, '')}" defer></script>\n`).join('')}${p.liveReload ? `<script>${liveReloadJs}</script>` : ''}
</body>
</html>
`;
}
