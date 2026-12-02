// The local preview's own chrome: header, sidebar, pager, on-page contents and a light/dark
// toggle around `ak-content`. Adapted from Marionette's docs theme. The site's chrome is the
// site's business; this only has to be a faithful, pleasant preview of the content.

export const siteCss = String.raw`
:root {
  --ak-bg: #fbfbfa; --ak-fg: #1c2330; --ak-muted: #5a6474; --ak-border: #dde2e8; --ak-accent: #2f6fdb;
  --ak-code-bg: #eef1f5;
  --ak-font-body: system-ui, -apple-system, "Segoe UI", sans-serif;
  --ak-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --hover: #eef1f5; --accent-soft: #e8f0fe; --raised: #fff;
  --header-h: 52px; --nav-w: 264px; --toc-w: 224px;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --ak-bg: #0f1318; --ak-fg: #e6eaf0; --ak-muted: #9aa5b4; --ak-border: #2b333e; --ak-accent: #6fa0ff;
    --ak-code-bg: #1b212a; --hover: #1b212a; --accent-soft: #16233a; --raised: #151a21;
    color-scheme: dark;
  }
  :root:not([data-theme="light"]) .theme-toggle .icon-moon { display: none; }
  :root:not([data-theme="light"]) .theme-toggle .icon-sun { display: block; }
}
:root[data-theme="dark"] {
  --ak-bg: #0f1318; --ak-fg: #e6eaf0; --ak-muted: #9aa5b4; --ak-border: #2b333e; --ak-accent: #6fa0ff;
  --ak-code-bg: #1b212a; --hover: #1b212a; --accent-soft: #16233a; --raised: #151a21;
  color-scheme: dark;
}
:root[data-theme="dark"] .theme-toggle .icon-moon { display: none; }
:root[data-theme="dark"] .theme-toggle .icon-sun { display: block; }

* { box-sizing: border-box; }
html { scroll-padding-top: calc(var(--header-h) + 16px); -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--ak-bg); color: var(--ak-fg); font: 16px/1.65 var(--ak-font-body); }
a { color: var(--ak-accent); text-underline-offset: 0.15em; }
.skip-link { position: absolute; left: -999px; top: 8px; z-index: 100; background: var(--raised); padding: 6px 10px; }
.skip-link:focus { left: 8px; }

.site-header {
  position: sticky; top: 0; z-index: 20; height: var(--header-h);
  display: flex; align-items: center; gap: 8px; padding: 0 12px 0 16px;
  background: var(--ak-bg); border-bottom: 1px solid var(--ak-border);
}
.site-name { font-weight: 700; color: var(--ak-fg); text-decoration: none; margin-right: auto; }
.site-name:hover { color: var(--ak-accent); }
.preview-badge { font-size: 0.72rem; font-weight: 600; color: var(--ak-muted); border: 1px solid var(--ak-border); border-radius: 999px; padding: 1px 8px; }
.icon-button {
  display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px;
  border: 1px solid transparent; border-radius: 8px; background: none; color: var(--ak-muted); cursor: pointer; padding: 0;
}
.icon-button:hover { background: var(--hover); color: var(--ak-fg); }
.theme-toggle .icon-sun { display: none; }
.nav-toggle { display: none; }
.js .nav-toggle { display: inline-flex; }

.layout { display: block; }
main { min-width: 0; max-width: 46rem; margin: 0 auto; padding: 28px 16px 72px; }
.site-nav { font-size: 0.92rem; padding: 12px 12px 24px; background: var(--ak-bg); }
.site-nav ul { list-style: none; margin: 0; padding: 0; }
.site-nav li { margin: 1px 0; }
.site-nav a { display: block; padding: 5px 10px; border-radius: 6px; color: var(--ak-fg); text-decoration: none; line-height: 1.35; }
.site-nav a:hover { background: var(--hover); }
.site-nav a[aria-current="page"] { background: var(--accent-soft); color: var(--ak-accent); font-weight: 600; }
.nav-section { margin-top: 14px; }
.nav-section > summary {
  display: flex; align-items: center; justify-content: space-between; cursor: pointer; list-style: none;
  padding: 4px 10px; border-radius: 6px; user-select: none;
  font-size: 0.74rem; font-weight: 650; letter-spacing: 0.06em; text-transform: uppercase; color: var(--ak-muted);
}
.nav-section > summary::-webkit-details-marker { display: none; }
.nav-section > summary::after {
  content: ""; width: 6px; height: 6px; margin-right: 2px; flex: none;
  border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(45deg);
}
.nav-section:not([open]) > summary::after { transform: rotate(-45deg); }
.site-nav .nav-section > summary > a { flex: 1; padding: 0; margin-right: 8px; background: none; color: inherit; font-weight: inherit; }
.site-nav .nav-section > summary > a[aria-current="page"] { color: var(--ak-accent); }
.nav-section .nav-section { margin: 4px 0 2px 10px; }
.nav-section .nav-section > summary { font-size: 0.8rem; }
@media (max-width: 959px) {
  .site-nav { border-bottom: 1px solid var(--ak-border); }
  .js .site-nav { display: none; position: fixed; z-index: 15; inset: var(--header-h) 0 0 0; overflow-y: auto; padding: 12px 16px 40px; }
  .js.nav-open .site-nav { display: block; }
}
@media (min-width: 960px) {
  .layout { display: grid; grid-template-columns: var(--nav-w) minmax(0, 1fr); }
  .site-nav { position: sticky; top: var(--header-h); height: calc(100vh - var(--header-h)); overflow-y: auto; border-right: 1px solid var(--ak-border); padding: 20px 14px 40px; }
  .js .nav-toggle { display: none; }
  main { max-width: calc(44rem + 80px); padding: 36px 40px 80px; width: 100%; }
}
.toc { display: none; }
@media (min-width: 1280px) {
  .layout.has-toc { grid-template-columns: var(--nav-w) minmax(0, 1fr) var(--toc-w); }
  .toc { display: block; position: sticky; top: var(--header-h); align-self: start; max-height: calc(100vh - var(--header-h)); overflow-y: auto; padding: 36px 16px 40px 0; font-size: 0.84rem; }
}
.toc-title { margin: 0 0 8px; font-size: 0.74rem; font-weight: 650; letter-spacing: 0.06em; text-transform: uppercase; color: var(--ak-muted); }
.toc ul { list-style: none; margin: 0; padding: 0; border-left: 1px solid var(--ak-border); }
.toc a { display: block; padding: 3px 0 3px 12px; margin-left: -1px; border-left: 2px solid transparent; color: var(--ak-muted); text-decoration: none; line-height: 1.35; }
.toc .toc-h3 a { padding-left: 24px; }
.toc a:hover { color: var(--ak-fg); }
.toc a.active { color: var(--ak-accent); border-left-color: var(--ak-accent); }
.pager { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 56px; padding-top: 20px; border-top: 1px solid var(--ak-border); }
.pager a { display: block; padding: 10px 14px; border: 1px solid var(--ak-border); border-radius: 8px; text-decoration: none; color: var(--ak-accent); line-height: 1.35; }
.pager a:hover { border-color: var(--ak-accent); }
.pager .pager-label { display: block; font-size: 0.78rem; color: var(--ak-muted); margin-bottom: 2px; }
.pager .next { grid-column: 2; text-align: right; }
@media (max-width: 520px) { .pager { grid-template-columns: 1fr; } .pager .next { grid-column: 1; } }
.update-meta { color: var(--ak-muted); font-size: 0.9rem; margin: -0.2em 0 1.4em; }
.update-list { list-style: none; padding: 0; }
.update-list li { margin: 0 0 1.2em; }
.update-list time { display: block; color: var(--ak-muted); font-size: 0.85rem; }
.diag-banner { margin: 0 0 1.5em; padding: 10px 14px; border: 1px solid #d0751c; border-radius: 8px; font-size: 0.88rem; background: color-mix(in srgb, #d0751c 10%, var(--ak-bg)); }
.diag-banner ul { margin: 0.4em 0 0; padding-left: 1.2em; }
.diag-banner code { font-family: var(--ak-font-mono); font-size: 0.85em; }
@media print { .site-header, .site-nav, .toc, .pager, .skip-link { display: none !important; } .layout { display: block; } main { max-width: none; padding: 0; } }
`;

export const siteJs = String.raw`
(function () {
  var root = document.documentElement;
  function load(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function save(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  var systemDark = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function systemTheme() { return systemDark && systemDark.matches ? "dark" : "light"; }
  var themeButton = document.querySelector(".theme-toggle");
  if (themeButton) themeButton.addEventListener("click", function () {
    var next = (root.getAttribute("data-theme") || systemTheme()) === "dark" ? "light" : "dark";
    if (next === systemTheme()) { root.removeAttribute("data-theme"); save("ak-theme", null); }
    else { root.setAttribute("data-theme", next); save("ak-theme", next); }
  });
  var navButton = document.querySelector(".nav-toggle");
  if (navButton) navButton.addEventListener("click", function () {
    var open = !root.classList.contains("nav-open");
    root.classList.toggle("nav-open", open);
    navButton.setAttribute("aria-expanded", String(open));
  });
  var closed = [];
  try { closed = JSON.parse(load("ak-nav-closed") || "[]") || []; } catch (e) { closed = []; }
  document.querySelectorAll(".nav-section").forEach(function (section) {
    var key = section.getAttribute("data-section");
    if (closed.indexOf(key) !== -1 && !section.querySelector('[aria-current="page"]')) section.open = false;
    section.addEventListener("toggle", function () {
      closed = closed.filter(function (k) { return k !== key; });
      if (!section.open) closed.push(key);
      save("ak-nav-closed", JSON.stringify(closed));
    });
  });
  var links = Array.prototype.slice.call(document.querySelectorAll(".toc a"));
  var targets = links.map(function (a) { return document.getElementById(decodeURIComponent(a.getAttribute("href").slice(1))); });
  if (links.length) {
    var highlight = function () {
      var active = 0;
      for (var i = 0; i < targets.length; i++) if (targets[i] && targets[i].getBoundingClientRect().top <= 80) active = i;
      links.forEach(function (a, i) { a.classList.toggle("active", i === active); });
    };
    window.addEventListener("scroll", highlight, { passive: true });
    highlight();
  }
})();
`;

/** Runs before first paint: apply a saved theme. */
export const themeBootJs = `(function(){var r=document.documentElement;r.classList.add("js");try{var t=localStorage.getItem("ak-theme");if(t==="light"||t==="dark")r.setAttribute("data-theme",t);}catch(e){}})();`;

export const liveReloadJs = `(function(){var s=new EventSource("/__reload");s.onmessage=function(){location.reload();};})();`;

const ICONS = {
  menu: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg>',
  moon: '<svg class="icon-moon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  sun: '<svg class="icon-sun" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></g></svg>',
};

export interface PageShell {
  title: string;
  description: string;
  siteName: string;
  homeHref: string;
  assetsHref: string;
  nav: string;
  body: string;
  pager: string;
  toc: string;
  liveReload: boolean;
  /** Extra scripts the page needs (relative URLs), such as the Mermaid script. */
  scripts?: string[];
}

export function pageShell(p: PageShell): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${p.title}</title>
<meta name="description" content="${p.description}">
<script>${themeBootJs}</script>
<link rel="stylesheet" href="${p.assetsHref}site.css">
</head>
<body>
<a class="skip-link" href="#ak-preview-content">Skip to content</a>
<header class="site-header">
<button class="icon-button nav-toggle" type="button" aria-controls="ak-preview-nav" aria-expanded="false" aria-label="Menu">${ICONS.menu}</button>
<a class="site-name" href="${p.homeHref}">${p.siteName}</a>
<span class="preview-badge">local preview</span>
<button class="icon-button theme-toggle" type="button" aria-label="Toggle light and dark theme">${ICONS.moon}${ICONS.sun}</button>
</header>
<div class="layout${p.toc ? ' has-toc' : ''}">
<nav class="site-nav" id="ak-preview-nav" aria-label="Documents">
${p.nav}
</nav>
<main id="ak-preview-content">
${p.body}
${p.pager}
</main>
${p.toc}
</div>
<script src="${p.assetsHref}site.js"></script>
${(p.scripts ?? []).map((src) => `<script src="${src.replace(/[&"<>]/g, '')}" defer></script>\n`).join('')}${p.liveReload ? `<script>${liveReloadJs}</script>` : ''}
</body>
</html>
`;
}
