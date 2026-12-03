import { statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import type { AssetRef, Build, CompileOptions, DocPage, Heading, Manifest, NavNode, NavSection, PageFeature, Update } from '../types';
import { FORMAT_VERSION } from '../types';
import { compareStrings, compareTuples, Diagnostics, escapeHtml, humanize, isIsoDate, SLUG, slugify, unescapeHtml } from '../util';
import { parseSectionConfig, validatePage, type SectionConfig } from '../schema/schema';
import { folderLinkMessage, ProjectBounds } from './bounds';
import { loadManifest } from './manifest';
import {
  assignHeadingIds,
  findRawHtml,
  findTitle,
  firstParagraph,
  inlineChildren,
  parseDirectiveAttributes,
  parseMarkdown,
  plainText,
  renderTokens,
  standaloneImage,
  type DirectiveMeta,
  type HeadingInfo,
  type Token,
} from './markdown';
import { assetSlug, isDirectory, MediaResolver, textAssetType, type ResolvedAsset } from './media';
import { renderOpenApi, type OpenApiProblem } from './openapi';
import { inlineSvg } from './svg';
import { parseYaml, splitFrontMatter } from './yaml';

export const SECTION_FILE = '_section.yaml';
/** Largest HTML a page or update may compile to. */
export const MAX_PAGE_HTML = 10_000_000;
/** Largest HTML all pages and updates of a project may compile to together. */
export const MAX_PROJECT_HTML = 64_000_000;
/** Most ::openapi references on one page. */
export const MAX_OPENAPI_PER_PAGE = 5;
/** Mermaid's own limit (its maxTextSize): it refuses to draw a longer source. */
export const MAX_MERMAID_CHARS = 50_000;
const UNORDERED = 1_000_000;
const UPDATE_NAME = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
const ALLOWED_SCHEMES = new Set(['http', 'https', 'mailto']);

interface Source {
  kind: 'doc' | 'update';
  /** Project-relative POSIX path of the .md file. */
  rel: string;
  /** Project-relative folder holding it. */
  dirRel: string;
  fileName: string;
  frontMatter: Record<string, unknown>;
  fieldLine(key: string): number | undefined;
  /** Lines before the Markdown body (front matter). */
  offset: number;
  lastLine: number;
  tokens: Token[];
  title: string;
  headings: HeadingInfo[];
  ids: Set<string>;
  summary: string;
  navOrder: number;
  // docs only
  path: string;
  sectionKey: string;
  isIndex: boolean;
  // updates only
  slug: string;
  date: string;
  tags: string[];
  /** Rendered placeholder HTML. */
  html: string;
  /** Assets shown, in document order (read back from `html`). */
  usages: Usage[];
  features: Set<PageFeature>;
}

interface Usage {
  key: string;
  sha256: string;
  alt: string;
  caption: string;
}

/** Where an asset is defined: a file, or a fenced block in a page. */
interface AssetOrigin {
  /** Distinguishes definitions: the file's path, or the page's path and line. */
  id: string;
  file: string;
  line?: number;
}

interface Section {
  /** Folder path relative to the docs folder, "" for the root. */
  key: string;
  title: string;
  order: number;
  config: SectionConfig;
  pages: Source[];
  children: Section[];
  index: Source | null;
}

type Item = { kind: 'page'; page: Source } | { kind: 'section'; section: Section };

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * True when a project-relative path goes through a folder or file the bundle never carries: a
 * name starting with "." or a node_modules folder.
 */
export function hasUnpublishedSegment(rel: string): boolean {
  return rel.split('/').some((seg) => (seg.startsWith('.') && seg !== '.' && seg !== '..') || seg === 'node_modules');
}

function within(rel: string, folder: string): boolean {
  return rel === folder || rel.startsWith(`${folder}/`);
}

async function walk(root: string, dirRel: string, out: { md: string[]; sections: string[]; other: string[] }): Promise<void> {
  let entries;
  try {
    entries = await readdir(path.join(root, dirRel), { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => compareStrings(a.name, b.name));
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const rel = `${dirRel}/${e.name}`;
    if (e.isDirectory()) await walk(root, rel, out);
    else if (e.isFile()) {
      if (e.name === SECTION_FILE) out.sections.push(rel);
      else if (e.name.toLowerCase().endsWith('.md')) out.md.push(rel);
      else out.other.push(rel);
    }
  }
}

/** Compile a project. Never throws for content problems; throws for I/O failures or a missing manifest. */
export async function compileProject(rootDir: string, options: CompileOptions = {}): Promise<Build> {
  const root = path.resolve(rootDir);
  const diags = new Diagnostics();
  const manifest = await loadManifest(root, diags);
  const compiler = new Compiler(root, manifest, diags, options);
  return compiler.run();
}

class Compiler {
  private readonly media: MediaResolver;
  private readonly bounds: ProjectBounds;
  private readonly docs: Source[] = [];
  private readonly updates: Source[] = [];
  private readonly docsByRel = new Map<string, Source>();
  private readonly updatesByRel = new Map<string, Source>();
  private readonly drafts = new Set<string>();
  private readonly sectionConfigs = new Map<string, SectionConfig>();
  /** Referenced assets by "<kind>/<slug>", the item's identity. */
  private readonly assets = new Map<string, ResolvedAsset>();
  private readonly origins = new Map<string, AssetOrigin>();
  private readonly duplicates = new Set<string>();
  /** Alt text and caption of figures that are not placeholders, by data-ak-u marker. */
  private readonly notes: { alt: string; caption: string; key: string; sha256: string }[] = [];
  /** Each OpenAPI file rendered once (CONTRACT.md section 4). */
  /**
   * Each OpenAPI file rendered once: HTML with a placeholder where each heading id goes, the
   * headings in order with the id each gets on a page where none collides, and the problems.
   */
  private readonly openApiCache = new Map<string, { template: string; problems: OpenApiProblem[]; headings: { level: 2 | 3; id: string; base: string; text: string }[] }>();
  /** Placeholder ids in a cached rendering: `akid<nonce>n<index>z`; the nonce keeps spec text from forging one. */
  private readonly idNonce = randomBytes(8).toString('hex');
  private openApiChars = 0;
  private pageChars = 0;
  private sections = new Map<string, Section>();
  private rootSection!: Section;

  constructor(
    private readonly root: string,
    private readonly manifest: Manifest,
    private readonly diags: Diagnostics,
    private readonly options: CompileOptions,
  ) {
    this.bounds = new ProjectBounds(root);
    this.media = new MediaResolver(root, this.bounds);
  }

  async run(): Promise<Build> {
    const { docs: docsDir, updates: updatesDir } = this.manifest;

    const docFiles = { md: [] as string[], sections: [] as string[], other: [] as string[] };
    // A folder that is, or is reached through, a symbolic link is not read: it could be anywhere.
    const docsLink = await this.bounds.escape(docsDir);
    const updatesLink = await this.bounds.escape(updatesDir);
    if (docsLink) this.diags.error('bundle.link', folderLinkMessage(docsDir, docsLink), docsDir);
    if (updatesLink) this.diags.error('bundle.link', folderLinkMessage(updatesDir, updatesLink), updatesDir);
    if (docsLink) {
      /* reported above */
    } else if (await isDirectory(path.join(this.root, docsDir))) {
      await walk(this.root, docsDir, docFiles);
    } else {
      this.diags.error('docs.missing', `the docs folder "${docsDir}" does not exist`, 'arksaw.yaml');
    }
    for (const rel of docFiles.sections) {
      const key = toPosix(path.posix.relative(docsDir, path.posix.dirname(rel)));
      this.sectionConfigs.set(key, parseSectionConfig(await readFile(path.join(this.root, rel), 'utf8'), rel, this.diags));
    }
    for (const rel of docFiles.md) {
      const src = await this.guard(rel, null, () => this.load(rel, 'doc'));
      if (src) this.docs.push(src);
    }

    const updateFiles = { md: [] as string[], sections: [] as string[], other: [] as string[] };
    if (!updatesLink && (await isDirectory(path.join(this.root, updatesDir)))) {
      await walk(this.root, updatesDir, updateFiles);
    }
    for (const rel of [...updateFiles.md, ...updateFiles.sections]) {
      if (path.posix.dirname(rel) !== updatesDir) {
        if (rel.endsWith('.md')) this.diags.warn('update.location', 'updates must be directly in the updates folder; this file is ignored', rel);
        continue;
      }
      if (rel.endsWith(SECTION_FILE)) {
        this.diags.warn('update.location', `${SECTION_FILE} has no effect in the updates folder`, rel);
        continue;
      }
      const src = await this.guard(rel, null, () => this.load(rel, 'update'));
      if (src) this.updates.push(src);
    }

    this.assignDocPaths();
    this.buildSections();
    const updateSlugs = new Map<string, Source>();
    for (const u of this.updates) {
      const other = updateSlugs.get(u.slug);
      if (other) this.diags.error('update.slug.duplicate', `update slug "${u.slug}" is also used by ${other.rel}`, u.rel, 1);
      else updateSlugs.set(u.slug, u);
    }

    const order = this.readingOrder();
    // OpenAPI references first: they add headings that links on any page may point to.
    for (const src of [...this.docs, ...this.updates]) {
      await this.guard(src.rel, undefined, () => this.openApiDirectives(src));
    }
    for (const src of [...this.docs, ...this.updates]) {
      await this.guard(src.rel, undefined, async () => {
        await this.analyse(src);
        let html = renderTokens(src.tokens);
        if (html.length > MAX_PAGE_HTML) {
          this.diags.error('page.too_large', `the page's HTML would be ${(html.length / 1_000_000).toFixed(1)} MB; the limit is ${MAX_PAGE_HTML / 1_000_000} MB. Split the page`, src.rel, 1);
          html = '';
        } else if (this.pageChars + html.length > MAX_PROJECT_HTML) {
          this.diags.error('project.too_large', `the project's pages add up to more than ${MAX_PROJECT_HTML / 1_000_000} MB of HTML; this page is left empty`, src.rel, 1);
          html = '';
        }
        this.pageChars += html.length;
        this.readUsages(src, html);
      });
    }
    this.validateSchemas();

    const pages: DocPage[] = order.map((src) => ({
      path: src.path,
      sourcePath: src.rel,
      title: src.title,
      summary: src.summary,
      html: src.html,
      headings: src.headings.map(toHeading),
      frontMatter: src.frontMatter,
      features: [...src.features].sort(),
    }));
    const updates: Update[] = [...this.updates]
      .sort((a, b) => compareStrings(b.date, a.date) || compareStrings(a.slug, b.slug))
      .map((src) => ({
        slug: src.slug,
        sourcePath: src.rel,
        title: src.title,
        date: src.date,
        summary: src.summary,
        tags: src.tags,
        html: src.html,
        headings: src.headings.map(toHeading),
        features: [...src.features].sort(),
      }));

    const diagnostics = this.diags.sorted();
    return {
      formatVersion: FORMAT_VERSION,
      ok: !diagnostics.some((d) => d.severity === 'error'),
      manifest: this.manifest,
      pages,
      nav: this.navSection(this.rootSection),
      order: order.map((p) => p.path),
      updates,
      assets: this.assetsWithUsages(order, [...this.updates].sort((a, b) => compareStrings(b.date, a.date) || compareStrings(a.slug, b.slug))),
      diagnostics,
    };
  }

  /**
   * Run per-file work so that content can never make compileProject throw: an unexpected error
   * that is not an I/O failure becomes a diagnostic on that file, and the file renders empty.
   */
  private async guard<T>(file: string, fallback: T, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'syscall' in err) throw err; // I/O failure
      const message = err instanceof RangeError ? 'the file is nested too deeply to compile' : `could not compile this file: ${err instanceof Error ? err.message : String(err)}`;
      this.diags.error('compile.failed', message, file);
      return fallback;
    }
  }

  /**
   * The asset list with usages, read from the compiled HTML so usages always match what the pages
   * show: pages in reading order, then updates as listed, then position.
   */
  private assetsWithUsages(pages: Source[], updates: Source[]): AssetRef[] {
    const assets = new Map<string, AssetRef>();
    for (const [key, asset] of this.assets) assets.set(key, { ...asset, usages: [] });
    const collect = (where: 'page' | 'update', path: string, usages: Usage[]) => {
      usages.forEach((u, index) => {
        const asset = assets.get(u.key);
        if (asset && asset.sha256 === u.sha256) asset.usages.push({ in: where, path, alt: u.alt, caption: u.caption, index });
      });
    };
    for (const page of pages) collect('page', page.path, page.usages);
    for (const update of updates) collect('update', update.slug, update.usages);
    return [...assets.values()].sort((a, b) => compareStrings(a.sourcePath, b.sourcePath) || compareStrings(a.kind, b.kind) || compareStrings(a.slug, b.slug));
  }

  /**
   * Store a page's final HTML and read its asset usages from it: the media placeholders, and the
   * data-ak-u markers on the figures the compiler finished itself (which are removed).
   */
  private readUsages(src: Source, html: string): void {
    const usages: Usage[] = [];
    src.html = html.replace(USAGE, (match, raw: string | undefined, figure: string | undefined, note: string | undefined) => {
      if (raw !== undefined) {
        const attrs: Record<string, string> = {};
        for (const [, name, value] of raw.matchAll(PLACEHOLDER_ATTR)) attrs[name!] = unescapeHtml(value!);
        if (attrs.sha256 && attrs.kind && attrs.slug) {
          usages.push({ key: `${attrs.kind}/${attrs.slug}`, sha256: attrs.sha256, alt: attrs.alt ?? '', caption: attrs.caption ?? '' });
        }
        return match;
      }
      const n = this.notes[Number(note)];
      if (n) usages.push({ key: n.key, sha256: n.sha256, alt: n.alt, caption: n.caption });
      return figure!;
    });
    src.usages = usages;
  }

  /**
   * Add an asset to the build. Returns false, after a diagnostic, when its slug is empty or another
   * source of the same kind already has it.
   */
  private registerAsset(asset: ResolvedAsset, origin: AssetOrigin): boolean {
    const what = { image: 'image', video: 'video', diagram: 'diagram', mermaid: 'Mermaid diagram', openapi: 'OpenAPI document' }[asset.kind];
    if (!asset.slug) {
      if (!this.duplicates.has(`invalid:${origin.id}`)) {
        this.duplicates.add(`invalid:${origin.id}`);
        this.diags.error(
          'asset.slug.invalid',
          origin.id === asset.sourcePath
            ? `the file name of this ${what} cannot be made into a slug: it has no letters or digits, or has some outside a-z and 0-9 (accents are removed, other scripts are not). Rename the file with a-z, 0-9 and hyphens`
            : `the ${what}'s id "${asset.slug}" is not a slug: lower-case letters, digits and single hyphens`,
          origin.file,
          origin.line,
        );
      }
      return false;
    }
    const key = `${asset.kind}/${asset.slug}`;
    const known = this.origins.get(key);
    if (known && known.id !== origin.id) {
      const pair = `dup:${key}:${origin.id}`;
      if (!this.duplicates.has(pair)) {
        this.duplicates.add(pair);
        const where = (o: AssetOrigin) => (o.line ? `${o.file}:${o.line}` : o.file);
        const hint = 'slugs come from file names (fenced Mermaid blocks: their id) and must be unique per kind; rename one';
        this.diags.error('asset.slug.duplicate', `${what} slug "${asset.slug}" is also used by ${where(origin)}; ${hint}`, known.file, known.line);
        this.diags.error('asset.slug.duplicate', `${what} slug "${asset.slug}" is also used by ${where(known)}; ${hint}`, origin.file, origin.line);
      }
      return false;
    }
    if (!known) {
      this.origins.set(key, origin);
      this.assets.set(key, asset);
    }
    return true;
  }

  /** Attributes for a figure the compiler finishes itself: its asset and a usage marker. */
  private assetAttrs(asset: ResolvedAsset, alt: string, caption: string): string {
    const key = `${asset.kind}/${asset.slug}`;
    this.notes.push({ key, sha256: asset.sha256, alt, caption });
    return ` data-ak-asset="${escapeHtml(key)}" data-ak-u="${this.notes.length - 1}"`;
  }

  // ------------------------------------------------------------ loading

  private async load(rel: string, kind: 'doc' | 'update'): Promise<Source | null> {
    const text = await readFile(path.join(this.root, rel), 'utf8');
    const fm = splitFrontMatter(text);
    let frontMatter: Record<string, unknown> = {};
    let fieldLine: (key: string) => number | undefined = () => undefined;
    if (fm.unterminated) {
      this.diags.error('frontmatter.unterminated', 'front matter starts with "---" but has no closing "---"', rel, 1);
    } else if (fm.yaml !== null) {
      const parsed = parseYaml(fm.yaml, fm.yamlFirstLine);
      for (const e of parsed.errors) this.diags.error('frontmatter.yaml', e.message, rel, e.line);
      if (!parsed.errors.length && parsed.value !== null && parsed.value !== undefined) {
        if (typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
          this.diags.error('frontmatter.invalid', 'front matter must be a YAML mapping', rel, 2);
        } else frontMatter = parsed.value as Record<string, unknown>;
      }
      fieldLine = (key) => parsed.lineOf([key]);
    }
    const line = (key: string) => fieldLine(key) ?? 1;

    if (frontMatter.draft !== undefined && typeof frontMatter.draft !== 'boolean') {
      this.diags.error('frontmatter.type', '"draft" must be true or false', rel, line('draft'));
    }
    if (frontMatter.draft === true && !this.options.includeDrafts) {
      this.drafts.add(rel);
      return null;
    }
    if (frontMatter.summary !== undefined && typeof frontMatter.summary !== 'string') {
      this.diags.error('frontmatter.type', '"summary" must be a string', rel, line('summary'));
    }
    if (frontMatter.nav_order !== undefined && (typeof frontMatter.nav_order !== 'number' || !Number.isFinite(frontMatter.nav_order))) {
      this.diags.error('frontmatter.type', '"nav_order" must be a number', rel, line('nav_order'));
    }
    if (frontMatter.date !== undefined && !isIsoDate(frontMatter.date)) {
      this.diags.error('frontmatter.type', '"date" must be an ISO date (YYYY-MM-DD)', rel, line('date'));
    }
    let tags: string[] = [];
    if (frontMatter.tags !== undefined) {
      if (kind === 'doc') {
        this.diags.warn('frontmatter.tags', '"tags" applies to updates only and is ignored on docs pages', rel, line('tags'));
      } else if (!Array.isArray(frontMatter.tags) || frontMatter.tags.some((t) => typeof t !== 'string' || !SLUG.test(t))) {
        this.diags.error('frontmatter.type', '"tags" must be a list of lower-case slugs', rel, line('tags'));
      } else tags = [...new Set(frontMatter.tags as string[])];
    }

    const tokens = parseMarkdown(fm.body);
    const offset = fm.bodyOffset;
    for (const raw of findRawHtml(fm.body)) {
      const legacy = /^<!--\s*(nav_order|summary|toc)\b/.test(raw.snippet);
      const snippet = raw.snippet.length > 60 ? `${raw.snippet.slice(0, 57)}...` : raw.snippet;
      this.diags.warn(
        'markdown.raw_html',
        legacy
          ? `${snippet.split('\n')[0]} is old builder metadata and now shows as text; run "arksaw-docs migrate"`
          : `raw HTML is disabled and shows as text: ${snippet.split('\n')[0]}`,
        rel,
        raw.line + offset + 1,
      );
    }

    const headings = assignHeadingIds(tokens);
    const fileName = path.posix.basename(rel);
    const title = findTitle(tokens);
    const src: Source = {
      kind,
      rel,
      dirRel: path.posix.dirname(rel),
      fileName,
      frontMatter,
      fieldLine,
      offset,
      lastLine: text.replace(/\n$/, '').split('\n').length,
      tokens,
      title: title?.text ?? '',
      headings,
      ids: new Set(headings.map((h) => h.id)),
      summary: typeof frontMatter.summary === 'string' ? frontMatter.summary.split(/\s+/).filter(Boolean).join(' ') : firstParagraph(tokens),
      navOrder: typeof frontMatter.nav_order === 'number' ? frontMatter.nav_order : UNORDERED,
      path: '',
      sectionKey: '',
      isIndex: false,
      slug: '',
      date: '',
      tags,
      html: '',
      usages: [],
      features: new Set(),
    };

    if (kind === 'update') {
      const m = UPDATE_NAME.exec(fileName);
      if (!m || !isIsoDate(m[1])) {
        this.diags.error('update.filename', 'updates must be named YYYY-MM-DD-<slug>.md, with a real date and a lower-case slug', rel, 1);
        return null;
      }
      src.slug = m[2]!;
      src.date = isIsoDate(frontMatter.date) ? frontMatter.date : m[1]!;
    }
    if (!title) {
      if (kind === 'update') {
        this.diags.error('page.title.missing', 'an update needs a "# Title" heading', rel, offset + 1);
        src.title = humanize(src.slug);
      } else {
        this.diags.warn('page.title.missing', 'the page has no "# Title" heading; using its file name', rel, offset + 1);
      }
    }
    return src;
  }

  private assignDocPaths(): void {
    const docsDir = this.manifest.docs;
    const byPath = new Map<string, Source>();
    for (const src of this.docs) {
      const docRel = path.posix.relative(docsDir, src.rel);
      const noExt = docRel.replace(/\.md$/i, '');
      src.isIndex = path.posix.basename(noExt) === 'index';
      src.path = src.isIndex ? (path.posix.dirname(noExt) === '.' ? '' : path.posix.dirname(noExt)) : noExt;
      src.sectionKey = path.posix.dirname(docRel) === '.' ? '' : path.posix.dirname(docRel);
      if (!src.title) {
        src.title = src.path === '' ? this.manifest.project.name || 'Home' : humanize(path.posix.basename(src.path));
      }
      if (/[#?%]/.test(src.path)) {
        this.diags.error('page.filename', `the page's URL path "${src.path}" contains "#", "?" or "%", which break links to it; rename the file`, src.rel, 1);
      } else if (/[^A-Za-z0-9._\-/]/.test(src.path)) {
        this.diags.warn('page.filename', `the page's URL path "${src.path}" has characters other than letters, digits, ".", "_" and "-"`, src.rel, 1);
      }
      const other = byPath.get(src.path);
      if (other) {
        this.diags.error('page.path.duplicate', `this page and ${other.rel} both have the URL path "${src.path}"`, src.rel, 1);
        continue;
      }
      byPath.set(src.path, src);
      this.docsByRel.set(src.rel, src);
    }
    // Drop duplicates from the page list so the build has unique paths.
    for (let i = this.docs.length - 1; i >= 0; i--) {
      if (!this.docsByRel.has(this.docs[i]!.rel)) this.docs.splice(i, 1);
    }
    for (const u of this.updates) this.updatesByRel.set(u.rel, u);
    if (!byPath.has('')) {
      this.diags.warn('docs.home.missing', `there is no ${docsDir}/index.md, the docs home page`, docsDir);
    }
  }

  // ------------------------------------------------------------ structure

  /** The section tree, sorted as the Python builder sorts it. */
  private buildSections(): void {
    const sections = new Map<string, Section>();
    const sectionFor = (key: string): Section => {
      let s = sections.get(key);
      if (s) return s;
      const config = this.sectionConfigs.get(key) ?? {};
      s = {
        key,
        title: config.title ?? (key ? humanize(key.split('/').pop()!) : this.manifest.project.name || 'Docs'),
        order: config.navOrder ?? UNORDERED,
        config,
        pages: [],
        children: [],
        index: null,
      };
      sections.set(key, s);
      if (key) sectionFor(key.includes('/') ? key.slice(0, key.lastIndexOf('/')) : '').children.push(s);
      return s;
    };
    sectionFor('');
    for (const page of this.docs) {
      const section = sectionFor(page.sectionKey);
      // A folder's index.md is its section's landing page; docs/index.md is the root's.
      if (page.isIndex) section.index = page;
      else section.pages.push(page);
    }
    for (const s of sections.values()) {
      s.pages.sort((a, b) => compareTuples([a.navOrder, a.title.toLowerCase()], [b.navOrder, b.title.toLowerCase()]));
      s.children.sort((a, b) => compareTuples([a.order, a.key], [b.order, b.key]));
    }
    this.sections = sections;
    this.rootSection = sections.get('')!;
  }

  /** Pages and subsections in display order. At the top level, pages come first. */
  private items(section: Section): Item[] {
    const pages: Item[] = section.pages.map((page) => ({ kind: 'page', page }));
    const children: Item[] = section.children.map((s) => ({ kind: 'section', section: s }));
    if (!section.key) return [...pages, ...children];
    const key = (item: Item): (string | number)[] =>
      item.kind === 'page'
        ? [item.page.navOrder, 0, item.page.title.toLowerCase()]
        : [item.section.order, 1, item.section.key.split('/').pop()!];
    return [...pages, ...children].sort((a, b) => compareTuples(key(a), key(b)));
  }

  private sectionReadingOrder(section: Section): Source[] {
    const out: Source[] = section.index ? [section.index] : [];
    for (const item of this.items(section)) {
      if (item.kind === 'page') out.push(item.page);
      else out.push(...this.sectionReadingOrder(item.section));
    }
    return out;
  }

  private readingOrder(): Source[] {
    return this.sectionReadingOrder(this.rootSection);
  }

  private navSection(section: Section): NavSection {
    const children: NavNode[] = this.items(section).map((item) =>
      item.kind === 'page'
        ? { type: 'page', title: item.page.title, path: item.page.path }
        : { type: 'section', ...this.navSection(item.section) },
    );
    return { title: section.title, path: section.index ? section.index.path : null, children };
  }

  /** The ::toc list: every page and subsection under a section, with summaries. */
  private contentsHtml(section: Section): string {
    const items = this.items(section).map((item) => {
      const page = item.kind === 'page' ? item.page : item.section.index;
      const title = item.kind === 'page' ? item.page.title : item.section.title;
      let entry = page ? `<a href="page:${escapeHtml(page.path)}">${escapeHtml(title)}</a>` : escapeHtml(title);
      if (page?.summary) entry += `: ${escapeHtml(page.summary)}`;
      if (item.kind === 'section') entry += this.contentsHtml(item.section);
      return `<li>${entry}</li>`;
    });
    return items.length ? `\n<ul class="ak-section-contents">\n${items.join('\n')}\n</ul>\n` : '';
  }

  // ------------------------------------------------------------ links, media, directives

  private fileLine(src: Source, bodyLine: number): number {
    return bodyLine + src.offset + 1;
  }

  private async analyse(src: Source): Promise<void> {
    const tokens = src.tokens;
    const standalone = new Set<Token>();
    const inGallery = new Set<Token>();

    // Block level: directives, galleries and paragraphs that hold only an image.
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      const line = this.fileLine(src, tok.map?.[0] ?? 0);
      if (tok.type === 'ak_directive') {
        await this.leafDirective(src, tok, line);
      } else if (tok.type === 'ak_container_open') {
        const close = this.findClose(tokens, i);
        await this.containerDirective(src, tok, tokens.slice(i + 1, close), line, inGallery);
      } else if (tok.type === 'paragraph_open' && !inGallery.has(tok)) {
        const image = standaloneImage(tokens, i);
        if (image) standalone.add(image);
      } else if (tok.type === 'fence' && /^mermaid(\s|$)/.test(tok.info.trim())) {
        this.mermaidFence(src, tok, line);
      } else if (tok.type === 'fence' && /^mermaid\{/.test(tok.info.trim())) {
        this.diags.error('directive.syntax', 'put a space between "mermaid" and its attributes: ```mermaid {id="..."}; as written it is a code block', src.rel, line);
      }
    }

    // Inline: links and images.
    for (const { token, parent, line, index } of inlineChildren(tokens)) {
      const fileLine = this.fileLine(src, line);
      if (token.type === 'link_open') {
        const href = this.resolveLink(src, token.attrGet('href') ?? '', fileLine);
        if (href === null) {
          token.meta = { drop: true };
          const close = this.findClose(parent.children!, index);
          if (parent.children![close]) parent.children![close]!.meta = { drop: true };
        } else token.attrSet('href', href);
      } else if (token.type === 'image') {
        const isBlock = standalone.has(token) || inGallery.has(token);
        token.meta = { html: await this.imageHtml(src, token, fileLine, isBlock) };
      }
    }

    // A paragraph holding only a figure (an image with a caption, or a diagram) is not a paragraph.
    for (let i = 0; i < tokens.length; i++) {
      const image = standaloneImage(tokens, i);
      if (!image || !standalone.has(image)) continue;
      const html = (image.meta as { html?: string }).html ?? '';
      if (html.startsWith('<figure') || /\scaption="/.test(html)) {
        tokens[i]!.hidden = true;
        tokens[i + 2]!.hidden = true;
      }
    }
  }

  private findClose(tokens: Token[], openIndex: number): number {
    let depth = 0;
    for (let j = openIndex; j < tokens.length; j++) {
      depth += tokens[j]!.nesting;
      if (depth === 0) return j;
    }
    return tokens.length - 1;
  }

  private resolveLink(src: Source, rawHref: string, line: number): string | null {
    const href = rawHref.trim();
    if (!href) {
      this.diags.error('link.empty', 'link has no target', src.rel, line);
      return null;
    }
    const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(href);
    if (scheme) {
      if (ALLOWED_SCHEMES.has(scheme[1]!.toLowerCase())) return href;
      this.diags.error('link.scheme', `links may use http, https or mailto, not "${scheme[1]}:"`, src.rel, line);
      return null;
    }
    if (href.startsWith('//')) {
      this.diags.error('link.scheme', `protocol-relative link ${href}; write https://`, src.rel, line);
      return null;
    }
    if (href.startsWith('/')) {
      this.diags.error('link.absolute', `link ${href} is site-absolute; link to the page's .md file with a relative path`, src.rel, line);
      return null;
    }
    const hashAt = href.indexOf('#');
    let pathPart = hashAt >= 0 ? href.slice(0, hashAt) : href;
    const fragment = hashAt >= 0 ? href.slice(hashAt + 1) : '';
    if (pathPart.includes('?')) {
      this.diags.error('link.query', `relative link ${href} has a query string`, src.rel, line);
      pathPart = pathPart.slice(0, pathPart.indexOf('?'));
    }

    if (!pathPart) {
      if (fragment && !src.ids.has(safeDecode(fragment))) {
        this.diags.error('link.fragment', `link #${safeDecode(fragment)} matches no heading on this page`, src.rel, line);
        return null;
      }
      return `#${fragment}`;
    }

    const targetRel = path.posix.normalize(path.posix.join(src.dirRel, safeDecode(pathPart))).replace(/\/+$/, '');
    if (targetRel === '..' || targetRel.startsWith('../')) {
      this.diags.error('link.outside', `link ${href} points outside the project`, src.rel, line);
      return null;
    }
    if (hasUnpublishedSegment(targetRel)) {
      this.diags.error('path.unpublished', `link ${href} goes through a hidden folder or node_modules, which is never published`, src.rel, line);
      return null;
    }
    const { docs: docsDir, updates: updatesDir } = this.manifest;
    const describe = (target: Source) => (target.kind === 'doc' ? 'page' : 'update');

    let target: Source | undefined;
    if (within(targetRel, docsDir)) {
      target = this.docsByRel.get(targetRel) ?? this.docsByRel.get(`${targetRel}/index.md`);
    } else if (within(targetRel, updatesDir)) {
      target = this.updatesByRel.get(targetRel);
    }
    if (!target) {
      const abs = path.join(this.root, targetRel);
      if (this.drafts.has(targetRel)) {
        this.diags.error('link.draft', `link ${href} points to a draft, which is left out of the build`, src.rel, line);
      } else if (within(targetRel, docsDir) || within(targetRel, updatesDir)) {
        if (!targetRel.toLowerCase().endsWith('.md') && fileExistsSync(abs)) {
          this.diags.error('link.file', `link ${href} points to a file, not a page; show images with ![alt](${pathPart}) and videos with ::video`, src.rel, line);
        } else {
          this.diags.error('link.broken', `link ${href} points to no page`, src.rel, line);
        }
      } else if (fileExistsSync(abs)) {
        this.diags.error('link.outside', `link ${href} points outside ${docsDir}/ and ${updatesDir}/, which are not published; use an absolute https:// URL`, src.rel, line);
      } else {
        this.diags.error('link.broken', `link ${href} points to nothing`, src.rel, line);
      }
      return null;
    }
    let frag = fragment;
    if (frag && !target.ids.has(safeDecode(frag))) {
      this.diags.error('link.fragment', `link ${href}: the ${describe(target)} has no heading #${safeDecode(frag)}`, src.rel, line);
      frag = '';
    }
    const base = target.kind === 'doc' ? `page:${target.path}` : `update:${target.slug}`;
    return frag ? `${base}#${frag}` : base;
  }

  /** Resolve a media path from a page. Returns the project-relative path, or null after a diagnostic. */
  private mediaPath(src: Source, raw: string, line: number): string | null {
    const value = raw.trim();
    if (!value) {
      this.diags.error('media.empty', 'image has no path', src.rel, line);
      return null;
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value) || value.startsWith('//')) {
      this.diags.error('media.external', `media must be files in the repository, not ${value.slice(0, 60)}`, src.rel, line);
      return null;
    }
    if (value.startsWith('/')) {
      this.diags.error('media.absolute', `media path ${value} is absolute; use a path relative to the page`, src.rel, line);
      return null;
    }
    const clean = value.split('#')[0]!.split('?')[0]!;
    const rel = path.posix.normalize(path.posix.join(src.dirRel, safeDecode(clean)));
    if (hasUnpublishedSegment(rel)) {
      this.diags.error('path.unpublished', `media ${value} is in a hidden folder or node_modules, or is a hidden file, which is never published`, src.rel, line);
      return null;
    }
    if (!within(rel, this.manifest.docs) && !within(rel, this.manifest.updates)) {
      this.diags.error('media.outside', `media ${value} is outside ${this.manifest.docs}/ and ${this.manifest.updates}/, so it is not published`, src.rel, line);
      return null;
    }
    return rel;
  }

  private async asset(src: Source, rel: string, line: number, expected: 'image' | 'video'): Promise<ResolvedAsset | null> {
    const result = await this.media.lookup(rel);
    if (!result.ok) {
      this.diags.error(result.code, result.message, result.file ?? src.rel, result.file ? result.line : line);
      return null;
    }
    if (result.asset.kind !== expected) {
      this.diags.error(
        'media.kind',
        expected === 'image' ? `${rel} is a video; show it with ::video{src="..."}` : `${rel} is an image; show it with ![alt](path "caption")`,
        src.rel,
        line,
      );
      return null;
    }
    // One asset per kind and slug; the same file used again is the same asset.
    const file = result.asset.inBundle ? rel : `${rel}.ref`;
    if (!this.registerAsset(result.asset, { id: rel, file })) return null;
    return result.asset;
  }

  /** A diagram, Mermaid file or OpenAPI document: read, hashed and registered. */
  private async textAsset(src: Source, rel: string, line: number): Promise<{ asset: ResolvedAsset; text: string } | null> {
    const type = textAssetType(rel);
    const result = await this.media.text(rel);
    if (!type) return null;
    if (!result.ok) {
      this.diags.error(result.code, result.message, src.rel, line);
      return null;
    }
    const asset: ResolvedAsset = {
      sha256: result.sha256,
      kind: type.kind,
      slug: assetSlug(rel) ?? '',
      mimeType: type.mimeType,
      bytes: result.bytes,
      sourcePath: rel,
      inBundle: true,
    };
    if (type.kind === 'mermaid') asset.content = result.text;
    if (!this.registerAsset(asset, { id: rel, file: rel })) return null;
    return { asset, text: result.text };
  }

  /** The figure for a Mermaid diagram: its source, which the host's script draws. */
  private mermaidHtml(src: Source, asset: ResolvedAsset, source: string, alt: string, caption: string, line?: number): string {
    if (source.length > MAX_MERMAID_CHARS) {
      this.diags.error('mermaid.too_large', `the Mermaid diagram "${asset.slug}" is ${source.length} characters; Mermaid draws at most ${MAX_MERMAID_CHARS}. Split it`, src.rel, line);
    }
    src.features.add('mermaid');
    const altAttr = alt ? ` data-ak-alt="${escapeHtml(alt)}"` : '';
    return (
      `<figure class="ak-figure ak-mermaid"${this.assetAttrs(asset, alt, caption)}${altAttr}>` +
      `<pre class="ak-mermaid-source">${escapeHtml(source.trimEnd())}</pre>` +
      `${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''}</figure>\n`
    );
  }

  /** A fenced block with the info string `mermaid {id="..." alt="..." caption="..."}`. */
  private mermaidFence(src: Source, tok: Token, line: number): void {
    const info = tok.info.trim();
    const rest = info.slice('mermaid'.length).trim();
    if (!rest) {
      this.diags.error('mermaid.id', 'a Mermaid block needs an id, which is its slug: ```mermaid {id="sync-flow" alt="..." caption="..."}', src.rel, line);
      return;
    }
    if (!rest.startsWith('{') || !rest.endsWith('}')) {
      this.diags.error('directive.syntax', 'write the Mermaid block\'s attributes in braces: ```mermaid {id="sync-flow"}', src.rel, line);
      return;
    }
    const { attrs, error } = parseDirectiveAttributes(rest);
    if (error) {
      this.diags.error('directive.syntax', `mermaid block: ${error}`, src.rel, line);
      return;
    }
    for (const key of Object.keys(attrs)) {
      if (!['id', 'alt', 'caption'].includes(key)) this.diags.error('directive.attribute', `a Mermaid block has no attribute "${key}"; it takes id, alt, caption`, src.rel, line);
    }
    const id = attrs.id ?? '';
    if (!id) {
      this.diags.error('mermaid.id', 'a Mermaid block needs an id, which is its slug: ```mermaid {id="sync-flow"}', src.rel, line);
      return;
    }
    const content = tok.content;
    const asset: ResolvedAsset = {
      sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
      kind: 'mermaid',
      slug: SLUG.test(id) ? id : '',
      mimeType: 'text/vnd.mermaid',
      bytes: Buffer.byteLength(content, 'utf8'),
      sourcePath: src.rel,
      inBundle: false,
      content,
    };
    if (!asset.slug) {
      this.diags.error('asset.slug.invalid', `the Mermaid block's id "${id}" is not a slug: lower-case letters, digits and single hyphens`, src.rel, line);
      return;
    }
    if (!this.registerAsset(asset, { id: `${src.rel}:${line}`, file: src.rel, line })) return;
    const alt = (attrs.alt ?? '').trim();
    if (!alt) this.diags.warn('media.alt', `Mermaid diagram "${id}" has no alt text`, src.rel, line);
    tok.meta = { html: this.mermaidHtml(src, asset, content, alt, (attrs.caption ?? '').trim(), line) };
  }

  /**
   * Render every ::openapi directive of a page and add its headings, before links are resolved
   * anywhere, so a link may point at an operation.
   */
  private async openApiDirectives(src: Source): Promise<void> {
    let count = 0;
    let pageChars = 0;
    for (const tok of src.tokens) {
      if (tok.type !== 'ak_directive') continue;
      const meta = tok.meta as DirectiveMeta;
      if (meta.name !== 'openapi' || meta.error) continue;
      const line = this.fileLine(src, tok.map?.[0] ?? 0);
      if (++count > MAX_OPENAPI_PER_PAGE) {
        meta.html = '';
        if (count === MAX_OPENAPI_PER_PAGE + 1) this.diags.error('openapi.too_many', `a page may show at most ${MAX_OPENAPI_PER_PAGE} OpenAPI references; put each on a page of its own`, src.rel, line);
        continue;
      }
      for (const key of Object.keys(meta.attrs)) {
        if (!['src', 'caption'].includes(key)) this.diags.error('directive.attribute', `::openapi has no attribute "${key}"; it takes src, caption`, src.rel, line);
      }
      meta.html = '';
      if (!meta.attrs.src) {
        this.diags.error('directive.attribute', '::openapi needs src="api/openapi.yaml"', src.rel, line);
        continue;
      }
      const rel = this.mediaPath(src, meta.attrs.src, line);
      if (!rel) continue;
      if (textAssetType(rel)?.kind !== 'openapi') {
        this.diags.error('media.kind', `::openapi takes a .yaml, .yml or .json file, not ${rel}`, src.rel, line);
        continue;
      }
      const result = await this.media.text(rel);
      if (!result.ok) {
        this.diags.error(result.code, result.message, src.rel, line);
        continue;
      }
      const bodyLine = tok.map?.[0] ?? 0;
      // Each file is parsed and rendered once, with placeholder ids. A page substitutes the ids:
      // those unique within the file, or, when one is already taken on the page, ids made unique
      // on the page too. Nothing is rendered again per page.
      let cached = this.openApiCache.get(rel);
      if (!cached) {
        const taken = new Set<string>();
        const headings: { level: 2 | 3; id: string; base: string; text: string }[] = [];
        const out = renderOpenApi(result.text, (level, text, preferred) => {
          const base = slugify(preferred || text);
          let id = base;
          for (let n = 1; taken.has(id); n++) id = `${base}-${n}`;
          taken.add(id);
          headings.push({ level, id, base, text });
          return `akid${this.idNonce}n${headings.length - 1}z`;
        });
        cached = { template: out.html, problems: out.problems, headings };
        this.openApiCache.set(rel, cached);
      }
      const template = cached.template;
      const headings = cached.headings;
      const rendered = { problems: cached.problems };
      for (const e of rendered.problems) {
        const seen = `${rel}\0${e.code}\0${e.line ?? 0}\0${e.message}`;
        if (this.duplicates.has(seen)) continue;
        this.duplicates.add(seen);
        if (e.severity === 'error') this.diags.error(e.code, `${rel}: ${e.message}`, rel, e.line);
        else this.diags.warn(e.code, `${rel}: ${e.message}`, rel, e.line);
      }
      if (rendered.problems.some((e) => e.severity === 'error')) {
        this.diags.error('openapi.invalid', `${rel} could not be shown; see the problems reported on it`, src.rel, line);
        continue;
      }
      const loaded = await this.textAsset(src, rel, line);
      if (!loaded) continue;
      // Budgets: a page's references, and all references in the project. Checked on the template,
      // before any per-page work (ids differ from their placeholders by a few characters at most).
      const size = template.length;
      if (pageChars + size > MAX_PAGE_HTML || this.openApiChars + size > MAX_PROJECT_HTML / 2) {
        const project = this.openApiChars + size > MAX_PROJECT_HTML / 2;
        this.diags.error(
          project ? 'project.too_large' : 'page.too_large',
          project
            ? `the project's OpenAPI references add up to more than ${MAX_PROJECT_HTML / 2_000_000} MB of HTML; show each document on fewer pages`
            : `the OpenAPI references on this page add up to more than ${MAX_PAGE_HTML / 1_000_000} MB of HTML; put each on a page of its own`,
          src.rel,
          line,
        );
        continue;
      }
      let ids = headings.map((h) => h.id);
      if (ids.some((id) => src.ids.has(id))) {
        const used = new Set<string>();
        ids = headings.map((h) => {
          let id = h.base;
          for (let n = 1; src.ids.has(id) || used.has(id); n++) id = `${h.base}-${n}`;
          used.add(id);
          return id;
        });
      }
      const html = template.replace(new RegExp(`akid${this.idNonce}n(\\d+)z`, 'g'), (_m, i: string) => escapeHtml(ids[Number(i)]!));
      const added: HeadingInfo[] = headings.map((h, i) => ({ level: h.level, id: ids[i]!, text: h.text, line: bodyLine, generated: true }));
      pageChars += html.length;
      this.openApiChars += html.length;
      for (const h of added) src.ids.add(h.id);
      const at = src.headings.findIndex((h) => h.line > bodyLine);
      src.headings.splice(at < 0 ? src.headings.length : at, 0, ...added);
      const caption = (meta.attrs.caption ?? '').trim();
      meta.html =
        `<section class="ak-openapi"${this.assetAttrs(loaded.asset, '', caption)}>` +
        `${caption ? `<p class="ak-openapi-caption">${escapeHtml(caption)}</p>` : ''}${html}</section>\n`;
    }
  }

  private async imageHtml(src: Source, token: Token, line: number, block: boolean): Promise<string> {
    const raw = token.attrGet('src') ?? '';
    const alt = plainText(token.children).trim();
    const caption = (token.attrGet('title') ?? '').trim();
    const rel = this.mediaPath(src, raw, line);
    if (!rel) return '';

    const textKind = textAssetType(rel)?.kind;
    if (textKind === 'openapi') {
      this.diags.error('media.kind', `${rel} is shown with ::openapi{src="..."}, not as an image`, src.rel, line);
      return '';
    }
    if (textKind === 'mermaid') {
      if (!block) {
        this.diags.error('mermaid.inline', `Mermaid diagram ${rel} must be on a line of its own`, src.rel, line);
        return '';
      }
      const loaded = await this.textAsset(src, rel, line);
      if (!loaded) return '';
      if (!alt) this.diags.warn('media.alt', `Mermaid diagram ${rel} has no alt text`, src.rel, line);
      return this.mermaidHtml(src, loaded.asset, loaded.text, alt, caption, line);
    }
    if (textKind === 'diagram') {
      const result = await this.media.text(rel);
      if (!result.ok) {
        this.diags.error(result.code, result.message, src.rel, line);
        return '';
      }
      const svg = inlineSvg(result.text, alt);
      if (svg.error) {
        this.diags.error('svg.invalid', `${rel}: ${svg.error}`, src.rel, line);
        return '';
      }
      if (svg.removed.length) {
        this.diags.warn('svg.sanitized', `${rel}: removed ${svg.removed.slice(0, 6).join(', ')}${svg.removed.length > 6 ? ', ...' : ''}`, src.rel, line);
      }
      const loaded = await this.textAsset(src, rel, line);
      if (!loaded) return '';
      if (!alt) this.diags.warn('media.alt', `diagram ${rel} has no alt text`, src.rel, line);
      if (!block) return `<span class="ak-diagram ak-diagram-inline"${this.assetAttrs(loaded.asset, alt, '')}>${svg.html}</span>`;
      return `<figure class="ak-figure ak-diagram"${this.assetAttrs(loaded.asset, alt, caption)}>${svg.html}${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''}</figure>`;
    }

    const asset = await this.asset(src, rel, line, 'image');
    if (!asset) return '';
    if (!alt) this.diags.warn('media.alt', `image ${rel} has no alt text`, src.rel, line);
    return placeholder(asset, alt, block ? caption : '');
  }

  private async leafDirective(src: Source, tok: Token, line: number): Promise<void> {
    const meta = tok.meta as DirectiveMeta;
    if (meta.error) {
      this.diags.error('directive.syntax', `::${meta.name}: ${meta.error}`, src.rel, line);
      return;
    }
    const allow = (names: string[]) => {
      for (const key of Object.keys(meta.attrs)) {
        if (!names.includes(key)) this.diags.error('directive.attribute', `::${meta.name} has no attribute "${key}"${names.length ? `; it takes ${names.join(', ')}` : ''}`, src.rel, line);
      }
    };
    switch (meta.name) {
      case 'toc': {
        allow([]);
        const section = src.kind === 'doc' && src.isIndex ? this.sections.get(src.sectionKey) : undefined;
        if (!section || section.index !== src) {
          this.diags.error('directive.toc.placement', '::toc works only in a section\'s index.md', src.rel, line);
          return;
        }
        meta.html = this.contentsHtml(section);
        return;
      }
      case 'video': {
        allow(['src', 'caption', 'alt']);
        if (!meta.attrs.src) {
          this.diags.error('directive.attribute', '::video needs src="path/to/video.mp4"', src.rel, line);
          return;
        }
        const rel = this.mediaPath(src, meta.attrs.src, line);
        const asset = rel ? await this.asset(src, rel, line, 'video') : null;
        if (!asset) return;
        meta.html = `${placeholder(asset, meta.attrs.alt ?? '', meta.attrs.caption ?? '')}\n`;
        return;
      }
      case 'openapi':
        return; // rendered before links, by openApiDirectives
      case 'gallery':
        this.diags.error('directive.syntax', 'gallery is a container: open it with ":::gallery" and close it with ":::"', src.rel, line);
        return;
      default:
        this.diags.error('directive.unknown', `unknown directive ::${meta.name}; directives are ::toc, ::video, ::openapi and :::gallery`, src.rel, line);
    }
  }

  private async containerDirective(src: Source, tok: Token, inner: Token[], line: number, inGallery: Set<Token>): Promise<void> {
    const meta = tok.meta as DirectiveMeta;
    if (meta.error) {
      this.diags.error('directive.syntax', `:::${meta.name}: ${meta.error}`, src.rel, line);
      return;
    }
    if (!meta.closed) this.diags.error('directive.unclosed', `:::${meta.name} has no closing ":::" line`, src.rel, line);
    if (meta.name !== 'gallery') {
      const known = ['toc', 'video', 'openapi'].includes(meta.name);
      this.diags.error(
        known ? 'directive.syntax' : 'directive.unknown',
        known ? `${meta.name} is a leaf directive: write ::${meta.name} on one line` : `unknown directive :::${meta.name}; directives are ::toc, ::video, ::openapi and :::gallery`,
        src.rel,
        line,
      );
      for (const t of inner) t.hidden = true;
      meta.html = '';
      return;
    }
    for (const key of Object.keys(meta.attrs)) {
      if (key !== 'caption') this.diags.error('directive.attribute', `:::gallery has no attribute "${key}"; it takes caption`, src.rel, line);
    }
    let images = 0;
    for (let j = 0; j < inner.length; j++) {
      const t = inner[j]!;
      if (t.type === 'paragraph_open' || t.type === 'paragraph_close') {
        t.hidden = true;
        inGallery.add(t);
      } else if (t.type === 'inline') {
        for (const child of t.children ?? []) {
          if (child.type === 'image') {
            images++;
            inGallery.add(child);
          } else if (!(child.type === 'softbreak' || (child.type === 'text' && !child.content.trim()))) {
            this.diags.error('directive.gallery.content', ':::gallery may hold only images, one per line', src.rel, this.fileLine(src, t.map?.[0] ?? 0));
            break;
          }
        }
      } else {
        this.diags.error('directive.gallery.content', ':::gallery may hold only images, one per line', src.rel, this.fileLine(src, t.map?.[0] ?? 0));
        t.hidden = true;
      }
    }
    if (!images) this.diags.warn('directive.gallery.empty', ':::gallery has no images', src.rel, line);
    const caption = meta.attrs.caption?.trim();
    meta.html = `<figure class="ak-gallery"><div class="ak-gallery-items">\n`;
    meta.htmlClose = `</div>${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''}</figure>\n`;
  }

  // ------------------------------------------------------------ schemas

  private validateSchemas(): void {
    for (const src of this.docs) {
      if (src.isIndex) continue;
      const config = this.sectionConfigs.get(src.sectionKey);
      const schema = config?.page;
      if (!schema || schema.exclude.includes(src.fileName)) continue;
      validatePage(
        schema,
        {
          file: src.rel,
          fileName: src.fileName,
          frontMatter: src.frontMatter,
          fieldLine: src.fieldLine,
          frontMatterLine: 1,
          h2: src.headings.filter((h) => h.level === 2 && !h.generated).map((h) => ({ text: h.text, line: this.fileLine(src, h.line) })),
          lastLine: src.lastLine,
        },
        this.diags,
      );
    }
  }
}

/**
 * Media placeholders, and the usage markers on figures the compiler finished itself, in compiled
 * HTML. Compiled HTML escapes every '<' in content, so only tags the compiler wrote can match.
 */
const USAGE = /<arksaw-media\s([^>]*)><\/arksaw-media>|(<[a-z]+ class="[^"<>]*" data-ak-asset="[^"<>]*") data-ak-u="(\d+)"/g;
const PLACEHOLDER_ATTR = /([a-z][a-z0-9-]*)="([^"]*)"/g;

function toHeading(h: HeadingInfo): Heading {
  return { level: h.level, id: h.id, text: h.text };
}

function placeholder(asset: ResolvedAsset, alt: string, caption: string): string {
  return `<arksaw-media sha256="${asset.sha256}" kind="${asset.kind}" slug="${escapeHtml(asset.slug)}" alt="${escapeHtml(alt)}"${caption ? ` caption="${escapeHtml(caption)}"` : ''}></arksaw-media>`;
}

function fileExistsSync(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}
