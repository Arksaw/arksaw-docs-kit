// The library's public types. These follow CONTRACT.md section 3 exactly; Manifest is the parsed
// arksaw.yaml with defaults filled in (CONTRACT.md section 2).

export const FORMAT_VERSION = 1 as const;

export interface Manifest {
  arksaw: 1;
  project: {
    slug: string;
    name: string;
    description: string;
    /** ISO date, YYYY-MM-DD. */
    started: string;
    tags: string[];
  };
  /** Docs folder, relative to the project root. Default "docs". */
  docs: string;
  /** Updates folder, relative to the project root. Default "updates". */
  updates: string;
}

export interface CompileOptions {
  /** Include pages and updates with `draft: true`. Default false. */
  includeDrafts?: boolean;
}

export interface Build {
  formatVersion: 1;
  /** True when there is no error-severity diagnostic. */
  ok: boolean;
  manifest: Manifest;
  pages: DocPage[];
  /** The root section. */
  nav: NavSection;
  /** Page paths in reading order (for previous/next). */
  order: string[];
  /** Newest first. */
  updates: Update[];
  /** Every media file any page or update references. */
  assets: AssetRef[];
  diagnostics: Diagnostic[];
}

export interface DocPage {
  /** URL path below the docs root: "" for the docs home, "research" for research/index.md. */
  path: string;
  /** Relative to the project root, e.g. "docs/research/x.md". */
  sourcePath: string;
  title: string;
  summary: string;
  /** Placeholder HTML (CONTRACT.md section 4). */
  html: string;
  /** h2-h4, for the on-page contents. */
  headings: Heading[];
  frontMatter: Record<string, unknown>;
}

export interface Heading {
  level: 2 | 3 | 4;
  id: string;
  text: string;
}

export interface NavSection {
  title: string;
  /** Path of the section's index page, if it has one. */
  path: string | null;
  /** Already in display order. */
  children: NavNode[];
}

export type NavNode = { type: 'page'; title: string; path: string } | ({ type: 'section' } & NavSection);

export interface Update {
  slug: string;
  sourcePath: string;
  title: string;
  /** ISO date. */
  date: string;
  summary: string;
  tags: string[];
  /** Placeholder HTML. */
  html: string;
  headings: Heading[];
}

export interface AssetRef {
  /** Identity of the asset everywhere in the contract. */
  sha256: string;
  kind: 'image' | 'video';
  mimeType: string;
  bytes: number;
  /** Path a page would reference, relative to the project root. */
  sourcePath: string;
  /** True: the file is at sourcePath. False: pointer only. */
  inBundle: boolean;
  /** Set when inBundle is false (from the .ref file). */
  assetId?: string;
  /** Every place the asset is shown, in build order. */
  usages: AssetUsage[];
}

/**
 * One appearance of an asset in a page or an update. The same asset used twice (on two pages, or
 * twice on one) has two usages, each with its own text.
 */
export interface AssetUsage {
  in: 'page' | 'update';
  /** DocPage.path when `in` is "page", Update.slug when "update". */
  path: string;
  /** Plain text, "" when the source gives none. */
  alt: string;
  /** Plain text, "" when the source gives none. */
  caption: string;
  /** 0-based position among the media in that page or update. */
  index: number;
}

export interface Diagnostic {
  severity: 'error' | 'warning';
  /** Stable, e.g. "link.broken", "schema.heading.missing". */
  code: string;
  message: string;
  /** Relative to the project root. */
  file: string;
  line?: number;
}

export interface Resolver {
  /** URL of a docs page, without fragment. */
  page(path: string): string;
  /** URL of an update. */
  update(slug: string): string;
  media(ref: { sha256: string; kind: 'image' | 'video' }): ResolvedMedia | null;
}

export interface ResolvedMedia {
  /** Default rendition. */
  src: string;
  width?: number;
  height?: number;
  /** Images: becomes srcset. */
  sources?: { src: string; width: number }[];
  /** Videos. */
  poster?: string;
}
