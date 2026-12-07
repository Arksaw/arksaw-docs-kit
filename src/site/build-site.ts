// The static preview site written by `arksaw-docs build` and served by `arksaw-docs serve`:
// every page and update through renderHtml, with a resolver that points at local files.

import { ProjectBounds } from '../compiler/bounds';
import { createRequire } from 'node:module';
import path from 'node:path';
import { clientAssets } from '../client-assets';
import { contentCss } from '../content-css';
import { isFile } from '../compiler/media';
import { renderHtml } from '../render';
import type { AssetRef, Build, Diagnostic, NavSection, PageFeature, ResolvedMedia, Resolver } from '../types';
import { escapeHtml, formatDiagnostic } from '../util';
import { FONT_FACES, fontCss, pageShell, siteCss, siteJs } from './chrome';

/** `rel`: the project-relative path of a file entry that comes from the project (media). */
export type SiteEntry = { kind: 'text'; body: string; type: string } | { kind: 'file'; file: string; type: string; rel?: string };

export interface Site {
  files: Map<string, SiteEntry>;
}

export interface SiteOptions {
  liveReload?: boolean;
  /** The Mermaid browser script to serve. Default clientAssets.mermaid. */
  mermaidScript?: string;
}

/**
 * The site's typeface, from the @fontsource/ibm-plex-mono package the kit depends on. A face whose
 * file cannot be found is left out, and the preview falls back to the system's monospace font.
 */
async function fontFiles(): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const require = createRequire(path.join(__dirname, 'fonts.js'));
  for (const face of FONT_FACES) {
    try {
      const file = require.resolve(`@fontsource/ibm-plex-mono/files/${face.file}`);
      if (await isFile(file)) found.set(face.file, file);
    } catch {
      // Not installed: no @font-face rule for it.
    }
  }
  return found;
}

const posix = path.posix;

function pageFile(build: Build, pagePath: string): string {
  if (pagePath === '') return 'index.html';
  const page = build.pages.find((p) => p.path === pagePath);
  return page && /(^|\/)index\.md$/.test(page.sourcePath) ? `${pagePath}/index.html` : `${pagePath}.html`;
}

function relativeHref(from: string, to: string): string {
  const rel = posix.relative(posix.dirname(from), to);
  return rel || posix.basename(to);
}

function placeholderSvg(asset: AssetRef): string {
  const name = path.posix.basename(asset.sourcePath);
  const what = asset.kind === 'video' ? 'Video' : 'Image';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
<rect width="640" height="360" fill="#1b1917"/>
<rect x="8" y="8" width="624" height="344" fill="none" stroke="#565049" stroke-width="2" stroke-dasharray="10 8"/>
<text x="320" y="160" fill="#e9e4da" font-family="IBM Plex Mono, ui-monospace, monospace" font-size="19" text-anchor="middle">${what} stored on projects.arksaw.com</text>
<text x="320" y="196" fill="#8a837a" font-family="IBM Plex Mono, ui-monospace, monospace" font-size="14" text-anchor="middle">${escapeHtml(name)} is not downloaded on this machine</text>
<text x="320" y="224" fill="#8a837a" font-family="IBM Plex Mono, ui-monospace, monospace" font-size="12" text-anchor="middle">asset ${escapeHtml(asset.assetId ?? '')}</text>
</svg>`;
}

function mimeOf(file: string): string {
  const ext = path.extname(file).toLowerCase();
  return (
    {
      '.html': 'text/html; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.avif': 'image/avif',
      '.mp4': 'video/mp4',
      '.m4v': 'video/mp4',
      '.webm': 'video/webm',
      '.mov': 'video/quicktime',
      '.json': 'application/json',
    }[ext] ?? 'application/octet-stream'
  );
}

export async function buildSite(build: Build, root: string, options: SiteOptions = {}): Promise<Site> {
  const files = new Map<string, SiteEntry>();
  const fonts = await fontFiles();
  for (const [name, file] of fonts) files.set(`_assets/fonts/${name}`, { kind: 'file', file, type: 'font/woff2' });
  // contentCss first, as on the site, so the chrome's few rules for ak-content come after it.
  files.set('_assets/site.css', { kind: 'text', body: `${fontCss([...fonts.keys()])}\n${contentCss}\n${siteCss}\n`, type: mimeOf('x.css') });
  files.set('_assets/site.js', { kind: 'text', body: siteJs, type: mimeOf('x.js') });
  // The host's script for Mermaid figures, served from the same origin as the pages, as the
  // site does. Missing only in a kit checkout that has not been built.
  const needsMermaid = [...build.pages, ...build.updates].some((p) => p.features.includes('mermaid'));
  const scriptFile = options.mermaidScript ?? clientAssets.mermaid;
  const mermaidScript = needsMermaid && (await isFile(scriptFile));
  if (mermaidScript) files.set('_assets/mermaid.js', { kind: 'file', file: scriptFile, type: mimeOf('x.js') });

  // Media: the local file when there is one (the original beside a pointer counts), else a
  // placeholder that says the file lives on projects.arksaw.com. Diagrams, Mermaid and OpenAPI
  // are already in the page HTML.
  const media = new Map<string, { url: string; asset: AssetRef; local: boolean }>();
  const bounds = new ProjectBounds(root);
  for (const asset of build.assets) {
    if (asset.kind !== 'image' && asset.kind !== 'video') continue;
    if (media.has(asset.sha256)) continue;
    const abs = path.join(root, asset.sourcePath);
    // Only a file that really is in the project: never one behind a symbolic link.
    if ((await isFile(abs)) && !(await bounds.escape(asset.sourcePath))) {
      const url = `_media/${asset.sha256}${path.extname(asset.sourcePath).toLowerCase()}`;
      files.set(url, { kind: 'file', file: abs, type: asset.mimeType, rel: asset.sourcePath });
      media.set(asset.sha256, { url, asset, local: true });
    } else {
      const url = `_media/${asset.sha256}.placeholder.svg`;
      files.set(url, { kind: 'text', body: placeholderSvg(asset), type: 'image/svg+xml' });
      media.set(asset.sha256, { url, asset, local: false });
    }
  }

  const projectName = build.manifest.project.name || 'Project';
  const siteName = `${projectName} docs`;
  const hasUpdates = build.updates.length > 0;
  const diagsByFile = new Map<string, Diagnostic[]>();
  for (const d of build.diagnostics) {
    const list = diagsByFile.get(d.file) ?? [];
    list.push(d);
    diagsByFile.set(d.file, list);
  }

  const resolverFor = (from: string): Resolver => ({
    page: (p) => relativeHref(from, pageFile(build, p)),
    update: (slug) => relativeHref(from, `updates/${slug}.html`),
    media: (ref): ResolvedMedia | null => {
      const m = media.get(ref.sha256);
      if (!m) return null;
      const src = relativeHref(from, m.url);
      if (m.local) return { src };
      return ref.kind === 'video' ? { src: '', poster: src } : { src };
    },
  });

  // The contents tree, as the site draws it: the project's name for the home page, then pages and
  // sections. A section is closed unless the page being shown is in it.
  const navHtml = (from: string, current: string): string => {
    const link = (p: string, label: string, cls = '') =>
      `<a${cls ? ` class="${cls}"` : ''} href="${escapeHtml(relativeHref(from, pageFile(build, p)))}"${p === current ? ' aria-current="page"' : ''}>${escapeHtml(label)}</a>`;
    const contains = (s: NavSection): boolean => s.path === current || s.children.some((c) => (c.type === 'page' ? c.path === current : contains(c)));
    const items = (children: NavSection['children']): string =>
      `<ul>\n${children
        .map((c) =>
          c.type === 'page'
            ? `<li>${link(c.path, c.title)}</li>`
            : `<li class="docs-nav-section"><details${contains(c) ? ' open' : ''}>\n<summary>${c.path !== null ? link(c.path, c.title) : `<span>${escapeHtml(c.title)}</span>`}</summary>\n${items(c.children)}\n</details></li>`,
        )
        .join('\n')}\n</ul>`;
    return `${link('', projectName, 'docs-nav-home')}\n${items(build.nav.children)}`;
  };

  const tocHtml = (headings: { level: number; id: string; text: string }[]) => {
    if (headings.length === 0) return '';
    const items = headings.map((h) => `<li class="level-${h.level}"><a href="#${escapeHtml(encodeURIComponent(h.id))}">${escapeHtml(h.text)}</a></li>`).join('\n');
    return `<nav class="docs-toc" aria-label="On this page">\n<h2>On this page</h2>\n<ul>\n${items}\n</ul>\n</nav>`;
  };

  const banner = (sourcePath: string) => {
    const list = diagsByFile.get(sourcePath);
    if (!list?.length) return '';
    return `<div class="diag-banner" role="note"><strong>${list.length} problem${list.length === 1 ? '' : 's'} on this page</strong><ul>${list
      .map((d) => `<li><code>${escapeHtml(formatDiagnostic(d))}</code></li>`)
      .join('')}</ul></div>`;
  };

  const shell = (from: string, section: 'docs' | 'updates', title: string, description: string, main: string, features: PageFeature[] = []) =>
    pageShell({
      scripts: features.includes('mermaid') && mermaidScript ? [relativeHref(from, '_assets/mermaid.js')] : [],
      title: escapeHtml(title),
      description: escapeHtml(description),
      projectName: escapeHtml(projectName),
      homeHref: escapeHtml(relativeHref(from, 'index.html')),
      updatesHref: hasUpdates ? escapeHtml(relativeHref(from, 'updates/index.html')) : null,
      section,
      assetsHref: escapeHtml(relativeHref(from, '_assets/site.css').replace(/site\.css$/, '')),
      main,
      liveReload: Boolean(options.liveReload),
    });

  for (const page of build.pages) {
    const file = pageFile(build, page.path);
    const i = build.order.indexOf(page.path);
    const pagerLinks: string[] = [];
    for (const [cls, label, target] of [
      ['prev', 'previous', i > 0 ? build.order[i - 1] : undefined],
      ['next', 'next', i >= 0 && i + 1 < build.order.length ? build.order[i + 1] : undefined],
    ] as const) {
      const t = target === undefined ? undefined : build.pages.find((p) => p.path === target);
      if (target === undefined || !t) {
        // An empty cell keeps "next" on the right when there is no previous page.
        if (cls === 'prev') pagerLinks.push('<span></span>');
        continue;
      }
      pagerLinks.push(
        `<a class="docs-${cls}" href="${escapeHtml(relativeHref(file, pageFile(build, target)))}" rel="${cls}"><span class="aside">${label}</span> ${escapeHtml(target === '' ? projectName : t.title)}</a>`,
      );
    }
    const pager = pagerLinks.some((l) => l.startsWith('<a')) ? `<nav class="docs-pager" aria-label="Previous and next page">\n${pagerLinks.join('\n')}\n</nav>\n` : '';
    const nav = navHtml(file, page.path);
    const toc = tocHtml(page.headings);
    const home = escapeHtml(relativeHref(file, 'index.html'));
    const crumb = page.path === '' ? `${escapeHtml(projectName)} / docs` : `${escapeHtml(projectName)} / <a href="${home}">docs</a> /`;
    const main = `<div class="docs">
<div class="crumb">${crumb}</div>
<div class="docs-layout${toc ? '' : ' no-toc'}">
<details class="docs-nav docs-nav-compact">
<summary>contents</summary>
<nav aria-label="Docs contents">
${nav}
</nav>
</details>
<nav class="docs-nav docs-nav-wide" aria-label="Docs contents">
${nav}
</nav>
<div class="docs-main">
${banner(page.sourcePath)}<article class="ak-content">
${renderHtml(page.html, resolverFor(file))}</article>
${pager}<p class="docs-source">${escapeHtml(page.sourcePath)} · local preview</p>
</div>
${toc}
</div>
</div>`;
    const title = page.path === '' ? siteName : `${page.title} · ${projectName}`;
    files.set(file, { kind: 'text', type: mimeOf(file), body: shell(file, 'docs', title, page.summary, main, page.features) });
  }

  if (hasUpdates) {
    const listFile = 'updates/index.html';
    const items = build.updates
      .map(
        (u) =>
          `<li><time class="when" datetime="${u.date}">${u.date}</time><span><a href="${escapeHtml(relativeHref(listFile, `updates/${u.slug}.html`))}">${escapeHtml(u.title)}</a>${u.summary ? `<span class="summary-line">${escapeHtml(u.summary)}</span>` : ''}</span></li>`,
      )
      .join('\n');
    const list = `<div class="page">\n<div class="crumb">${escapeHtml(projectName)} /</div>\n<h1>Updates</h1>\n<ul class="listing dated update-list">\n${items}\n</ul>\n</div>`;
    files.set(listFile, { kind: 'text', type: mimeOf(listFile), body: shell(listFile, 'updates', `Updates · ${projectName}`, 'Project updates', list) });
    for (const u of build.updates) {
      const file = `updates/${u.slug}.html`;
      const tags = u.tags.map((t) => `<span class="tag">[${escapeHtml(t)}]</span>`).join(' ');
      const main = `<div class="page note">
<div class="crumb">${escapeHtml(projectName)} / <a href="${escapeHtml(relativeHref(file, listFile))}">updates</a> /</div>
<div class="note-meta"><time datetime="${u.date}">${u.date}</time>${tags ? `<span>${tags}</span>` : ''}</div>
${banner(u.sourcePath)}<article class="ak-content">
${renderHtml(u.html, resolverFor(file))}</article>
<p class="docs-source">${escapeHtml(u.sourcePath)} · local preview</p>
</div>`;
      files.set(file, { kind: 'text', type: mimeOf(file), body: shell(file, 'updates', u.title, u.summary, main, u.features) });
    }
  }
  return { files };
}
