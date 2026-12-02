// `arksaw-docs migrate`: convert a docs tree written for Marionette's Python builder in place.
//
// - <!-- nav_order: N --> and <!-- summary: ... --> comments become front matter.
// - A <!-- toc --> line becomes ::toc.
// - <video ... src="x"></video> becomes ::video{src="x"}, taking an italic paragraph right after
//   it as the caption.
// - Other HTML comments, which the old builder hid, are removed (they would now show as text).
// - _section.yaml files the old flat "key: value" reader accepted but YAML does not are rewritten.
// Anything else in raw HTML is reported for a manual fix. Code blocks are never touched, and
// running it twice changes nothing the second time.

import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import MarkdownIt from 'markdown-it';
import { parseDocument } from 'htmlparser2';
import { stringify } from 'yaml';
import { Diagnostics } from '../util';
import { loadManifest } from '../compiler/manifest';
import { isDirectory, isFile } from '../compiler/media';
import { SECTION_FILE } from '../compiler/compile';
import { parseYaml, splitFrontMatter } from '../compiler/yaml';
import { CliError, type Context } from './context';

const htmlParser = new MarkdownIt('commonmark', { html: true }).enable(['table', 'strikethrough']);

const NAV_ORDER = /<!--\s*nav_order:\s*(-?\d+(?:\.\d+)?)\s*-->/;
const SUMMARY = /<!--\s*summary:\s*([\s\S]+?)\s*-->/;
const TOC = /^<!--\s*toc\s*-->$/;
const COMMENT = /<!--[\s\S]*?-->/g;

export interface MigrateNote {
  file: string;
  line: number;
  message: string;
}

export interface MigrateFileResult {
  text: string;
  changes: string[];
  manual: MigrateNote[];
}

function quoteAttr(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Parse a <video> element's src (or its first <source src>) and its title/aria-label. */
function parseVideo(html: string): { src: string; alt: string } | null {
  const doc = parseDocument(html, { lowerCaseTags: true, lowerCaseAttributeNames: true });
  let found: { src: string; alt: string } | null = null;
  const visit = (nodes: typeof doc.children) => {
    for (const n of nodes) {
      if (found) return;
      if (n.type === 'tag' && n.name === 'video') {
        let src = n.attribs.src ?? '';
        if (!src) {
          const source = n.children.find((c) => c.type === 'tag' && c.name === 'source');
          if (source && source.type === 'tag') src = source.attribs.src ?? '';
        }
        found = src ? { src, alt: n.attribs['aria-label'] ?? n.attribs.title ?? '' } : null;
        return;
      }
      if (n.type === 'tag') visit(n.children);
    }
  };
  visit(doc.children);
  return found;
}

/** An italic-only paragraph ("*text*" or "_text_"), returned without the markers. */
function italicCaption(lines: string[]): string | null {
  const text = lines.join(' ').trim();
  const mark = text[0];
  if ((mark !== '*' && mark !== '_') || text.length < 3 || text[1] === mark || text[text.length - 1] !== mark) return null;
  const inner = text.slice(1, -1);
  // No other unescaped emphasis markers inside: the whole paragraph is one italic span.
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '\\') i++;
    else if (inner[i] === '*' || inner[i] === '_') return null;
  }
  return inner.replace(/\s+/g, ' ').trim();
}

export function migrateMarkdown(source: string, file: string): MigrateFileResult {
  const changes: string[] = [];
  const manual: MigrateNote[] = [];
  const fm = splitFrontMatter(source);
  const bodyLines = fm.body.split('\n');
  const offset = fm.bodyOffset;
  const tokens = htmlParser.parse(fm.body, {});

  let navOrder: number | undefined;
  let summary: string | undefined;
  // Line edits on the body: [start, end) replaced by lines.
  const edits: { start: number; end: number; lines: string[] }[] = [];
  const consumed = new Set<number>();

  /** Replace a <video> spanning body lines [start, end) with ::video; `next` is the token after it. */
  const convertVideo = (html: string, start: number, end: number, next: number): boolean => {
    const video = parseVideo(html);
    if (!video) return false;
    let caption: string | null = null;
    let editEnd = end;
    const after = tokens[next];
    if (after?.type === 'paragraph_open' && after.map && after.level === 0) {
      caption = italicCaption(bodyLines.slice(after.map[0], after.map[1]));
      if (caption !== null) {
        editEnd = after.map[1];
        consumed.add(next);
      }
    }
    const attrs = [`src=${quoteAttr(video.src)}`];
    if (caption) attrs.push(`caption=${quoteAttr(caption)}`);
    if (video.alt) attrs.push(`alt=${quoteAttr(video.alt)}`);
    edits.push({ start, end: editEnd, lines: [`::video{${attrs.join(' ')}}`] });
    changes.push(caption ? '<video> and its caption to ::video' : '<video> to ::video');
    return true;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok.type === 'html_block' && tok.map) {
      const [start, end] = tok.map;
      const content = tok.content.replace(/\n+$/, '');
      let rest = content;
      const nav = NAV_ORDER.exec(rest);
      const sum = SUMMARY.exec(rest);
      if (nav || sum) {
        if (nav && navOrder === undefined) {
          navOrder = Number(nav[1]);
          changes.push('nav_order comment to front matter');
        }
        if (sum && summary === undefined) {
          summary = sum[1]!.split(/\s+/).join(' ');
          changes.push('summary comment to front matter');
        }
        rest = rest.replace(NAV_ORDER, '').replace(SUMMARY, '');
      }
      if (TOC.test(rest.trim())) {
        edits.push({ start, end, lines: ['::toc'] });
        changes.push('<!-- toc --> to ::toc');
        continue;
      }
      if (/^\s*<video\b/i.test(rest) && convertVideo(rest, start, end, i + 1)) continue;
      const withoutComments = rest.replace(COMMENT, '').trim();
      if (!withoutComments) {
        if (rest.trim()) changes.push('removed an HTML comment');
        edits.push({ start, end, lines: [] });
        continue;
      }
      if (rest !== content) {
        // Metadata comments shared a block with other HTML: drop them and leave the rest.
        edits.push({ start, end, lines: rest.replace(COMMENT, '').split('\n').filter((l) => l.trim()) });
      }
      manual.push({ file, line: start + offset + 1, message: `raw HTML block needs a manual rewrite (it would show as text): ${withoutComments.split('\n')[0]!.slice(0, 70)}` });
    } else if (tok.type === 'paragraph_open' && tok.map && !consumed.has(i)) {
      const [start, end] = tok.map;
      const text = bodyLines.slice(start, end).join('\n');
      if (/^\s*<video\b[\s\S]*(<\/video>|\/>)\s*$/i.test(text) && convertVideo(text, start, end, i + 3)) {
        consumed.add(i);
      }
    } else if (tok.type === 'inline' && tok.children && tok.map && !consumed.has(i - 1)) {
      let line = tok.map[0];
      for (const child of tok.children) {
        if (child.type === 'softbreak' || child.type === 'hardbreak') line++;
        if (child.type !== 'html_inline') continue;
        if (/^<!--/.test(child.content)) {
          // Inline comment: remove it from its line.
          const at = line;
          const existing = edits.find((e) => e.start === at && e.end === at + 1);
          const current = existing ? existing.lines.join('\n') : bodyLines[at]!;
          const updated = removeInline(current, child.content);
          if (existing) existing.lines = [updated];
          else edits.push({ start: at, end: at + 1, lines: [updated] });
          changes.push('removed an inline HTML comment');
        } else {
          manual.push({ file, line: line + offset + 1, message: `inline raw HTML needs a manual rewrite (it would show as text): ${child.content.slice(0, 70)}` });
        }
      }
    }
  }

  if (!edits.length && navOrder === undefined && summary === undefined) {
    return { text: source, changes, manual };
  }

  edits.sort((a, b) => b.start - a.start);
  const lines = [...bodyLines];
  for (const e of edits) lines.splice(e.start, e.end - e.start, ...e.lines);
  let body = lines.join('\n').replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n');

  // Front matter: keep what is there, add what the comments said.
  let front: Record<string, unknown> = {};
  let frontText = '';
  if (fm.yaml !== null) {
    const parsed = parseYaml(fm.yaml);
    if (parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) front = parsed.value as Record<string, unknown>;
    frontText = fm.yaml;
  }
  const additions: Record<string, unknown> = {};
  if (navOrder !== undefined) {
    if (front.nav_order === undefined) additions.nav_order = navOrder;
    else if (front.nav_order !== navOrder) manual.push({ file, line: 1, message: `nav_order comment (${navOrder}) disagrees with front matter (${String(front.nav_order)}); kept the front matter` });
  }
  if (summary !== undefined) {
    if (front.summary === undefined) additions.summary = summary;
    else if (front.summary !== summary) manual.push({ file, line: 1, message: 'summary comment disagrees with front matter; kept the front matter' });
  }
  if (Object.keys(additions).length || fm.yaml !== null) {
    const added = Object.keys(additions).length ? stringify(additions, { lineWidth: 0 }) : '';
    const yaml = `${frontText.replace(/\n*$/, frontText.trim() ? '\n' : '')}${added}`;
    body = `---\n${yaml.trimEnd()}\n---\n${body.startsWith('\n') ? '' : '\n'}${body}`;
  }
  if (!body.endsWith('\n')) body += '\n';
  return { text: body, changes, manual };
}

/** Remove `fragment` from `line`, collapsing the spaces around it to one. No regex from input. */
function removeInline(line: string, fragment: string): string {
  const at = line.indexOf(fragment);
  if (at < 0) return line;
  let start = at;
  while (start > 0 && (line[start - 1] === ' ' || line[start - 1] === '\t')) start--;
  let end = at + fragment.length;
  const hadAfter = end < line.length && (line[end] === ' ' || line[end] === '\t');
  while (end < line.length && (line[end] === ' ' || line[end] === '\t')) end++;
  return `${line.slice(0, start)}${hadAfter && start > 0 ? ' ' : ''}${line.slice(end)}`.replace(/[ \t]+$/, '');
}

/** Rewrite a _section.yaml that only the old flat reader understood. */
export function migrateSectionFile(text: string): { text: string; changed: boolean } {
  const parsed = parseYaml(text);
  if (!parsed.errors.length) return { text, changed: false };
  const values: Record<string, unknown> = {};
  for (const raw of text.split('\n')) {
    const line = raw.split(' #', 1)[0]!.trim();
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf(':');
    if (at < 0) continue;
    const key = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim().replace(/^["']|["']$/g, '');
    values[key] = key === 'nav_order' && /^-?\d+$/.test(value) ? Number(value) : value;
  }
  return { text: stringify(values, { lineWidth: 0 }), changed: true };
}

async function walk(dir: string, out: string[]): Promise<void> {
  for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, out);
    else if (e.isFile() && (e.name.endsWith('.md') || e.name === SECTION_FILE)) out.push(p);
  }
}

export async function migrateCommand(ctx: Context, root: string, opts: { docs?: string; dryRun?: boolean }): Promise<number> {
  const folders: string[] = [];
  if (opts.docs) folders.push(opts.docs);
  else if (await isFile(path.join(root, 'arksaw.yaml'))) {
    const manifest = await loadManifest(root, new Diagnostics());
    folders.push(manifest.docs, manifest.updates);
  } else folders.push('docs');

  const files: string[] = [];
  for (const f of folders) {
    const abs = path.resolve(root, f);
    if (await isDirectory(abs)) await walk(abs, files);
  }
  if (!files.length) throw new CliError(`nothing to migrate in ${folders.join(', ')}`);

  let changed = 0;
  const manual: MigrateNote[] = [];
  for (const abs of files) {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    const text = await readFile(abs, 'utf8');
    if (abs.endsWith(SECTION_FILE)) {
      const result = migrateSectionFile(text);
      if (result.changed) {
        changed++;
        ctx.out(`${rel}: rewritten as YAML\n`);
        if (!opts.dryRun) await writeFile(abs, result.text);
      }
      continue;
    }
    const result = migrateMarkdown(text, rel);
    manual.push(...result.manual);
    if (result.text !== text) {
      changed++;
      const counts = new Map<string, number>();
      for (const c of result.changes) counts.set(c, (counts.get(c) ?? 0) + 1);
      ctx.out(`${rel}: ${[...counts].map(([c, n]) => (n > 1 ? `${c} (${n})` : c)).join(', ')}\n`);
      if (!opts.dryRun) await writeFile(abs, result.text);
    }
  }
  for (const m of manual) ctx.out(`${m.file}:${m.line}: manual ${m.message}\n`);
  ctx.err(`${opts.dryRun ? 'would change' : 'changed'} ${changed} of ${files.length} files; ${manual.length} need a manual fix\n`);
  return 0;
}
