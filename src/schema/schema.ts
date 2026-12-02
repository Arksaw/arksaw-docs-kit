// _section.yaml: a section's title and order, and an optional page schema that every page in the
// folder (except its index.md and any excluded files) must follow.

import { isIsoDate, type Diagnostics } from '../util';
import { parseYaml } from '../compiler/yaml';
import { compileSafePattern, ValueTooLongError, type SafePattern } from '../safe-regex';
import { PRESETS, PRESET_NAMES } from './presets';

export type FieldType = 'string' | 'number' | 'integer' | 'boolean' | 'date' | 'list';
const FIELD_TYPES: FieldType[] = ['string', 'number', 'integer', 'boolean', 'date', 'list'];

export interface FieldSpec {
  type: FieldType;
  required: boolean;
  enum?: (string | number)[];
  pattern?: SafePattern;
  description?: string;
}

export interface HeadingSpec {
  text: string;
  optional: boolean;
  hint?: string;
}

export interface PageSchema {
  filename?: SafePattern;
  exclude: string[];
  fields: Record<string, FieldSpec>;
  additionalFields: boolean;
  headings: HeadingSpec[];
  additionalHeadings: boolean;
  new: { file?: string; title?: string; frontMatter: Record<string, unknown> };
}

export interface SectionConfig {
  title?: string;
  navOrder?: number;
  schemaName?: string;
  page?: PageSchema;
}

const SECTION_KEYS = new Set(['title', 'nav_order', 'schema', 'page']);
const PAGE_KEYS = new Set(['filename', 'exclude', 'fields', 'additionalFields', 'headings', 'additionalHeadings', 'new']);
const FIELD_KEYS = new Set(['type', 'required', 'enum', 'pattern', 'description']);

type Report = (message: string, path: string[]) => void;

/** Parse a raw `page:` mapping. Problems go to `report` with the key path they concern. */
function parsePageSchema(raw: unknown, report: Report, base: string[]): Partial<PageSchema> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    report('"page" must be a mapping', base);
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const out: Partial<PageSchema> = {};
  for (const key of Object.keys(obj)) {
    if (!PAGE_KEYS.has(key)) report(`unknown key "${key}" in page schema`, [...base, key]);
  }
  if (obj.filename !== undefined) {
    if (typeof obj.filename !== 'string') report('"filename" must be a regular expression string', [...base, 'filename']);
    else {
      const compiled = compileSafePattern(obj.filename);
      if (compiled.ok) out.filename = compiled.pattern;
      else report(`"filename" is not a usable regular expression: ${compiled.error}`, [...base, 'filename']);
    }
  }
  if (obj.exclude !== undefined) {
    if (!Array.isArray(obj.exclude) || obj.exclude.some((x) => typeof x !== 'string')) {
      report('"exclude" must be a list of file names', [...base, 'exclude']);
    } else out.exclude = obj.exclude as string[];
  }
  for (const key of ['additionalFields', 'additionalHeadings'] as const) {
    if (obj[key] === undefined) continue;
    if (typeof obj[key] !== 'boolean') report(`"${key}" must be true or false`, [...base, key]);
    else out[key] = obj[key];
  }
  if (obj.fields !== undefined) {
    if (!obj.fields || typeof obj.fields !== 'object' || Array.isArray(obj.fields)) {
      report('"fields" must be a mapping of field name to spec', [...base, 'fields']);
    } else {
      out.fields = {};
      for (const [name, spec] of Object.entries(obj.fields as Record<string, unknown>)) {
        const at = [...base, 'fields', name];
        if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
          report(`field "${name}" must be a mapping with at least "type"`, at);
          continue;
        }
        const s = spec as Record<string, unknown>;
        for (const k of Object.keys(s)) if (!FIELD_KEYS.has(k)) report(`unknown key "${k}" in field "${name}"`, [...at, k]);
        if (!FIELD_TYPES.includes(s.type as FieldType)) {
          report(`field "${name}": "type" must be one of ${FIELD_TYPES.join(', ')}`, [...at, 'type']);
          continue;
        }
        const field: FieldSpec = { type: s.type as FieldType, required: s.required === true };
        if (s.required !== undefined && typeof s.required !== 'boolean') report(`field "${name}": "required" must be true or false`, [...at, 'required']);
        if (s.enum !== undefined) {
          if (!Array.isArray(s.enum) || !s.enum.length || s.enum.some((v) => typeof v !== 'string' && typeof v !== 'number')) {
            report(`field "${name}": "enum" must be a non-empty list of strings or numbers`, [...at, 'enum']);
          } else field.enum = s.enum as (string | number)[];
        }
        if (s.pattern !== undefined) {
          const compiled = compileSafePattern(String(s.pattern));
          if (compiled.ok) field.pattern = compiled.pattern;
          else report(`field "${name}": "pattern" is not a usable regular expression: ${compiled.error}`, [...at, 'pattern']);
        }
        if (typeof s.description === 'string') field.description = s.description;
        out.fields[name] = field;
      }
    }
  }
  if (obj.headings !== undefined) {
    if (!Array.isArray(obj.headings)) report('"headings" must be a list', [...base, 'headings']);
    else {
      out.headings = [];
      for (const h of obj.headings as unknown[]) {
        if (typeof h === 'string' && h.trim()) out.headings.push({ text: h.trim(), optional: false });
        else if (h && typeof h === 'object' && typeof (h as Record<string, unknown>).text === 'string') {
          const hh = h as Record<string, unknown>;
          const spec: HeadingSpec = { text: String(hh.text).trim(), optional: hh.optional === true };
          if (typeof hh.hint === 'string') spec.hint = hh.hint;
          for (const k of Object.keys(hh)) {
            if (!['text', 'optional', 'hint'].includes(k)) report(`unknown key "${k}" in heading "${spec.text}"`, [...base, 'headings']);
          }
          out.headings.push(spec);
        } else report('each heading must be a string or a mapping with "text"', [...base, 'headings']);
      }
      const seen = new Set<string>();
      for (const h of out.headings) {
        const key = h.text.toLowerCase();
        if (seen.has(key)) report(`heading "${h.text}" is listed twice`, [...base, 'headings']);
        seen.add(key);
      }
    }
  }
  if (obj.new !== undefined) {
    const n = obj.new as Record<string, unknown>;
    if (!n || typeof n !== 'object' || Array.isArray(n)) report('"new" must be a mapping', [...base, 'new']);
    else {
      out.new = { frontMatter: {} };
      if (typeof n.file === 'string') {
        const problem = fileTemplateProblem(n.file);
        if (problem) report(`"new.file" ${problem}`, [...base, 'new', 'file']);
        else out.new.file = n.file;
      }
      if (typeof n.title === 'string') out.new.title = n.title;
      if (n.frontMatter && typeof n.frontMatter === 'object' && !Array.isArray(n.frontMatter)) {
        out.new.frontMatter = n.frontMatter as Record<string, unknown>;
      }
      for (const k of Object.keys(n)) {
        if (!['file', 'title', 'frontMatter'].includes(k)) report(`unknown key "${k}" in "new"`, [...base, 'new', k]);
      }
    }
  }
  return out;
}

function completeSchema(parts: Partial<PageSchema>[]): PageSchema {
  const schema: PageSchema = {
    exclude: [],
    fields: {},
    additionalFields: true,
    headings: [],
    additionalHeadings: true,
    new: { frontMatter: {} },
  };
  for (const p of parts) {
    if (p.filename) schema.filename = p.filename;
    if (p.exclude) schema.exclude = p.exclude;
    if (p.fields) schema.fields = { ...schema.fields, ...p.fields };
    if (p.additionalFields !== undefined) schema.additionalFields = p.additionalFields;
    if (p.headings) schema.headings = p.headings;
    if (p.additionalHeadings !== undefined) schema.additionalHeadings = p.additionalHeadings;
    if (p.new) schema.new = { ...schema.new, ...p.new, frontMatter: { ...schema.new.frontMatter, ...p.new.frontMatter } };
  }
  return schema;
}

/**
 * Why a `new.file` template (or a file name filled from one) is not a plain .md file name inside
 * the section, or null when it is.
 */
export function fileTemplateProblem(name: string): string | null {
  if (/[/\\]/.test(name)) return 'must be a file name, not a path (no "/" or "\\")';
  if (name.startsWith('.')) return 'must not start with "."';
  if (!name.toLowerCase().endsWith('.md')) return 'must end in ".md"';
  if (name.length > 200) return 'is too long';
  return null;
}

const presetCache = new Map<string, Partial<PageSchema>>();

export function loadPreset(name: string): Partial<PageSchema> | undefined {
  if (presetCache.has(name)) return presetCache.get(name);
  const text = PRESETS[name];
  if (text === undefined) return undefined;
  const parsed = parseYaml(text);
  const problems: string[] = [];
  const schema = parsePageSchema(parsed.value, (m) => problems.push(m), []);
  if (parsed.errors.length || problems.length || !schema) {
    throw new Error(`built-in preset ${name} is invalid: ${[...parsed.errors.map((e) => e.message), ...problems].join('; ')}`);
  }
  presetCache.set(name, schema);
  return schema;
}

/** Parse a _section.yaml. `file` is its project-relative path, for diagnostics. */
export function parseSectionConfig(text: string, file: string, diags: Diagnostics): SectionConfig {
  const parsed = parseYaml(text);
  for (const e of parsed.errors) diags.error('section.yaml', e.message, file, e.line);
  if (parsed.errors.length) return {};
  if (parsed.value === null || parsed.value === undefined) return {};
  if (typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    diags.error('section.invalid', '_section.yaml must be a mapping', file, 1);
    return {};
  }
  const obj = parsed.value as Record<string, unknown>;
  const config: SectionConfig = {};
  for (const key of Object.keys(obj)) {
    if (!SECTION_KEYS.has(key)) diags.warn('section.unknown_key', `unknown key "${key}"`, file, parsed.lineOf([key]));
  }
  if (obj.title !== undefined) {
    if (typeof obj.title !== 'string' || !obj.title.trim()) diags.error('section.title', '"title" must be a non-empty string', file, parsed.lineOf(['title']));
    else config.title = obj.title.trim();
  }
  if (obj.nav_order !== undefined) {
    if (typeof obj.nav_order !== 'number' || !Number.isFinite(obj.nav_order)) diags.error('section.nav_order', '"nav_order" must be a number', file, parsed.lineOf(['nav_order']));
    else config.navOrder = obj.nav_order;
  }
  const report: Report = (message, p) => diags.error('schema.invalid', message, file, parsed.lineOf(p) ?? parsed.lineOf(['page']) ?? 1);
  const parts: Partial<PageSchema>[] = [];
  if (obj.schema !== undefined) {
    const preset = typeof obj.schema === 'string' ? loadPreset(obj.schema) : undefined;
    if (!preset) {
      diags.error('schema.preset.unknown', `unknown schema ${JSON.stringify(obj.schema)}; available: ${PRESET_NAMES.join(', ')}`, file, parsed.lineOf(['schema']));
    } else {
      config.schemaName = obj.schema as string;
      parts.push(preset);
    }
  }
  const local = parsePageSchema(obj.page, report, ['page']);
  if (local) parts.push(local);
  if (parts.length) config.page = completeSchema(parts);
  return config;
}

// ---------------------------------------------------------------- validation

export interface PageForSchema {
  file: string;
  fileName: string;
  frontMatter: Record<string, unknown>;
  /** 1-based line of a front matter key, if present. */
  fieldLine(key: string): number | undefined;
  frontMatterLine: number;
  /** h2 headings with 1-based lines. */
  h2: { text: string; line: number }[];
  lastLine: number;
}

/** Keys the contract defines for every page; additionalFields never rejects them. */
const CONTRACT_FIELDS = new Set(['summary', 'nav_order', 'date', 'draft', 'tags']);

export function typeMatches(value: unknown, type: FieldType): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'date':
      return isIsoDate(value);
    case 'list':
      return Array.isArray(value) && value.every((v) => typeof v === 'string');
  }
}

const TYPE_NAMES: Record<FieldType, string> = {
  string: 'a string',
  number: 'a number',
  integer: 'a whole number',
  boolean: 'true or false',
  date: 'an ISO date (YYYY-MM-DD)',
  list: 'a list of strings',
};

function safeTest(pattern: SafePattern, value: string): boolean {
  try {
    return pattern.test(value);
  } catch (err) {
    if (err instanceof ValueTooLongError) return false;
    throw err;
  }
}

export function validatePage(schema: PageSchema, page: PageForSchema, diags: Diagnostics): void {
  const { file } = page;
  if (schema.filename && !safeTest(schema.filename, page.fileName)) {
    diags.error('schema.filename', `file name "${page.fileName}" does not match the section's pattern ${schema.filename.source}`, file, 1);
  }

  for (const [name, spec] of Object.entries(schema.fields)) {
    const value = page.frontMatter[name];
    const line = page.fieldLine(name) ?? page.frontMatterLine;
    if (value === undefined || value === null || value === '') {
      if (spec.required) diags.error('schema.field.missing', `front matter field "${name}" is required${spec.description ? ` (${spec.description})` : ''}`, file, line);
      continue;
    }
    if (!typeMatches(value, spec.type)) {
      diags.error('schema.field.type', `front matter field "${name}" must be ${TYPE_NAMES[spec.type]}`, file, line);
      continue;
    }
    if (spec.enum) {
      const values = Array.isArray(value) ? value : [value];
      for (const v of values) {
        if (!spec.enum.includes(v as string | number)) {
          diags.error('schema.field.enum', `front matter field "${name}" is ${JSON.stringify(v)}; allowed: ${spec.enum.join(', ')}`, file, line);
        }
      }
    }
    if (spec.pattern) {
      const values = Array.isArray(value) ? value : [value];
      for (const v of values) {
        let matches: boolean;
        try {
          matches = spec.pattern.test(String(v));
        } catch (err) {
          if (!(err instanceof ValueTooLongError)) throw err;
          diags.error('schema.field.pattern', `front matter field "${name}" is too long to check against its pattern (${err.message})`, file, line);
          continue;
        }
        if (!matches) diags.error('schema.field.pattern', `front matter field "${name}" does not match ${spec.pattern.source}`, file, line);
      }
    }
  }
  if (!schema.additionalFields) {
    for (const key of Object.keys(page.frontMatter)) {
      if (!(key in schema.fields) && !CONTRACT_FIELDS.has(key)) {
        diags.error('schema.field.unknown', `front matter field "${key}" is not in the section's schema`, file, page.fieldLine(key) ?? page.frontMatterLine);
      }
    }
  }

  if (!schema.headings.length && schema.additionalHeadings) return;
  const indexOf = new Map(schema.headings.map((h, i) => [h.text.toLowerCase(), i]));
  const seen = new Map<number, number>(); // schema index -> line
  let last = -1;
  let lastText = '';
  for (const h of page.h2) {
    const i = indexOf.get(h.text.trim().toLowerCase());
    if (i === undefined) {
      if (!schema.additionalHeadings) {
        diags.error('schema.heading.unexpected', `heading "## ${h.text}" is not in the section's template`, file, h.line);
      }
      continue;
    }
    if (seen.has(i)) {
      diags.error('schema.heading.duplicate', `heading "## ${h.text}" appears more than once`, file, h.line);
      continue;
    }
    if (i < last) {
      diags.error('schema.heading.order', `heading "## ${h.text}" must come before "## ${lastText}"`, file, h.line);
    } else {
      last = i;
      lastText = h.text;
    }
    seen.set(i, h.line);
  }
  schema.headings.forEach((spec, i) => {
    if (spec.optional || seen.has(i)) return;
    // Report it where it belongs: at the first later heading that is present.
    let line = page.lastLine;
    for (let j = i + 1; j < schema.headings.length; j++) {
      const l = seen.get(j);
      if (l !== undefined) {
        line = l;
        break;
      }
    }
    diags.error('schema.heading.missing', `required heading "## ${spec.text}" is missing`, file, line);
  });
}
