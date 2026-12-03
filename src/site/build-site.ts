// The static preview site written by `arksaw-docs build` and served by `arksaw-docs serve`:
// every page and update through renderHtml, with a resolver that points at local files.

import { ProjectBounds } from '../compiler/bounds';
import path from 'node:path';
import { clientAssets } from '../client-assets';
import { contentCss } from '../content-css';
import { isFile } from '../compiler/media';
import { renderHtml } from '../render';
import type { AssetRef, Build, Diagnostic, NavSection, PageFeature, ResolvedMedia, Resolver } from '../types';
import { escapeHtml, formatDiagnostic } from '../util';
import { pageShell, siteCss, siteJs } from './chrome';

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
<rect width="640" height="360" fill="#1c2330"/>
<rect x="8" y="8" width="624" height="344" fill="none" stroke="#5a6474" stroke-width="2" stroke-dasharray="10 8"/>
<text x="320" y="160" fill="#e6eaf0" font-family="system-ui, sans-serif" font-size="22" text-anchor="middle">${what} stored on projects.arksaw.com</text>
<text x="320" y="196" fill="#9aa5b4" font-family="system-ui, sans-serif" font-size="16" text-anchor="middle">${escapeHtml(name)} is not downloaded on this machine</text>
<text x="320" y="224" fill="#9aa5b4" font-family="ui-monospace, monospace" font-size="13" text-anchor="middle">asset ${escapeHtml(asset.assetId ?? '')}</text>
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
  files.set('_assets/site.css', { kind: 'text', body: `${siteCss}\n${contentCss}\n`, type: mimeOf('x.css') });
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

  const siteName = `${build.manifest.project.name || 'Project'} docs`;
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

  const navHtml = (from: string, current: string | null): string => {
    const link = (p: string, label: string) =>
      `<a href="${escapeHtml(relativeHref(from, pageFile(build, p)))}"${p === current ? ' aria-current="page"' : ''}>${escapeHtml(label)}</a>`;
    const section = (s: NavSection, key: string): string => {
      const items = s.children
        .map((c) => (c.type === 'page' ? `<li>${link(c.path, c.title)}</li>` : `<li>${section(c, c.path ?? `${key}/${c.title}`)}</li>`))
        .join('\n');
      const heading = s.path !== null ? link(s.path, s.title) : escapeHtml(s.title);
      return `<details class="nav-section" data-section="${escapeHtml(key)}" open>\n<summary>${heading}</summary>\n<ul>\n${items}\n</ul>\n</details>`;
    };
    const top: string[] = [];
    if (build.nav.path !== null) top.push(`<li>${link(build.nav.path, 'Home')}</li>`);
    const sections: string[] = [];
    for (const c of build.nav.children) {
      if (c.type === 'page') top.push(`<li>${link(c.path, c.title)}</li>`);
      else sections.push(section(c, c.path ?? c.title));
    }
    if (hasUpdates) {
      const href = relativeHref(from, 'updates/index.html');
      top.push(`<li><a href="${escapeHtml(href)}"${current === null && from.startsWith('updates/') ? ' aria-current="page"' : ''}>Updates</a></li>`);
    }
    return `<ul class="nav-top">\n${top.join('\n')}\n</ul>\n${sections.join('\n')}`;
  };

  const tocHtml = (headings: { level: number; id: string; text: string }[]) => {
    const entries = headings.filter((h) => h.level === 2 || h.level === 3);
    if (entries.length < 3) return '';
    const items = entries.map((h) => `<li class="toc-h${h.level}"><a href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a></li>`).join('\n');
    return `<aside class="toc" aria-label="On this page">\n<p class="toc-title">On this page</p>\n<ul>\n${items}\n</ul>\n</aside>`;
  };

  const banner = (sourcePath: string) => {
    const list = diagsByFile.get(sourcePath);
    if (!list?.length) return '';
    return `<div class="diag-banner" role="note"><strong>${list.length} problem${list.length === 1 ? '' : 's'} on this page</strong><ul>${list
      .map((d) => `<li><code>${escapeHtml(formatDiagnostic(d))}</code></li>`)
      .join('')}</ul></div>`;
  };

  const shell = (from: string, title: string, description: string, nav: string, body: string, pager: string, toc: string, features: PageFeature[] = []) =>
    pageShell({
      scripts: features.includes('mermaid') && mermaidScript ? [relativeHref(from, '_assets/mermaid.js')] : [],
      title: escapeHtml(title),
      description: escapeHtml(description),
      siteName: escapeHtml(siteName),
      homeHref: escapeHtml(relativeHref(from, 'index.html')),
      assetsHref: escapeHtml(relativeHref(from, '_assets/site.css').replace(/site\.css$/, '')),
      nav,
      body,
      pager,
      toc,
      liveReload: Boolean(options.liveReload),
    });

  for (const page of build.pages) {
    const file = pageFile(build, page.path);
    const i = build.order.indexOf(page.path);
    const pagerLinks: string[] = [];
    for (const [cls, label, target] of [
      ['prev', 'Previous', i > 0 ? build.order[i - 1] : undefined],
      ['next', 'Next', i >= 0 && i + 1 < build.order.length ? build.order[i + 1] : undefined],
    ] as const) {
      if (target === undefined) continue;
      const t = build.pages.find((p) => p.path === target);
      if (!t) continue;
      pagerLinks.push(
        `<a class="${cls}" href="${escapeHtml(relativeHref(file, pageFile(build, target)))}" rel="${cls}"><span class="pager-label">${label}</span>${escapeHtml(target === '' ? 'Home' : t.title)}</a>`,
      );
    }
    const pager = pagerLinks.length ? `<nav class="pager" aria-label="Previous and next pages">\n${pagerLinks.join('\n')}\n</nav>` : '';
    const body = `${banner(page.sourcePath)}<article class="ak-content">\n${renderHtml(page.html, resolverFor(file))}</article>`;
    const title = page.path === '' ? siteName : `${page.title} · ${siteName}`;
    files.set(file, { kind: 'text', type: mimeOf(file), body: shell(file, title, page.summary, navHtml(file, page.path), body, pager, tocHtml(page.headings), page.features) });
  }

  if (hasUpdates) {
    const listFile = 'updates/index.html';
    const items = build.updates
      .map((u) => `<li><time datetime="${u.date}">${u.date}</time><a href="${escapeHtml(relativeHref(listFile, `updates/${u.slug}.html`))}">${escapeHtml(u.title)}</a>${u.summary ? `<br>${escapeHtml(u.summary)}` : ''}</li>`)
      .join('\n');
    files.set(listFile, {
      kind: 'text',
      type: mimeOf(listFile),
      body: shell(listFile, `Updates · ${siteName}`, 'Project updates', navHtml(listFile, null), `<article class="ak-content"><h1>Updates</h1>\n<ul class="update-list">\n${items}\n</ul></article>`, '', ''),
    });
    for (const u of build.updates) {
      const file = `updates/${u.slug}.html`;
      const html = renderHtml(u.html, resolverFor(file));
      const meta = `<p class="update-meta">${u.date}${u.tags.length ? ` · ${u.tags.map(escapeHtml).join(', ')}` : ''}</p>`;
      const withMeta = html.replace(/(<h1>[\s\S]*?<\/h1>\n?)/, `$1${meta}`);
      const body = `${banner(u.sourcePath)}<article class="ak-content">\n${withMeta === html ? meta + html : withMeta}</article>`;
      files.set(file, { kind: 'text', type: mimeOf(file), body: shell(file, `${u.title} · ${siteName}`, u.summary, navHtml(file, null), body, '', tocHtml(u.headings), u.features) });
    }
  }
  return { files };
}
