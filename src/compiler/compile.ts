import { statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AssetRef, Build, CompileOptions, DocPage, Heading, Manifest, NavNode, NavSection, Update } from '../types';
import { FORMAT_VERSION } from '../types';
import { compareStrings, compareTuples, Diagnostics, escapeHtml, humanize, isIsoDate, SLUG, unescapeHtml } from '../util';
import { parseSectionConfig, validatePage, type SectionConfig } from '../schema/schema';
import { loadManifest } from './manifest';
import {
  assignHeadingIds,
  findRawHtml,
  findTitle,
  firstParagraph,
  inlineChildren,
  parseMarkdown,
  plainText,
  renderTokens,
  standaloneImage,
  type DirectiveMeta,
  type HeadingInfo,
  type Token,
} from './markdown';
import { isDirectory, isFile, MediaResolver, type ResolvedAsset } from './media';
import { inlineSvg } from './svg';
import { parseYaml, splitFrontMatter } from './yaml';

export const SECTION_FILE = '_section.yaml';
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
  private readonly docs: Source[] = [];
  private readonly updates: Source[] = [];
  private readonly docsByRel = new Map<string, Source>();
  private readonly updatesByRel = new Map<string, Source>();
  private readonly drafts = new Set<string>();
  private readonly sectionConfigs = new Map<string, SectionConfig>();
  /** Referenced assets by sha256, the asset's identity. */
  private readonly assets = new Map<string, ResolvedAsset>();
  private sections = new Map<string, Section>();
  private rootSection!: Section;

  constructor(
    private readonly root: string,
    private readonly manifest: Manifest,
    private readonly diags: Diagnostics,
    private readonly options: CompileOptions,
  ) {
    this.media = new MediaResolver(root);
  }

  async run(): Promise<Build> {
    const { docs: docsDir, updates: updatesDir } = this.manifest;

    const docFiles = { md: [] as string[], sections: [] as string[], other: [] as string[] };
    if (await isDirectory(path.join(this.root, docsDir))) {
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
    if (await isDirectory(path.join(this.root, updatesDir))) {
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
    for (const src of [...this.docs, ...this.updates]) {
      await this.guard(src.rel, undefined, async () => {
        await this.analyse(src);
        src.html = renderTokens(src.tokens);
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
      assets: this.assetsWithUsages(pages, updates),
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
   * The asset list with usages, read from the placeholders in the compiled HTML so usages always
   * match what the pages show: pages in reading order, then updates as listed, then position.
   */
  private assetsWithUsages(pages: DocPage[], updates: Update[]): AssetRef[] {
    const assets = new Map<string, AssetRef>();
    for (const [sha, asset] of this.assets) assets.set(sha, { ...asset, usages: [] });
    const collect = (where: 'page' | 'update', path: string, html: string) => {
      placeholders(html).forEach((p, index) => {
        assets.get(p.sha256)?.usages.push({ in: where, path, alt: p.alt, caption: p.caption, index });
      });
    };
    for (const page of pages) collect('page', page.path, page.html);
    for (const update of updates) collect('update', update.slug, update.html);
    return [...assets.values()].sort((a, b) => compareStrings(a.sourcePath, b.sourcePath));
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
    // One asset per sha256. The same content at two paths is one asset; prefer a copy that is in
    // the bundle (the site can ingest it) over a pointer, then the first path in compile order.
    const known = this.assets.get(result.asset.sha256);
    if (!known || (!known.inBundle && result.asset.inBundle)) this.assets.set(result.asset.sha256, result.asset);
    return result.asset;
  }

  private async imageHtml(src: Source, token: Token, line: number, block: boolean): Promise<string> {
    const raw = token.attrGet('src') ?? '';
    const alt = plainText(token.children).trim();
    const caption = (token.attrGet('title') ?? '').trim();
    const rel = this.mediaPath(src, raw, line);
    if (!rel) return '';

    if (rel.toLowerCase().endsWith('.svg')) {
      const abs = path.join(this.root, rel);
      if (!(await isFile(abs))) {
        this.diags.error('media.missing', `${rel} does not exist`, src.rel, line);
        return '';
      }
      const result = inlineSvg(await readFile(abs, 'utf8'), alt);
      if (result.error) {
        this.diags.error('svg.invalid', `${rel}: ${result.error}`, src.rel, line);
        return '';
      }
      if (result.removed.length) {
        this.diags.warn('svg.sanitized', `${rel}: removed ${result.removed.slice(0, 6).join(', ')}${result.removed.length > 6 ? ', ...' : ''}`, src.rel, line);
      }
      if (!alt) this.diags.warn('media.alt', `diagram ${rel} has no alt text`, src.rel, line);
      if (!block) return `<span class="ak-diagram ak-diagram-inline">${result.html}</span>`;
      return `<figure class="ak-figure ak-diagram">${result.html}${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''}</figure>`;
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
      case 'gallery':
        this.diags.error('directive.syntax', 'gallery is a container: open it with ":::gallery" and close it with ":::"', src.rel, line);
        return;
      default:
        this.diags.error('directive.unknown', `unknown directive ::${meta.name}; directives are ::toc, ::video and :::gallery`, src.rel, line);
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
      const known = ['toc', 'video'].includes(meta.name);
      this.diags.error(
        known ? 'directive.syntax' : 'directive.unknown',
        known ? `${meta.name} is a leaf directive: write ::${meta.name} on one line` : `unknown directive :::${meta.name}; directives are ::toc, ::video and :::gallery`,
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
          h2: src.headings.filter((h) => h.level === 2).map((h) => ({ text: h.text, line: this.fileLine(src, h.line) })),
          lastLine: src.lastLine,
        },
        this.diags,
      );
    }
  }
}

const PLACEHOLDER = /<arksaw-media\s([^>]*)><\/arksaw-media>/g;
const PLACEHOLDER_ATTR = /([a-z][a-z0-9-]*)="([^"]*)"/g;

/**
 * The media placeholders in compiled HTML, in document order. Compiled HTML escapes every '<' and
 * '"' in content, so only placeholders the compiler wrote can match.
 */
export function placeholders(html: string): { sha256: string; alt: string; caption: string }[] {
  const out: { sha256: string; alt: string; caption: string }[] = [];
  for (const [, raw] of html.matchAll(PLACEHOLDER)) {
    const attrs: Record<string, string> = {};
    for (const [, name, value] of raw!.matchAll(PLACEHOLDER_ATTR)) attrs[name!] = unescapeHtml(value!);
    if (attrs.sha256) out.push({ sha256: attrs.sha256, alt: attrs.alt ?? '', caption: attrs.caption ?? '' });
  }
  return out;
}

function toHeading(h: HeadingInfo): Heading {
  return { level: h.level, id: h.id, text: h.text };
}

function placeholder(asset: ResolvedAsset, alt: string, caption: string): string {
  return `<arksaw-media sha256="${asset.sha256}" kind="${asset.kind}" alt="${escapeHtml(alt)}"${caption ? ` caption="${escapeHtml(caption)}"` : ''}></arksaw-media>`;
}

function fileExistsSync(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}
