// renderHtml: resolve the compiler's placeholders (CONTRACT.md section 4) into final markup.
//
// The input is the compiler's own output, in which every attribute value is escaped and all text
// has '"' and '<' escaped, so these patterns can only match the placeholders the compiler wrote.

import type { ResolvedMedia, Resolver } from './types';
import { escapeHtml, unescapeHtml } from './util';

const LINK = /(<a\s[^>]*?\bhref=")(page|update):([^"#]*)((?:#[^"]*)?)"/g;
const MEDIA = /<arksaw-media\s([^>]*)><\/arksaw-media>/g;
const ATTR = /([a-z][a-z0-9-]*)="([^"]*)"/g;

/** Refuse script-bearing URLs even from a host resolver. */
function safeUrl(url: string): string {
  const compact = url.replace(/[\u0000- ]/g, '').toLowerCase();
  return /^(javascript|vbscript|data:text\/html)/.test(compact) ? '#' : url;
}

function attr(name: string, value: string | number | undefined): string {
  return value === undefined || value === '' ? '' : ` ${name}="${escapeHtml(String(value))}"`;
}

function dims(m: ResolvedMedia): string {
  return attr('width', m.width && m.width > 0 ? Math.round(m.width) : undefined) + attr('height', m.height && m.height > 0 ? Math.round(m.height) : undefined);
}

function figure(cls: string, inner: string, caption: string, asset: string): string {
  return `<figure class="ak-figure ${cls}"${asset}>${inner}${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''}</figure>`;
}

function renderMedia(attrs: Record<string, string>, resolver: Resolver): string {
  const sha256 = attrs.sha256 ?? '';
  const kind = attrs.kind === 'video' ? 'video' : 'image';
  const alt = attrs.alt ?? '';
  const caption = attrs.caption ?? '';
  const resolved = resolver.media({ sha256, kind });
  // Links the figure to the item's history (CONTRACT.md section 4).
  const asset = attrs.slug ? ` data-ak-asset="${escapeHtml(`${kind}/${attrs.slug}`)}"` : '';

  if (!resolved) {
    const label = `Missing ${kind}${alt ? `: ${alt}` : ''}`;
    const wrapped = kind === 'video' || caption;
    const marker = `<span class="ak-missing" role="img" aria-label="${escapeHtml(label)}" data-sha256="${escapeHtml(sha256)}"${wrapped ? '' : asset}>${escapeHtml(label)}</span>`;
    return wrapped ? figure(kind === 'video' ? 'ak-video' : 'ak-photo', marker, caption, asset) : marker;
  }

  if (kind === 'video') {
    const video =
      `<video class="ak-video-player" controls preload="metadata" playsinline` +
      attr('src', safeUrl(resolved.src)) +
      attr('poster', resolved.poster ? safeUrl(resolved.poster) : undefined) +
      dims(resolved) +
      attr('aria-label', alt) +
      `></video>`;
    return figure('ak-video', video, caption, asset);
  }

  const sources = (resolved.sources ?? []).filter((s) => s.src && s.width > 0);
  const srcset = sources.length ? sources.map((s) => `${safeUrl(s.src).replace(/[\s,]/g, encodeURIComponent)} ${Math.round(s.width)}w`).join(', ') : '';
  const img =
    `<img class="ak-image"` +
    attr('src', safeUrl(resolved.src)) +
    ` alt="${escapeHtml(alt)}"` +
    dims(resolved) +
    attr('srcset', srcset) +
    (srcset ? ' sizes="(max-width: 48rem) 100vw, 48rem"' : '') +
    ` loading="lazy" decoding="async"${caption ? '' : asset}>`;
  return caption ? figure('ak-photo', img, caption, asset) : img;
}

/**
 * Replace page and update link placeholders with the resolver's URLs, and media placeholders
 * with final figure, image and video markup. A null from `resolver.media` renders a visible
 * "missing media" marker.
 */
export function renderHtml(html: string, resolver: Resolver): string {
  return html
    .replace(LINK, (_m, before: string, kind: string, target: string, fragment: string) => {
      const value = unescapeHtml(target);
      const url = kind === 'page' ? resolver.page(value) : resolver.update(value);
      return `${before}${escapeHtml(safeUrl(url))}${fragment}"`;
    })
    .replace(MEDIA, (_m, raw: string) => {
      const attrs: Record<string, string> = {};
      for (const [, name, value] of raw.matchAll(ATTR)) attrs[name!] = unescapeHtml(value!);
      return renderMedia(attrs, resolver);
    });
}
