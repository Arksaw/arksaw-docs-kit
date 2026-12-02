// `arksaw-docs new <section> "<title>"`: scaffold a page from its section's schema.

import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { stringify } from 'yaml';
import { loadManifest } from '../compiler/manifest';
import { isDirectory, isFile } from '../compiler/media';
import { SECTION_FILE } from '../compiler/compile';
import { RE2JS } from 're2js';
import { MAX_TESTED_LENGTH, quoteLiteral } from '../safe-regex';
import { fileTemplateProblem, parseSectionConfig, type FieldSpec, type PageSchema } from '../schema/schema';
import { Diagnostics, fileSlug, formatDiagnostic } from '../util';
import { ensureManifest } from './check';
import { CliError, type Context } from './context';

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Fill {title}, {slug}, {date}, {n} and {n:3} (zero-padded) in a template. */
export function fillTemplate(template: string, vars: { title: string; slug: string; date: string; n: number }): string {
  return template.replace(/\{(title|slug|date|n)(?::(\d+))?\}/g, (_, name: string, width?: string) => {
    if (name === 'n') return String(vars.n).padStart(Math.min(width ? Number(width) : 0, 10), '0');
    return String(vars[name as 'title' | 'slug' | 'date']);
  });
}

/** The next {n} for a file template: one more than the highest number any existing file has. */
export function nextNumber(template: string, files: string[]): number {
  if (!/\{n(?::\d+)?\}/.test(template)) return 1;
  const source = `^${template
    .split(/(\{(?:title|slug|date|n)(?::\d+)?\})/)
    .map((part) => {
      if (/^\{n(?::\d+)?\}$/.test(part)) return '(\\d+)';
      if (/^\{(title|slug|date)\}$/.test(part)) return '.+?';
      return quoteLiteral(part);
    })
    .join('')}$`;
  const compiled = RE2JS.compile(source);
  let max = 0;
  for (const f of files) {
    if (f.length > MAX_TESTED_LENGTH) continue;
    const m = compiled.matcher(f);
    if (m.matches()) max = Math.max(max, Number(m.group(1)));
  }
  return max + 1;
}

function defaultValue(spec: FieldSpec): unknown {
  if (spec.enum?.length) return spec.enum[0];
  switch (spec.type) {
    case 'date':
      return today();
    case 'boolean':
      return false;
    case 'list':
      return [];
    default:
      return '';
  }
}

export function scaffold(schema: PageSchema | undefined, title: string, files: string[]): { file: string; text: string; todo: string[]; optional: string[] } {
  const slug = fileSlug(title);
  const fileTemplate = schema?.new.file ?? '{slug}.md';
  const vars = { title, slug, date: today(), n: nextNumber(fileTemplate, files) };
  const file = fillTemplate(fileTemplate, vars);
  const problem = fileTemplateProblem(file);
  if (problem) throw new CliError(`the new page's file name "${file}" ${problem}; change the title or the section's new.file template`);
  const heading = fillTemplate(schema?.new.title ?? '{title}', vars);

  const fm: Record<string, unknown> = {};
  const todo: string[] = [];
  const fields = schema?.fields ?? {};
  const preset = schema?.new.frontMatter ?? {};
  const keys = [...new Set(['summary', ...Object.keys(fields).filter((k) => fields[k]!.required), ...Object.keys(preset)])];
  for (const key of keys) {
    const spec = fields[key];
    let value: unknown;
    if (key in preset) {
      value = typeof preset[key] === 'string' ? fillTemplate(preset[key] as string, vars) : preset[key];
      if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) && (spec?.type === 'integer' || spec?.type === 'number' || key === 'nav_order')) {
        value = Number(value);
      }
    } else if (spec) {
      value = defaultValue(spec);
    } else {
      continue; // summary without a schema that asks for it: the first paragraph serves
    }
    if (value === '') todo.push(key);
    fm[key] = value;
  }

  const body: string[] = [`# ${heading}`, ''];
  const optional: string[] = [];
  for (const h of schema?.headings ?? []) {
    if (h.optional) {
      optional.push(h.text);
      continue;
    }
    body.push(`## ${h.text}`, '', h.hint ?? '', '');
  }
  if (!schema?.headings.length) body.push('Write the page here.', '');
  const front = Object.keys(fm).length ? `---\n${stringify(fm, { lineWidth: 0 }).trimEnd()}\n---\n\n` : '';
  return { file, text: `${front}${body.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`, todo, optional };
}

export async function newCommand(ctx: Context, root: string, section: string, title: string): Promise<number> {
  await ensureManifest(root);
  if (!title.trim()) throw new CliError('give the page a title: arksaw-docs new <section> "<title>"');
  const diags = new Diagnostics();
  const manifest = await loadManifest(root, diags);
  const key = path.posix.normalize(section.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '') || '.');
  if (key.startsWith('..')) throw new CliError(`section must be a folder inside ${manifest.docs}/`);
  const folder = path.join(root, manifest.docs, key === '.' ? '' : key);
  if (!(await isDirectory(folder))) throw new CliError(`no section folder ${path.relative(root, folder)}; create it first`);

  let schema: PageSchema | undefined;
  const configFile = path.join(folder, SECTION_FILE);
  if (await isFile(configFile)) {
    const config = parseSectionConfig(await readFile(configFile, 'utf8'), path.relative(root, configFile), diags);
    if (diags.hasErrors) {
      for (const d of diags.sorted()) ctx.err(`${formatDiagnostic(d)}\n`);
      throw new CliError(`fix ${SECTION_FILE} first`);
    }
    schema = config.page;
  }
  const existing = (await readdir(folder)).filter((f) => f.endsWith('.md'));
  const page = scaffold(schema, title.trim(), existing);
  const dest = path.join(folder, page.file);
  if (await isFile(dest)) throw new CliError(`${path.relative(ctx.cwd, dest)} already exists`);
  if (schema?.filename && !schema.filename.test(page.file)) {
    ctx.err(`warning: ${page.file} does not match the section's file name pattern ${schema.filename.source}; rename it\n`);
  }
  await writeFile(dest, page.text, { flag: 'wx' });
  ctx.out(`${path.relative(ctx.cwd, dest)}\n`);
  if (page.todo.length) ctx.err(`fill in the front matter: ${page.todo.join(', ')}\n`);
  if (page.optional.length) ctx.err(`optional headings you can add: ${page.optional.map((h) => `"## ${h}"`).join(', ')}\n`);
  return 0;
}
