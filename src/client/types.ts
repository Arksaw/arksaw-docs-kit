// Response shapes of the site's read API (CONTRACT.md sections 8 and 9). Self-contained: the
// client entry point must not pull in the compiler, so the few shared types are repeated here.

export type PageFeature = 'mermaid';

export interface Heading {
  level: 2 | 3 | 4;
  id: string;
  text: string;
}

export interface NavSection {
  title: string;
  path: string | null;
  children: NavNode[];
}

export type NavNode = { type: 'page'; title: string; path: string } | ({ type: 'section' } & NavSection);

export interface Session {
  user: null | { name: string; admin: true };
}

export interface ProjectSummary {
  slug: string;
  name: string;
  description: string;
  started: string;
  tags: string[];
  visibility: 'public' | 'private';
  hasDocs: boolean;
  updatedAt: string;
  url: string;
}

export interface ProjectList {
  projects: ProjectSummary[];
}

export interface DocsSummary {
  pageCount: number;
  commit: string;
  publishedAt: string;
  url: string;
}

export interface UpdateSummary {
  slug: string;
  title: string;
  date: string;
  summary: string;
  tags: string[];
  url: string;
}

export interface ProjectDetail extends ProjectSummary {
  docs: DocsSummary | null;
  updates: UpdateSummary[];
  related: ProjectSummary[];
  orphanedMedia: MediaItemSummary[];
}

export interface PageSummary {
  path: string;
  title: string;
  summary: string;
}

export interface DocsIndex {
  nav: NavSection;
  order: string[];
  pages: PageSummary[];
  commit: string;
  publishedAt: string;
}

export interface PageLink {
  path: string;
  title: string;
}

export interface DocPageResponse {
  path: string;
  title: string;
  summary: string;
  headings: Heading[];
  features: PageFeature[];
  /** Absent with `format: 'markdown'`. */
  html?: string;
  /** Absent with `format: 'html'`. */
  markdown?: string;
  sourcePath: string;
  previous: PageLink | null;
  next: PageLink | null;
  orphanedMedia: MediaItemSummary[];
  url: string;
}

export interface UpdateList {
  updates: UpdateSummary[];
  nextCursor: string | null;
}

export interface UpdateDetail extends UpdateSummary {
  headings: Heading[];
  features: PageFeature[];
  html: string;
  markdown: string;
}

export interface NoteSummary extends UpdateSummary {
  project: string | null;
}

export interface NoteList {
  notes: NoteSummary[];
  nextCursor: string | null;
}

export type NoteDetail = UpdateDetail & { project: string | null };

export interface TagCount {
  tag: string;
  /** Number of projects with the tag. */
  projects: number;
  /** Number of notes with the tag. */
  notes: number;
}

export interface TagList {
  tags: TagCount[];
}

export interface TagDetail {
  tag: string;
  projects: ProjectSummary[];
  notes: NoteSummary[];
}

export interface SearchResult {
  project: string;
  type: 'page' | 'update';
  /** `DocPage.path` for a page ("" for the docs home); the update slug for an update. */
  path: string;
  title: string;
  /** Plain text; the match is marked with `**…**`. */
  snippet: string;
  url: string;
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
}

export type MediaKind = 'image' | 'video' | 'diagram' | 'mermaid' | 'openapi';

export interface MediaUsage {
  in: 'page' | 'update';
  /** `DocPage.path` or the update slug. */
  path: string;
  alt: string;
  caption: string;
}

export interface ImageSource {
  src: string;
  type: string;
  width: number;
}

/** How to show one version of an item; which fields are set depends on the kind. */
export interface MediaVersionFields {
  sha256: string;
  commit: string;
  publishedAt: string;
  usages: MediaUsage[];
  /** image, diagram (sanitised SVG), openapi, and a video whose file is kept. */
  src?: string;
  /** image renditions. */
  sources?: ImageSource[];
  /** video. */
  poster?: string;
  /** mermaid source. */
  content?: string;
}

export interface MediaItemSummary extends MediaVersionFields {
  kind: MediaKind;
  slug: string;
  /** Number of versions. */
  versions: number;
  orphaned: boolean;
  orphanedAt?: string;
  lastUsages?: MediaUsage[];
  /** The item's history page on the site. */
  url: string;
}

export interface MediaList {
  /** The project slug. */
  project: string;
  items: MediaItemSummary[];
}

export interface MediaItemDetail extends Omit<MediaItemSummary, 'versions'> {
  /** Newest first. */
  versions: MediaVersionFields[];
}

/** The by-id media endpoint, unchanged from before the read API; its shape is the site's. */
export type MediaAsset = Record<string, unknown>;
