// An in-process stand-in for arksaw-site's read API (CONTRACT.md sections 8 and 9), with one public
// project, one private project and enough content to exercise every read command.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type {
  DocPageResponse,
  DocsIndex,
  MediaItemDetail,
  MediaItemSummary,
  NoteSummary,
  ProjectDetail,
  ProjectSummary,
  SearchResult,
  UpdateDetail,
} from '../src/client';

export const SHA = '0123456789abcdef0123456789abcdef01234567';

export class FakeReadSite {
  server!: Server;
  url = '';
  /** Valid CLI tokens. */
  tokens = new Set<string>(['arksaw_cli_good']);
  /** Every request: method, path with query, Authorization and Accept headers. */
  requests: { method: string; path: string; auth?: string; accept?: string; userAgent?: string }[] = [];
  /** Answer every request with an HTML page and this status. */
  html: number | null = null;
  /** Answer a request (path with query) with this JSON body (status 200) instead of the content below. */
  override: ((path: string) => unknown) | null = null;
  /** Answer search with 503 busy. */
  busy = false;

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      try {
        this.handle(req, res);
      } catch (err) {
        this.json(res, 500, { error: 'internal', message: String(err) });
      }
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', () => resolve()));
    const address = this.server.address();
    this.url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private json(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }).end(JSON.stringify(body));
  }

  private notFound(res: ServerResponse, what: string): void {
    this.json(res, 404, { error: 'not_found', message: `${what} not found` });
  }

  summary(slug: string): ProjectSummary {
    const priv = slug === 'secret';
    return {
      slug,
      name: priv ? 'Secret' : slug === 'docs-kit' ? 'Docs kit' : 'Quad',
      description: priv ? 'A private project.' : slug === 'docs-kit' ? 'The shared documentation toolkit for Arksaw projects.' : 'A small FPV quad.',
      started: '2026-01-05',
      tags: slug === 'quad' ? ['hardware'] : ['tooling'],
      visibility: priv ? 'private' : 'public',
      hasDocs: slug !== 'quad',
      updatedAt: '2026-11-30T10:00:00Z',
      url: `${this.url}/projects/${slug}`,
    };
  }

  docsIndex(): DocsIndex {
    return {
      nav: {
        title: 'Docs kit',
        path: '',
        children: [
          { type: 'page', title: 'CLI reference', path: 'cli' },
          {
            type: 'section',
            title: 'Format',
            path: 'format',
            children: [
              { type: 'page', title: 'Pages', path: 'format/pages' },
              { type: 'page', title: 'Media', path: 'format/media' },
            ],
          },
          { type: 'section', title: 'Notes', path: null, children: [{ type: 'page', title: 'First note', path: 'notes/first' }] },
        ],
      },
      order: ['', 'cli', 'format', 'format/pages', 'format/media', 'notes/first', 'hidden'],
      pages: [
        { path: '', title: 'Docs kit', summary: 'What the kit is.' },
        { path: 'cli', title: 'CLI reference', summary: 'Every arksaw-docs command and option.' },
        { path: 'format', title: 'Format', summary: 'How pages are written.' },
        { path: 'format/pages', title: 'Pages', summary: 'Front matter and headings.' },
        { path: 'format/media', title: 'Media', summary: 'Images, video and diagrams, with alt text and captions.' },
        { path: 'notes/first', title: 'First note', summary: 'A note.' },
        { path: 'hidden', title: 'Hidden', summary: 'Not in the navigation.' },
      ],
      commit: SHA,
      publishedAt: '2026-11-30T10:00:00Z',
    };
  }

  page(path: string, format: string | null): DocPageResponse | null {
    const meta = this.docsIndex().pages.find((p) => p.path === path);
    if (!meta) return null;
    const page: DocPageResponse = {
      ...meta,
      headings: [],
      features: [],
      html: `<h1>${meta.title}</h1>`,
      markdown: `---\nsummary: ${meta.summary}\n---\n# ${meta.title}\n\nBody of ${path || 'home'}.\n`,
      sourcePath: `docs/${path || 'index'}.md`,
      previous: null,
      next: null,
      orphanedMedia: [],
      url: `${this.url}/projects/docs-kit/docs/${path}`,
    };
    if (format === 'markdown') delete page.html;
    if (format === 'html') delete page.markdown;
    return page;
  }

  updates(): UpdateDetail[] {
    return [3, 2, 1].map((n) => ({
      slug: `2026-11-0${n}-update-${n}`,
      title: `Update ${n}`,
      date: `2026-11-0${n}`,
      summary: `Summary of update ${n}.`,
      tags: n === 3 ? ['milestone', 'tooling'] : n === 1 ? ['milestone'] : [],
      url: `${this.url}/notes/update-${n}`,
      headings: [],
      features: [],
      html: `<p>Update ${n}</p>`,
      markdown: n === 2 ? null : `# Update ${n}\n\nText ${n}.`,
      orphanedMedia: [],
    }));
  }

  /** Every note: docs-kit's updates, as the site names them, and one that belongs to no project. */
  notes(): NoteSummary[] {
    const updates = this.updates().map(({ slug, title, date, summary, tags, url }) => ({ slug: `docs-kit--${slug}`, title, date, summary, tags, url, project: 'docs-kit' }));
    return [...updates, { slug: 'hello', title: 'Hello', date: '2026-10-01', summary: '', tags: ['milestone'], url: `${this.url}/notes/hello`, project: null }];
  }

  mediaItems(): MediaItemSummary[] {
    return [
      {
        kind: 'image',
        slug: 'wiring',
        versions: 2,
        orphaned: false,
        sha256: 'ab'.repeat(32),
        commit: SHA,
        publishedAt: '2026-11-30T10:00:00Z',
        usages: [
          { in: 'page', path: 'format/media', alt: 'The wiring', caption: 'How it connects', title: 'Media', url: `${this.url}/projects/docs-kit/docs/format/media` },
          { in: 'page', path: 'format/media', alt: 'Again', caption: '', title: 'Media', url: `${this.url}/projects/docs-kit/docs/format/media` },
        ],
        mimeType: 'image/png',
        id: 'a1',
        src: `${this.url}/media/ab.png`,
        sources: [{ src: `${this.url}/media/ab-800.webp`, type: 'image/webp', width: 800 }],
        url: `${this.url}/projects/docs-kit/media/image/wiring`,
      },
      {
        kind: 'mermaid',
        slug: 'old-flow',
        versions: 1,
        orphaned: true,
        orphanedAt: '2026-11-20T10:00:00Z',
        lastUsages: [{ in: 'update', path: '2026-11-01-update-1', alt: '', caption: 'Flow', title: 'Update 1', url: null }],
        mimeType: 'text/vnd.mermaid',
        id: 'a2',
        sha256: 'cd'.repeat(32),
        commit: SHA,
        publishedAt: '2026-11-10T10:00:00Z',
        usages: [],
        content: 'graph TD\n  A-->B\n',
        url: `${this.url}/projects/docs-kit/media/mermaid/old-flow`,
      },
    ];
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? '/', this.url);
    const p = url.pathname;
    const auth = req.headers.authorization;
    this.requests.push({
      method: req.method ?? '',
      path: `${p}${url.search}`,
      ...(auth ? { auth } : {}),
      ...(req.headers.accept ? { accept: req.headers.accept } : {}),
      ...(req.headers['user-agent'] ? { userAgent: req.headers['user-agent'] } : {}),
    });
    if (this.override) {
      const body = this.override(`${p}${url.search}`);
      if (body !== undefined) return this.json(res, 200, body);
    }
    if (this.html !== null) {
      res.writeHead(this.html, { 'Content-Type': 'text/html' }).end('<html><body>Bad gateway</body></html>');
      return;
    }
    if (req.method !== 'GET') return this.json(res, 405, { error: 'method_not_allowed', message: 'read API is GET only' });
    const token = /^Bearer (.+)$/.exec(auth ?? '')?.[1];
    if (auth !== undefined && (!token || !this.tokens.has(token))) {
      return this.json(res, 401, { error: 'unauthenticated', message: 'the token is invalid or expired' });
    }
    const signedIn = Boolean(token);
    const visible = (slug: string) => ['docs-kit', 'quad'].includes(slug) || (slug === 'secret' && signedIn);
    const q = url.searchParams;

    if (p === '/api/v1/session') return this.json(res, 200, { user: signedIn ? { name: 'Admin', admin: true } : null });
    if (p === '/api/v1/projects') {
      const all = ['docs-kit', 'quad', 'secret'].filter(visible).map((s) => this.summary(s));
      const tag = q.get('tag');
      return this.json(res, 200, { projects: tag ? all.filter((x) => x.tags.includes(tag)) : all });
    }
    if (p === '/api/v1/search') {
      const query = q.get('q') ?? '';
      if (this.busy) return this.json(res, 503, { error: 'busy', message: 'search is busy' });
      if (!query.trim()) return this.json(res, 400, { error: 'invalid_query', message: 'q is empty' });
      const results: SearchResult[] = [
        { project: 'docs-kit', type: 'page', path: 'format/media', title: 'Media', snippet: 'Write **alt text** and a\ncaption for every image.', url: `${this.url}/projects/docs-kit/docs/format/media` },
        { project: 'docs-kit', type: 'page', path: '', title: 'Docs kit', snippet: 'The kit checks **alt text**.', url: `${this.url}/projects/docs-kit/docs` },
        { project: 'docs-kit', type: 'update', path: '2026-11-03-update-3', title: 'Update 3', snippet: "Added **alt text** checks; it's done.", url: `${this.url}/notes/update-3` },
      ];
      if (signedIn) results.push({ project: 'secret', type: 'page', path: 'plan', title: 'Plan', snippet: 'Secret **alt text**.', url: `${this.url}/projects/secret/docs/plan` });
      const filtered = results.filter((r) => !q.get('project') || r.project === q.get('project'));
      if (query === 'nothing') return this.json(res, 200, { query, results: [] });
      return this.json(res, 200, { query, results: filtered.slice(0, Number(q.get('limit') ?? 20)) });
    }
    const tm = /^\/api\/v1\/tags(?:\/([^/]+))?$/.exec(p);
    if (tm) {
      const projects = ['docs-kit', 'quad', 'secret'].filter(visible).map((s) => this.summary(s));
      const tagged = (tag: string) => ({ projects: projects.filter((x) => x.tags.includes(tag)), notes: this.notes().filter((n) => n.tags.includes(tag)) });
      if (tm[1] === undefined) {
        const names = [...new Set([...projects, ...this.notes()].flatMap((x) => x.tags))].sort();
        return this.json(res, 200, { tags: names.map((tag) => ({ tag, projects: tagged(tag).projects.length, notes: tagged(tag).notes.length })) });
      }
      const tag = decodeURIComponent(tm[1]);
      const found = tagged(tag);
      return found.projects.length || found.notes.length ? this.json(res, 200, { tag, ...found }) : this.notFound(res, `tag ${tag}`);
    }

    const m = /^\/api\/v1\/projects\/([^/]+)(\/.*)?$/.exec(p);
    if (!m) return this.notFound(res, p);
    const slug = decodeURIComponent(m[1]!);
    const sub = m[2] ?? '';
    if (!visible(slug)) return this.notFound(res, `project ${slug}`);

    if (sub === '') {
      const detail: ProjectDetail = {
        ...this.summary(slug),
        docs: slug === 'quad' ? null : { pageCount: 7, commit: SHA, publishedAt: '2026-11-30T10:00:00Z', url: `${this.url}/projects/${slug}/docs` },
        updates: slug === 'docs-kit' ? this.updates().map(({ slug: s, title, date, summary, tags, url: u }) => ({ slug: s, title, date, summary, tags, url: u })) : [],
        related: slug === 'docs-kit' ? [this.summary('quad')] : [],
        orphanedMedia: slug === 'docs-kit' ? [this.mediaItems()[1]!] : [],
      };
      return this.json(res, 200, detail);
    }
    if (slug !== 'docs-kit') return this.notFound(res, `${slug}${sub}`);
    if (sub === '/docs') return this.json(res, 200, this.docsIndex());
    if (sub === '/docs/page') {
      const page = this.page(q.get('path') ?? '', q.get('format'));
      if (!page) return this.notFound(res, `page ${q.get('path')}`);
      if (req.headers.accept === 'text/markdown') {
        res.writeHead(200, { 'Content-Type': 'text/markdown' }).end(this.page(q.get('path') ?? '', null)!.markdown);
        return;
      }
      return this.json(res, 200, page);
    }
    if (sub === '/updates') {
      const all = this.updates().map(({ slug: s, title, date, summary, tags, url: u }) => ({ slug: s, title, date, summary, tags, url: u }));
      const start = Number(q.get('cursor') ?? 0);
      const limit = Number(q.get('limit') ?? 20);
      const page = all.slice(start, start + limit);
      return this.json(res, 200, { updates: page, nextCursor: start + limit < all.length ? String(start + limit) : null });
    }
    const um = /^\/updates\/([^/]+)$/.exec(sub);
    if (um) {
      const u = this.updates().find((x) => x.slug === decodeURIComponent(um[1]!));
      return u ? this.json(res, 200, u) : this.notFound(res, `update ${um[1]}`);
    }
    if (sub === '/media') {
      const o = q.get('orphaned');
      const items = this.mediaItems().filter((i) => (o === 'only' ? i.orphaned : o === 'exclude' ? !i.orphaned : true));
      return this.json(res, 200, { project: slug, items, truncated: false });
    }
    const mm = /^\/media\/([^/]+)\/([^/]+)$/.exec(sub);
    if (mm) {
      const item = this.mediaItems().find((i) => i.kind === mm[1] && i.slug === decodeURIComponent(mm[2]!));
      if (!item) return this.notFound(res, `media ${mm[1]}/${mm[2]}`);
      const { versions: _n, ...rest } = item;
      const usages = item.usages.map(({ in: i, path, alt, caption, title }) => ({ in: i, path, alt, caption, title }));
      const current = {
        number: item.slug === 'wiring' ? 3 : 1,
        current: true,
        purged: false as const,
        mimeType: item.mimeType,
        sha256: item.sha256,
        commit: item.commit,
        publishedAt: item.publishedAt,
        usages,
        ...(item.src ? { src: item.src } : {}),
        ...(item.content ? { content: item.content } : {}),
      };
      const detail: MediaItemDetail = {
        ...rest,
        versions:
          item.slug === 'wiring'
            ? [
                current,
                { number: 2, current: false, purged: true, purgedAt: '2026-11-15T10:00:00Z' },
                { number: 1, current: false, purged: false, mimeType: 'image/png', sha256: 'ef'.repeat(32), commit: 'f'.repeat(40), publishedAt: '2026-11-01T10:00:00Z', usages: [{ in: 'page', path: 'format/media', alt: 'Old wiring', caption: '', title: 'Media' }], src: `${this.url}/media/ef.png` },
              ]
            : [current],
      };
      return this.json(res, 200, detail);
    }
    return this.notFound(res, `${slug}${sub}`);
  }
}
