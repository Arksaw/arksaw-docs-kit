// A typed client for the site's read API (CONTRACT.md sections 8 and 9). Browser-safe: only
// `fetch`, `URL` and `URLSearchParams`.

import type {
  DocPageResponse,
  DocsIndex,
  MediaAsset,
  MediaItemDetail,
  MediaKind,
  MediaList,
  NoteDetail,
  NoteList,
  ProjectDetail,
  ProjectList,
  SearchResponse,
  Session,
  TagDetail,
  TagList,
  UpdateDetail,
  UpdateList,
} from './types';

export const API_BASE = '/api/v1';

export interface ClientOptions {
  /** The site, e.g. https://projects.arksaw.com. */
  baseUrl: string;
  /** Defaults to the global one. */
  fetch?: typeof fetch;
  /** A CLI token; omit for public reading (a browser on the site sends its session cookie). */
  token?: string;
}

/** A failed request. `status` is 0 when the site could not be reached. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    /** The API's `error` code, or `network_error`, `invalid_response`, `http_<status>`. */
    readonly code: string,
    message: string,
    readonly url: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface Paging {
  limit?: number;
  cursor?: string;
}

export interface Client {
  readonly baseUrl: string;
  /** True when requests carry a token. */
  readonly authenticated: boolean;
  /** GET any read endpoint by its path below /api/v1 (or a path starting with /api/v1), parsed as JSON. */
  get<T = unknown>(path: string, query?: Record<string, string | number | undefined>): Promise<T>;
  session(): Promise<Session>;
  projects(options?: { tag?: string }): Promise<ProjectList>;
  project(slug: string): Promise<ProjectDetail>;
  docs(slug: string): Promise<DocsIndex>;
  /** The docs home when `path` is empty or absent. */
  page(slug: string, path?: string, options?: { format?: 'html' | 'markdown' }): Promise<DocPageResponse>;
  /** The page's source file alone (`Accept: text/markdown`). */
  pageSource(slug: string, path?: string): Promise<string>;
  updates(slug: string, options?: Paging): Promise<UpdateList>;
  update(slug: string, updateSlug: string): Promise<UpdateDetail>;
  notes(options?: Paging): Promise<NoteList>;
  note(slug: string): Promise<NoteDetail>;
  tags(): Promise<TagList>;
  tag(tag: string): Promise<TagDetail>;
  search(query: string, options?: { project?: string; limit?: number }): Promise<SearchResponse>;
  media(slug: string, options?: { orphaned?: 'only' | 'exclude' }): Promise<MediaList>;
  mediaItem(slug: string, kind: MediaKind | string, assetSlug: string): Promise<MediaItemDetail>;
  mediaAsset(slug: string, assetId: string): Promise<MediaAsset>;
  openapi(): Promise<Record<string, unknown>>;
}

const seg = encodeURIComponent;

/** Normalise a site URL: http(s) only, no trailing slash, no query or fragment. */
export function normaliseSite(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new TypeError(`invalid site URL ${JSON.stringify(raw)}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new TypeError(`site URL must be http(s): ${raw}`);
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** Resolve a path below /api/v1 to a path that starts with /api/v1; refuses absolute URLs and "..". */
export function apiPath(path: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//')) throw new TypeError('give a path on the site, not a URL');
  let p = path.startsWith('/') ? path : `/${path}`;
  if (!p.startsWith(`${API_BASE}/`) && p !== API_BASE) p = `${API_BASE}${p}`;
  const pathname = p.split(/[?#]/)[0]!;
  if (pathname.split('/').some((s) => s === '..' || s === '.' || /^%2e%2e$/i.test(s))) throw new TypeError('the path may not contain . or .. segments');
  return p;
}

export function createClient(options: ClientOptions): Client {
  const baseUrl = normaliseSite(options.baseUrl);
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const token = options.token || undefined;

  async function send(path: string, query: Record<string, string | number | undefined> | undefined, accept: string): Promise<Response> {
    const p = apiPath(path);
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== '') qs.set(k, String(v));
    const q = qs.toString();
    const url = `${baseUrl}${p}${q ? (p.includes('?') ? '&' : '?') + q : ''}`;
    const headers: Record<string, string> = { Accept: accept };
    if (token) headers.Authorization = `Bearer ${token}`;
    let res: Response;
    try {
      res = await doFetch(url, { method: 'GET', headers });
    } catch (err) {
      const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : err instanceof Error ? err.message : String(err);
      throw new ApiError(0, 'network_error', `cannot reach ${baseUrl}${cause ? `: ${cause}` : ''}`, url);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let body: { error?: unknown; message?: unknown } = {};
      try {
        body = JSON.parse(text) as typeof body;
      } catch {
        /* not JSON */
      }
      const code = typeof body?.error === 'string' ? body.error : `http_${res.status}`;
      const message = typeof body?.message === 'string' ? body.message : `${res.status} ${res.statusText || 'request failed'}`.trim();
      throw new ApiError(res.status, code, message, url);
    }
    return res;
  }

  async function get<T>(path: string, query?: Record<string, string | number | undefined>): Promise<T> {
    const res = await send(path, query, 'application/json');
    const text = await res.text();
    try {
      return JSON.parse(text) as T;
    } catch {
      const type = res.headers.get('content-type')?.split(';')[0] || 'no content type';
      throw new ApiError(res.status, 'invalid_response', `${baseUrl} answered with ${type}, not JSON; is it an Arksaw site?`, res.url || path);
    }
  }

  return {
    baseUrl,
    authenticated: Boolean(token),
    get,
    session: () => get('/session'),
    projects: (o = {}) => get('/projects', { tag: o.tag }),
    project: (slug) => get(`/projects/${seg(slug)}`),
    docs: (slug) => get(`/projects/${seg(slug)}/docs`),
    page: (slug, path = '', o = {}) => get(`/projects/${seg(slug)}/docs/page`, { path, format: o.format }),
    pageSource: async (slug, path = '') => {
      const qs = path ? `?path=${seg(path)}` : '';
      return (await send(`/projects/${seg(slug)}/docs/page${qs}`, undefined, 'text/markdown')).text();
    },
    updates: (slug, o = {}) => get(`/projects/${seg(slug)}/updates`, { limit: o.limit, cursor: o.cursor }),
    update: (slug, updateSlug) => get(`/projects/${seg(slug)}/updates/${seg(updateSlug)}`),
    notes: (o = {}) => get('/notes', { limit: o.limit, cursor: o.cursor }),
    note: (slug) => get(`/notes/${seg(slug)}`),
    tags: () => get('/tags'),
    tag: (tag) => get(`/tags/${seg(tag)}`),
    search: (q, o = {}) => get('/search', { q, project: o.project, limit: o.limit }),
    media: (slug, o = {}) => get(`/projects/${seg(slug)}/media`, { orphaned: o.orphaned }),
    mediaItem: (slug, kind, assetSlug) => get(`/projects/${seg(slug)}/media/${seg(kind)}/${seg(assetSlug)}`),
    mediaAsset: (slug, assetId) => get(`/projects/${seg(slug)}/media/${seg(assetId)}`),
    openapi: () => get('/openapi.json'),
  };
}
