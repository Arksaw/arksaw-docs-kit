// OpenAPI 3.0 and 3.1 documents rendered to static HTML (CONTRACT.md section 4).
//
// The document is untrusted input: every string from it is escaped, descriptions go through the
// same Markdown pipeline as pages (raw HTML off, only http, https and mailto links kept, images
// dropped), property lookups only see the document's own keys, and every walk is bounded in
// depth, node count and output size, so a small hostile document cannot make the compile slow or
// its output large. Only "#/..." references inside the one file are followed. What the reference
// cannot show is reported as a warning (openapi.unsupported), never dropped silently.

import { isMap, isScalar, isSeq, LineCounter, parseDocument, type Document } from 'yaml';
import { escapeHtml } from '../util';
import { highlightCode } from './highlight';
import { markdown, type Token } from './markdown';

export interface OpenApiProblem {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  line?: number;
}

export interface OpenApiRender {
  html: string;
  problems: OpenApiProblem[];
}

/**
 * Gives a heading an id that is unique on the page and records it in the page's headings.
 * `preferred` is the text to build the id from (an operationId, say); `text` is what is shown.
 */
export type AllocateId = (level: 2 | 3, text: string, preferred: string) => string;

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
/** How deep the generic walks go before giving up. */
const MAX_DEPTH = 128;
/** Most nodes the document walks visit. */
const MAX_NODES = 2_000_000;
/** How deep a schema is drawn inline. */
const MAX_SCHEMA_DEPTH = 10;
/** Most schema nodes (drawn or labelled) for one reference, so shared references cannot multiply work. */
const MAX_SCHEMA_NODES = 40_000;
/** Most characters of HTML one reference produces. */
export const MAX_OPENAPI_HTML = 4_000_000;
/** Longest example shown, in characters. */
const MAX_EXAMPLE_CHARS = 20_000;
/** Most problems reported for one document. */
const MAX_PROBLEMS = 100;
const MAX_REF_HOPS = 32;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Obj = { [key: string]: Json };
type Path = (string | number)[];

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A key of the document's own, never one inherited from Object.prototype. */
function own(o: unknown, key: string): Json | undefined {
  return isObj(o) && Object.hasOwn(o, key) ? o[key] : undefined;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
}

/** Keys of a map from the document, without extensions ("x-..."). */
function keys(o: Obj): string[] {
  return Object.keys(o).filter((k) => !k.startsWith('x-'));
}

class Problems {
  readonly list: OpenApiProblem[] = [];
  private readonly seen = new Set<string>();
  constructor(private readonly lineOf: (path: Path) => number | undefined) {}
  /** True once the problem list is full: further problems are not recorded. */
  get full(): boolean {
    return this.list.length >= MAX_PROBLEMS;
  }
  add(severity: 'error' | 'warning', code: string, message: string, path?: Path): void {
    const key = `${code}\0${message}`;
    if (this.full || this.seen.has(key)) return;
    this.seen.add(key);
    const p: OpenApiProblem = { severity, code, message };
    const line = path ? this.lineOf(path) : undefined;
    if (line) p.line = line;
    this.list.push(p);
    if (this.full) this.list.push({ severity, code, message: `more than ${MAX_PROBLEMS} problems; only the first are listed` });
  }
  get failed(): boolean {
    return this.list.some((p) => p.severity === 'error');
  }
}

/** Parse YAML or JSON (JSON is read as YAML 1.2) and render it. Never throws. */
export function renderOpenApi(text: string, allocateId: AllocateId): OpenApiRender {
  const lineCounter = new LineCounter();
  let doc: Document.Parsed;
  try {
    // Duplicate keys are found below in one linear pass; the parser's own check is quadratic.
    doc = parseDocument(text, { lineCounter, schema: 'core', prettyErrors: false, uniqueKeys: false, merge: true });
  } catch (err) {
    return { html: '', problems: [{ severity: 'error', code: 'openapi.invalid', message: `cannot parse: ${err instanceof Error ? err.message : String(err)}` }] };
  }
  const lineAt = (offset: number) => lineCounter.linePos(offset).line;
  if (doc.errors.length) {
    const e = doc.errors[0]!;
    return {
      html: '',
      problems: [{ severity: 'error', code: 'openapi.invalid', message: `not valid YAML or JSON: ${e.message.split('\n')[0]}`, line: e.pos ? lineAt(e.pos[0]) : undefined }],
    };
  }
  /** The YAML node at a path, comparing keys as text so `200:` and "200" both match. */
  const nodeAt = (path: Path): unknown => {
    let node: unknown = doc.contents;
    for (const seg of path) {
      if (isMap(node)) {
        const pair = node.items.find((p) => isScalar(p.key) && String(p.key.value) === String(seg));
        if (!pair) return undefined;
        node = pair.value;
      } else if (isSeq(node)) {
        node = node.items[Number(seg)];
      } else return undefined;
    }
    return node;
  };
  const lineOf = (path: Path): number | undefined => {
    for (let n = path.length; n >= 0; n--) {
      const node = nodeAt(path.slice(0, n)) as { range?: [number, number, number] } | undefined;
      if (node?.range) return lineAt(node.range[0]);
    }
    return undefined;
  };
  const problems = new Problems(lineOf);
  duplicateKeys(doc, problems, lineAt);
  if (problems.failed) return { html: '', problems: problems.list };
  let value: unknown;
  try {
    value = doc.toJS({ maxAliasCount: 100 });
  } catch (err) {
    return { html: '', problems: [{ severity: 'error', code: 'openapi.invalid', message: `cannot read the document: ${err instanceof Error ? err.message : String(err)}` }] };
  }
  // info.version as written: "1.0", not the number 1.
  const versionNode = nodeAt(['info', 'version']) as { range?: [number, number, number] } | undefined;
  const version = isScalar(versionNode) && typeof versionNode.value === 'number' && versionNode.range ? text.slice(versionNode.range[0], versionNode.range[1]).trim() : undefined;
  try {
    const html = new Renderer(value, problems, allocateId, version).render();
    return { html: problems.failed ? '' : html, problems: problems.list };
  } catch (err) {
    const message = err instanceof RangeError ? 'the document is nested too deeply' : `cannot render: ${err instanceof Error ? err.message : String(err)}`;
    problems.add('error', 'openapi.invalid', message);
    return { html: '', problems: problems.list };
  }
}

/** Report keys given twice in one mapping, in one pass over the document. */
function duplicateKeys(doc: Document.Parsed, problems: Problems, lineAt: (offset: number) => number): void {
  const stack: unknown[] = [doc.contents];
  let count = 0;
  while (stack.length && !problems.full) {
    const node = stack.pop();
    if (++count > MAX_NODES) return;
    if (isMap(node)) {
      const seen = new Set<string>();
      for (const pair of node.items) {
        if (isScalar(pair.key)) {
          const k = String(pair.key.value);
          if (k !== '<<' && seen.has(k)) {
            if (problems.list.length < MAX_PROBLEMS) {
              problems.list.push({ severity: 'error', code: 'openapi.invalid', message: `key "${k.slice(0, 80)}" is given twice in one mapping`, line: pair.key.range ? lineAt(pair.key.range[0]) : undefined });
            }
          }
          seen.add(k);
        }
        stack.push(pair.value);
      }
    } else if (isSeq(node)) {
      for (const item of node.items) stack.push(item);
    }
  }
}

/** Decode a "#/a/b~1c" JSON pointer into its segments. Null when it is not a local pointer. */
function pointerSegments(ref: string): string[] | null {
  if (ref === '#') return [];
  if (!ref.startsWith('#/')) return null;
  return ref
    .slice(2)
    .split('/')
    .map((seg) => {
      let s = seg;
      try {
        s = decodeURIComponent(seg);
      } catch {
        /* keep it as written */
      }
      return s.replaceAll('~1', '/').replaceAll('~0', '~');
    });
}

/** Keys of name maps: their children are named entries, never keywords. */
const NAME_MAPS = new Set([
  'properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'paths', 'webhooks',
  'schemas', 'responses', 'parameters', 'requestBodies', 'headers', 'securitySchemes', 'links',
  'callbacks', 'pathItems', 'content', 'encoding', 'variables', 'examples', 'mapping',
]);
/** Keywords whose values are data, not structure: a "$ref" inside them is just a value. */
const DATA_KEYWORDS = new Set(['example', 'default', 'const', 'enum', 'externalValue']);

// What the reference shows, per object. Other keys (except "x-..." extensions) are reported.
const KNOWN = {
  root: ['openapi', 'info', 'servers', 'paths', 'webhooks', 'components', 'security', 'tags', 'externalDocs', 'jsonSchemaDialect'],
  info: ['title', 'version', 'summary', 'description', 'termsOfService', 'contact', 'license'],
  pathItem: ['$ref', 'summary', 'description', 'servers', 'parameters', ...METHODS],
  operation: ['tags', 'summary', 'description', 'externalDocs', 'operationId', 'parameters', 'requestBody', 'responses', 'callbacks', 'deprecated', 'security', 'servers'],
  parameter: ['$ref', 'name', 'in', 'description', 'required', 'deprecated', 'allowEmptyValue', 'style', 'explode', 'allowReserved', 'schema', 'example', 'examples', 'content'],
  requestBody: ['$ref', 'description', 'content', 'required'],
  mediaType: ['schema', 'example', 'examples'],
  response: ['$ref', 'description', 'headers', 'content', 'links'],
  schema: [
    '$ref', 'type', 'format', 'title', 'description', 'default', 'enum', 'const', 'nullable', 'readOnly', 'writeOnly', 'deprecated',
    'example', 'examples', 'properties', 'required', 'additionalProperties', 'patternProperties', 'items', 'prefixItems', 'allOf',
    'oneOf', 'anyOf', 'not', 'if', 'then', 'else', 'discriminator', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
    'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems', 'uniqueItems', 'minProperties', 'maxProperties', 'multipleOf',
    'externalDocs', 'contentMediaType', 'contentEncoding',
    // Metadata with nothing to show.
    '$schema', '$id', '$comment', '$defs', 'definitions', '$anchor', '$dynamicAnchor', 'xml',
  ],
};

interface Operation {
  method: string;
  path: string;
  op: Obj;
  pathItem: Obj;
  where: Path;
  id: string;
  title: string;
}

class Renderer {
  private nodes = 0;
  private chars = 0;
  private truncated = false;
  /** Heading id of each component schema, by name. */
  private readonly schemaIds = new Map<string, string>();
  private readonly markdownCache = new Map<string, string>();

  constructor(
    private readonly doc: unknown,
    private readonly problems: Problems,
    private readonly allocateId: AllocateId,
    private readonly versionText: string | undefined,
  ) {}

  /** Report keys of an object the reference does not show. */
  private unknownKeys(o: unknown, known: readonly string[], what: string, where?: Path): void {
    if (!isObj(o)) return;
    for (const k of keys(o)) {
      if (!known.includes(k)) this.problems.add('warning', 'openapi.unsupported', `"${k.slice(0, 60)}" in ${what} is not shown in the reference`, where ? [...where, k] : undefined);
    }
  }

  render(): string {
    const doc = this.doc;
    if (!isObj(doc)) {
      this.problems.add('error', 'openapi.invalid', 'the document must be a mapping with "openapi", "info" and "paths"');
      return '';
    }
    if (own(doc, 'swagger') !== undefined) {
      this.problems.add('error', 'openapi.version', `this is a Swagger ${str(own(doc, 'swagger')) || '2.0'} document; convert it to OpenAPI 3 (for example with swagger2openapi) and reference the result`, ['swagger']);
      return '';
    }
    const version = own(doc, 'openapi');
    const v = typeof version === 'number' ? String(version) : str(version);
    if (version === undefined) {
      this.problems.add('error', 'openapi.invalid', 'the document has no "openapi" version field; it must be an OpenAPI 3.0 or 3.1 document');
      return '';
    }
    if (!/^3\.[01](\.\d+)?(-[0-9A-Za-z.-]+)?$/.test(v)) {
      this.problems.add('error', 'openapi.version', `OpenAPI ${v.slice(0, 20)} is not supported; use OpenAPI 3.0 or 3.1`, ['openapi']);
      return '';
    }
    const info = own(doc, 'info');
    if (!isObj(info) || !str(own(info, 'title')) || !str(own(info, 'version'))) {
      this.problems.add('error', 'openapi.invalid', '"info" must have a "title" and a "version"', ['info']);
      return '';
    }
    const paths = own(doc, 'paths');
    if (paths !== undefined && !isObj(paths)) this.problems.add('error', 'openapi.invalid', '"paths" must be a mapping of paths to path items', ['paths']);
    const components = own(doc, 'components');
    if (components !== undefined && !isObj(components)) this.problems.add('error', 'openapi.invalid', '"components" must be a mapping', ['components']);
    const schemas = own(components, 'schemas');
    if (schemas !== undefined && !isObj(schemas)) this.problems.add('error', 'openapi.invalid', '"components.schemas" must be a mapping', ['components', 'schemas']);

    this.checkReferences();
    if (this.problems.failed) return '';
    this.unknownKeys(doc, KNOWN.root, 'the document');
    this.unknownKeys(info, KNOWN.info, '"info"', ['info']);

    // Plan the headings in document order, so their ids are allocated in that order and links to
    // schemas are known before anything is drawn.
    const groups = this.groupOperations(isObj(paths) ? paths : {}, ['paths'], false);
    const webhooks = own(doc, 'webhooks');
    const hookOps = isObj(webhooks) ? this.groupOperations(webhooks, ['webhooks'], true).flatMap((g) => g.ops) : [];
    const tagIds = new Map<string, string>();
    for (const g of groups) {
      tagIds.set(g.name, this.allocateId(2, g.name, g.name));
      for (const op of g.ops) op.id = this.allocateId(3, op.title, str(own(op.op, 'operationId')) || `${op.method} ${op.path}`);
    }
    let hooksId = '';
    if (hookOps.length) {
      hooksId = this.allocateId(2, 'Webhooks', 'webhooks');
      for (const op of hookOps) op.id = this.allocateId(3, op.title, `webhook ${op.path} ${op.method}`);
    }
    let schemasId = '';
    const schemaNames = isObj(schemas) ? Object.keys(schemas) : [];
    if (schemaNames.length) {
      schemasId = this.allocateId(2, 'Schemas', 'schemas');
      for (const name of schemaNames) this.schemaIds.set(name, this.allocateId(3, name, `schema ${name}`));
    }

    const out: string[] = ['<div class="ak-api">', this.infoHtml(doc, info)];
    const emit = (html: string) => {
      this.chars += html.length;
      out.push(html);
    };
    const full = () => this.chars > MAX_OPENAPI_HTML || this.nodes > MAX_SCHEMA_NODES;
    for (const g of groups) {
      emit(heading(2, tagIds.get(g.name)!, escapeHtml(g.name)));
      if (g.description) emit(this.markdownHtml(g.description));
      for (const op of g.ops) emit(full() ? this.skipped(op) : this.operationHtml(op));
    }
    if (hookOps.length) {
      emit(heading(2, hooksId, 'Webhooks'));
      for (const op of hookOps) emit(full() ? this.skipped(op) : this.operationHtml(op));
    }
    if (schemaNames.length && isObj(schemas)) {
      emit(heading(2, schemasId, 'Schemas'));
      for (const name of schemaNames) {
        const body = full() ? '<p class="ak-api-meta">Not shown: the reference is too large.</p>' : this.schemaBlock(schemas[name], true, ['components', 'schemas', name]);
        emit(`<section class="ak-api-schema">${heading(3, this.schemaIds.get(name)!, `<code>${escapeHtml(name)}</code>`)}\n${body}\n</section>`);
      }
    }
    out.push('</div>');
    if (this.truncated) {
      this.problems.add('warning', 'openapi.truncated', `the document is too large or too deeply nested to draw in full; parts are left out`);
    }
    return out.join('\n');
  }

  /** An operation left out because the reference is already as large as it may be. */
  private skipped(o: Operation): string {
    this.truncated = true;
    return `<section class="ak-api-op">${heading(3, o.id, `<span class="ak-api-method ak-api-method-${o.method}">${o.method.toUpperCase()}</span> <code class="ak-api-path">${escapeHtml(o.path)}</code>`)}\n<p class="ak-api-meta">Not shown: the reference is too large.</p></section>`;
  }

  // ------------------------------------------------------------ references

  /**
   * Check every "$ref" in a structural position: only "#/..." pointers that resolve are allowed.
   * Values of data keywords (example, default, const, enum) are not references.
   */
  private checkReferences(): void {
    const stack: { node: unknown; path: Path; named: boolean; depth: number }[] = [{ node: this.doc, path: [], named: false, depth: 0 }];
    let count = 0;
    while (stack.length && !this.problems.full) {
      const { node, path, named, depth } = stack.pop()!;
      if (++count > MAX_NODES) {
        this.problems.add('error', 'openapi.invalid', 'the document is too large');
        return;
      }
      if (depth > MAX_DEPTH) {
        this.problems.add('error', 'openapi.invalid', 'the document is nested too deeply', path.slice(0, 20));
        return;
      }
      if (Array.isArray(node)) {
        node.forEach((child, i) => stack.push({ node: child, path: [...path, i], named: false, depth: depth + 1 }));
        continue;
      }
      if (!isObj(node)) continue;
      if (!named) {
        const ref = own(node, '$ref');
        if (typeof ref === 'string') this.resolveRef(ref, [...path, '$ref']);
      }
      for (const key of Object.keys(node)) {
        if (!named && (DATA_KEYWORDS.has(key) || key.startsWith('x-') || (key === 'examples' && Array.isArray(node[key])) || key === '$ref')) continue;
        // An Example Object's value is data.
        if (!named && key === 'value' && path[path.length - 2] === 'examples') continue;
        stack.push({ node: node[key], path: [...path, key], named: !named && NAME_MAPS.has(key) && key !== 'mapping', depth: depth + 1 });
      }
    }
  }

  /** The target of a "#/..." reference, or undefined after reporting a problem. */
  private resolveRef(ref: string, where?: Path): Json | undefined {
    const segments = pointerSegments(ref);
    if (!segments) {
      this.problems.add(
        'error',
        'openapi.ref.unresolved',
        `reference "${ref.slice(0, 120)}" points outside this file; only references inside the document ("#/...") are followed. Bundle the specification into one file first`,
        where,
      );
      return undefined;
    }
    let node: unknown = this.doc;
    for (const seg of segments) {
      if (Array.isArray(node) && /^\d+$/.test(seg) && Number(seg) < node.length) node = node[Number(seg)];
      else if (isObj(node) && Object.hasOwn(node, seg)) node = node[seg];
      else {
        this.problems.add('error', 'openapi.ref.unresolved', `reference "${ref.slice(0, 120)}" points to nothing in the document`, where);
        return undefined;
      }
    }
    return node as Json;
  }

  /** Follow a chain of "$ref"s to a plain object (path items, parameters, responses, bodies, examples). */
  private deref(node: unknown, where?: Path): Obj | undefined {
    let current: unknown = node;
    for (let hops = 0; hops < MAX_REF_HOPS; hops++) {
      const ref = own(current, '$ref');
      if (typeof ref !== 'string') return isObj(current) ? current : undefined;
      current = this.resolveRef(ref, where);
      if (current === undefined) return undefined;
    }
    this.problems.add('error', 'openapi.ref.unresolved', `references form a cycle or a chain longer than ${MAX_REF_HOPS}`, where);
    return undefined;
  }

  // ------------------------------------------------------------ structure

  private groupOperations(paths: Obj, base: string[], webhooks: boolean): { name: string; description: string; ops: Operation[] }[] {
    const declared = own(this.doc, 'tags');
    const groups = new Map<string, { name: string; description: string; ops: Operation[] }>();
    if (!webhooks && Array.isArray(declared)) {
      for (const t of declared) {
        const name = str(own(t, 'name'));
        if (name && !groups.has(name)) groups.set(name, { name, description: str(own(t, 'description')), ops: [] });
      }
    }
    const untagged: Operation[] = [];
    for (const path of keys(paths)) {
      const raw = paths[path];
      const item = this.deref(raw, [...base, path]);
      if (!item) {
        if (!isObj(raw)) this.problems.add('error', 'openapi.invalid', `the path item for "${path.slice(0, 80)}" must be a mapping`, [...base, path]);
        continue;
      }
      this.unknownKeys(item, KNOWN.pathItem, `the path item "${path.slice(0, 60)}"`, [...base, path]);
      if (!webhooks && !path.startsWith('/')) this.problems.add('warning', 'openapi.path', `path "${path.slice(0, 80)}" does not start with "/"`, [...base, path]);
      for (const method of Object.keys(item)) {
        if (!METHODS.includes(method)) continue;
        const op = item[method];
        const where = [...base, path, method];
        if (!isObj(op)) {
          this.problems.add('error', 'openapi.invalid', `${method.toUpperCase()} ${path.slice(0, 80)} must be a mapping`, where);
          continue;
        }
        this.unknownKeys(op, KNOWN.operation, `${method.toUpperCase()} ${path.slice(0, 60)}`, where);
        const summary = str(own(op, 'summary')).trim();
        const make = (): Operation => ({ method, path, op, pathItem: item, where, id: '', title: `${method.toUpperCase()} ${path}${summary ? ` – ${summary}` : ''}` });
        const tags = own(op, 'tags');
        const names = Array.isArray(tags) ? [...new Set(tags.map(str).filter(Boolean))] : [];
        if (webhooks || !names.length) {
          untagged.push(make());
          continue;
        }
        // An operation with several tags is listed under each.
        for (const name of names) {
          let group = groups.get(name);
          if (!group) {
            group = { name, description: '', ops: [] };
            groups.set(name, group);
          }
          group.ops.push(make());
        }
      }
    }
    const list = [...groups.values()].filter((g) => g.ops.length);
    if (untagged.length) list.push({ name: webhooks ? 'Webhooks' : list.length ? 'Other operations' : 'Operations', description: '', ops: untagged });
    return list;
  }

  private infoHtml(doc: Obj, info: Obj): string {
    const parts = [`<div class="ak-api-info">`];
    const version = this.versionText ?? str(own(info, 'version'));
    parts.push(`<p class="ak-api-title"><strong>${escapeHtml(str(own(info, 'title')))}</strong> <span class="ak-api-badge">${escapeHtml(version)}</span> <span class="ak-api-badge">OpenAPI ${escapeHtml(str(own(doc, 'openapi')))}</span></p>`);
    const summary = str(own(info, 'summary'));
    if (summary) parts.push(`<p>${escapeHtml(summary)}</p>`);
    const description = str(own(info, 'description'));
    if (description) parts.push(this.markdownHtml(description));
    const facts: string[] = [];
    const contact = own(info, 'contact');
    const contactText = [str(own(contact, 'name')), str(own(contact, 'email')), str(own(contact, 'url'))].filter(Boolean).join(', ');
    if (contactText) facts.push(`Contact: ${escapeHtml(contactText)}`);
    const licence = str(own(own(info, 'license'), 'name')) || str(own(own(info, 'license'), 'identifier'));
    if (licence) facts.push(`Licence: ${escapeHtml(licence)}`);
    if (str(own(info, 'termsOfService'))) facts.push(`Terms of service: <code>${escapeHtml(str(own(info, 'termsOfService')))}</code>`);
    const docs = this.externalDocs(own(doc, 'externalDocs'));
    if (docs) facts.push(docs);
    if (facts.length) parts.push(`<p class="ak-api-meta">${facts.join(' · ')}</p>`);
    parts.push(this.serversHtml(own(doc, 'servers'), 'Servers'));
    const schemes = own(own(doc, 'components'), 'securitySchemes');
    if (isObj(schemes) && Object.keys(schemes).length) {
      const items = Object.keys(schemes).map((name) => {
        const s = this.deref(schemes[name]);
        const type = str(own(s, 'type'));
        const detail = [type, str(own(s, 'scheme')), str(own(s, 'in')) && `in ${str(own(s, 'in'))}`, str(own(s, 'name'))].filter(Boolean).join(', ');
        const desc = str(own(s, 'description'));
        return `<li><code>${escapeHtml(name)}</code>${detail ? ` (${escapeHtml(detail)})` : ''}${desc ? ` ${escapeHtml(desc)}` : ''}</li>`;
      });
      parts.push(`<p class="ak-api-label">Authentication</p>\n<ul class="ak-api-security">${items.join('')}</ul>`);
    }
    parts.push('</div>');
    return parts.filter(Boolean).join('\n');
  }

  private serversHtml(servers: unknown, label: string): string {
    if (!Array.isArray(servers) || !servers.length) return '';
    const items = servers
      .filter(isObj)
      .map((s) => `<li><code>${escapeHtml(str(own(s, 'url')))}</code>${str(own(s, 'description')) ? ` ${escapeHtml(str(own(s, 'description')))}` : ''}</li>`);
    return `<p class="ak-api-label">${label}</p>\n<ul class="ak-api-servers">${items.join('')}</ul>`;
  }

  /** externalDocs: a link when it is http or https, else its URL as text. */
  private externalDocs(docs: unknown): string {
    const url = str(own(docs, 'url'));
    if (!url) return '';
    const label = escapeHtml(str(own(docs, 'description')) || 'More documentation');
    return /^https?:\/\//i.test(url) ? `<a href="${escapeHtml(url)}">${label}</a>` : `${label}: <code>${escapeHtml(url)}</code>`;
  }

  private operationHtml(o: Operation, callback = false): string {
    const { op, method } = o;
    const summary = str(own(op, 'summary')).trim();
    const title =
      `<span class="ak-api-method ak-api-method-${method}">${method.toUpperCase()}</span> ` +
      `<code class="ak-api-path">${escapeHtml(o.path)}</code>${summary ? ` <span class="ak-api-summary">${escapeHtml(summary)}</span>` : ''}`;
    const out = callback ? [`<div class="ak-api-callback-op">`, `<p class="ak-api-callback-title">${title}</p>`] : [`<section class="ak-api-op">`, heading(3, o.id, title)];
    const flags: string[] = [];
    if (own(op, 'deprecated') === true) flags.push('<span class="ak-api-flag ak-api-deprecated">Deprecated</span>');
    if (str(own(op, 'operationId'))) flags.push(`<span class="ak-api-opid">operationId <code>${escapeHtml(str(own(op, 'operationId')))}</code></span>`);
    const docs = this.externalDocs(own(op, 'externalDocs'));
    if (docs) flags.push(docs);
    if (flags.length) out.push(`<p class="ak-api-flags">${flags.join(' ')}</p>`);
    const description = str(own(op, 'description')) || str(own(o.pathItem, 'description'));
    if (description) out.push(this.markdownHtml(description));
    out.push(this.serversHtml(own(op, 'servers') ?? own(o.pathItem, 'servers'), 'Servers'));

    // Path-level parameters, overridden by operation parameters with the same name and location.
    const params = new Map<string, Obj>();
    for (const [source, at] of [[own(o.pathItem, 'parameters'), o.where.slice(0, -1)], [own(op, 'parameters'), o.where]] as const) {
      if (source === undefined) continue;
      if (!Array.isArray(source)) {
        this.problems.add('error', 'openapi.invalid', `parameters of ${method.toUpperCase()} ${o.path.slice(0, 80)} must be a list`, [...at, 'parameters']);
        continue;
      }
      source.forEach((raw, i) => {
        const p = this.deref(raw, [...at, 'parameters', i]);
        if (!p) return;
        this.unknownKeys(p, KNOWN.parameter, `a parameter of ${method.toUpperCase()} ${o.path.slice(0, 60)}`, [...at, 'parameters', i]);
        const name = str(own(p, 'name'));
        const where = str(own(p, 'in'));
        if (!name || !where) {
          this.problems.add('error', 'openapi.invalid', `a parameter of ${method.toUpperCase()} ${o.path.slice(0, 80)} has no "name" or "in"`, [...at, 'parameters', i]);
          return;
        }
        params.set(`${where}\0${name}`, p);
      });
    }
    if (params.size) out.push(this.parametersHtml([...params.values()], `${method.toUpperCase()} ${o.path}`));

    const body = own(op, 'requestBody');
    if (body !== undefined) {
      const b = this.deref(body, [...o.where, 'requestBody']);
      if (b) {
        this.unknownKeys(b, KNOWN.requestBody, `the request body of ${method.toUpperCase()} ${o.path.slice(0, 60)}`, [...o.where, 'requestBody']);
        out.push(`<h4 class="ak-api-section">Request body${own(b, 'required') === true ? ' <span class="ak-api-required">required</span>' : ''}</h4>`);
        const d = str(own(b, 'description'));
        if (d) out.push(this.markdownHtml(d));
        out.push(this.contentHtml(own(b, 'content'), [...o.where, 'requestBody', 'content']));
      }
    }

    const responses = own(op, 'responses');
    if (isObj(responses) && keys(responses).length) {
      out.push('<h4 class="ak-api-section">Responses</h4>');
      for (const status of keys(responses)) out.push(this.responseHtml(status, responses[status], [...o.where, 'responses', status]));
    } else if (responses !== undefined && !isObj(responses)) {
      this.problems.add('error', 'openapi.invalid', `responses of ${method.toUpperCase()} ${o.path.slice(0, 80)} must be a mapping`, [...o.where, 'responses']);
    }

    const callbacks = own(op, 'callbacks');
    if (!callback && isObj(callbacks) && keys(callbacks).length) {
      out.push('<h4 class="ak-api-section">Callbacks</h4>');
      for (const name of keys(callbacks)) {
        const cb = this.deref(callbacks[name], [...o.where, 'callbacks', name]);
        if (!cb) continue;
        out.push(`<div class="ak-api-callback"><p class="ak-api-label"><code>${escapeHtml(name)}</code></p>`);
        for (const expression of keys(cb)) {
          const item = this.deref(cb[expression], [...o.where, 'callbacks', name, expression]);
          if (!item) continue;
          for (const m of Object.keys(item)) {
            if (!METHODS.includes(m) || !isObj(item[m])) continue;
            out.push(this.operationHtml({ method: m, path: expression, op: item[m] as Obj, pathItem: item, where: [...o.where, 'callbacks', name, expression, m], id: '', title: '' }, true));
          }
        }
        out.push('</div>');
      }
    }

    const security = own(op, 'security') ?? own(this.doc, 'security');
    if (Array.isArray(security) && security.length) {
      const names = security.filter(isObj).map((req) => Object.keys(req).map((n) => `<code>${escapeHtml(n)}</code>`).join(' and ') || 'none');
      out.push(`<p class="ak-api-auth">Authentication: ${names.join(' or ')}</p>`);
    }
    out.push(callback ? '</div>' : '</section>');
    return out.filter(Boolean).join('\n');
  }

  private responseHtml(status: string, raw: Json | undefined, where: Path): string {
    const r = this.deref(raw, where);
    if (!r) return '';
    this.unknownKeys(r, KNOWN.response, `response ${status.slice(0, 20)}`, where);
    const cls = /^[1-5]/.test(status) ? ` ak-api-status-${status[0]}xx` : '';
    const out = [`<div class="ak-api-response"><p class="ak-api-response-head"><span class="ak-api-status${cls}">${escapeHtml(status)}</span> ${escapeHtml(firstLine(str(own(r, 'description'))))}</p>`];
    const rest = restLines(str(own(r, 'description')));
    if (rest) out.push(this.markdownHtml(rest));
    const headers = own(r, 'headers');
    if (isObj(headers) && keys(headers).length) {
      const rows = keys(headers).map((name) => {
        const h = this.deref(headers[name], [...where, 'headers', name]);
        const desc = [this.inlineDescription(str(own(h, 'description'))), this.constraintsHtml(this.derefSchema(own(h, 'schema')))].filter(Boolean).join(' ');
        return `<tr><td><code>${escapeHtml(name)}</code>${own(h, 'required') === true ? ' <span class="ak-api-required">required</span>' : ''}</td><td>${this.typeLabel(own(h, 'schema'))}</td><td>${desc}</td></tr>`;
      });
      out.push(`<div class="ak-table-wrap"><table class="ak-api-table"><caption>Response headers</caption><thead><tr><th scope="col">Header</th><th scope="col">Type</th><th scope="col">Description</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
    }
    out.push(this.contentHtml(own(r, 'content'), [...where, 'content']));
    const links = own(r, 'links');
    if (isObj(links) && keys(links).length) {
      const items = keys(links).map((name) => {
        const l = this.deref(links[name], [...where, 'links', name]);
        const target = str(own(l, 'operationId')) ? `operation <code>${escapeHtml(str(own(l, 'operationId')))}</code>` : str(own(l, 'operationRef')) ? `<code>${escapeHtml(str(own(l, 'operationRef')))}</code>` : '';
        const params = own(l, 'parameters');
        const p = isObj(params) ? ` with ${keys(params).map((k) => `<code>${escapeHtml(k)}</code> = <code>${escapeHtml(compact(params[k]!))}</code>`).join(', ')}` : '';
        const desc = str(own(l, 'description'));
        return `<li><code>${escapeHtml(name)}</code>: ${target}${p}${desc ? `. ${escapeHtml(desc)}` : ''}</li>`;
      });
      out.push(`<p class="ak-api-label">Links</p><ul class="ak-api-links">${items.join('')}</ul>`);
    }
    out.push('</div>');
    return out.join('\n');
  }

  private parametersHtml(params: Obj[], operation: string): string {
    const rows = params.map((p) => {
      const required = own(p, 'required') === true || own(p, 'in') === 'path';
      let schema = own(p, 'schema');
      const content = own(p, 'content');
      if (schema === undefined && isObj(content)) schema = own(content[Object.keys(content)[0] ?? ''], 'schema');
      const meta: string[] = [];
      if (str(own(p, 'style'))) meta.push(`style ${escapeHtml(str(own(p, 'style')))}`);
      if (typeof own(p, 'explode') === 'boolean') meta.push(own(p, 'explode') ? 'exploded' : 'not exploded');
      if (own(p, 'allowReserved') === true) meta.push('reserved characters allowed');
      if (own(p, 'allowEmptyValue') === true) meta.push('may be empty');
      const example = own(p, 'example');
      if (example !== undefined) meta.push(`Example: <code>${escapeHtml(compact(example))}</code>`);
      const examples = own(p, 'examples');
      if (isObj(examples)) {
        for (const name of keys(examples)) {
          const ex = this.deref(examples[name]);
          if (ex && own(ex, 'value') !== undefined) meta.push(`Example ${escapeHtml(str(own(ex, 'summary')) || name)}: <code>${escapeHtml(compact(own(ex, 'value')!))}</code>`);
        }
      }
      const desc = [this.inlineDescription(str(own(p, 'description'))), this.constraintsHtml(this.derefSchema(schema)), meta.length ? `<span class="ak-api-meta">${meta.join('; ')}</span>` : ''].filter(Boolean).join(' ');
      return (
        `<tr><td><code class="ak-api-name">${escapeHtml(str(own(p, 'name')))}</code>${required ? ' <span class="ak-api-required">required</span>' : ''}` +
        `${own(p, 'deprecated') === true ? ' <span class="ak-api-flag ak-api-deprecated">Deprecated</span>' : ''}</td>` +
        `<td>${escapeHtml(str(own(p, 'in')))}</td><td>${this.typeLabel(schema)}</td><td>${desc}</td></tr>`
      );
    });
    return (
      `<h4 class="ak-api-section">Parameters</h4>\n<div class="ak-table-wrap"><table class="ak-api-table"><caption class="ak-visually-hidden">Parameters of ${escapeHtml(operation)}</caption><thead><tr>` +
      `<th scope="col">Name</th><th scope="col">In</th><th scope="col">Type</th><th scope="col">Description</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`
    );
  }

  /** A content map: each media type with its schema and examples. */
  private contentHtml(content: unknown, where: Path): string {
    if (!isObj(content)) return '';
    const out: string[] = [];
    for (const type of keys(content)) {
      const media = content[type];
      if (isObj(media)) {
        for (const k of keys(media)) {
          if (!KNOWN.mediaType.includes(k)) this.problems.add('warning', 'openapi.unsupported', `"${k.slice(0, 60)}" of ${type.slice(0, 60)} content is not shown in the reference`, [...where, type, k]);
        }
      }
      out.push(`<div class="ak-api-media"><p class="ak-api-media-type"><code>${escapeHtml(type)}</code></p>`);
      const schema = own(media, 'schema');
      if (schema !== undefined) out.push(this.schemaBlock(schema, true));
      out.push(this.examplesHtml(media, type));
      out.push('</div>');
    }
    return out.join('\n');
  }

  private examplesHtml(holder: unknown, mediaType: string): string {
    const out: string[] = [];
    const example = own(holder, 'example');
    if (example !== undefined) out.push(this.exampleBlock('Example', example, mediaType));
    const examples = own(holder, 'examples');
    if (isObj(examples)) {
      for (const name of keys(examples)) {
        const ex = this.deref(examples[name]);
        if (!ex) continue;
        const label = str(own(ex, 'summary')) || name;
        if (own(ex, 'value') !== undefined) out.push(this.exampleBlock(`Example: ${label}`, own(ex, 'value')!, mediaType));
        else if (str(own(ex, 'externalValue'))) out.push(`<p class="ak-api-meta">Example ${escapeHtml(label)}: <code>${escapeHtml(str(own(ex, 'externalValue')))}</code></p>`);
      }
    }
    return out.join('\n');
  }

  private exampleBlock(label: string, value: Json, mediaType: string): string {
    let text: string;
    let lang: string;
    if (typeof value === 'string' && !/json/i.test(mediaType)) {
      text = value;
      lang = /xml/i.test(mediaType) ? 'xml' : /yaml/i.test(mediaType) ? 'yaml' : 'plaintext';
    } else {
      text = boundedJson(value, MAX_EXAMPLE_CHARS);
      lang = 'json';
    }
    if (text.length > MAX_EXAMPLE_CHARS) text = `${text.slice(0, MAX_EXAMPLE_CHARS)}\n…`;
    const highlighted = highlightCode(text, lang) || escapeHtml(text);
    // Focusable, so a keyboard can scroll a long example.
    return `<p class="ak-api-label">${escapeHtml(label)}</p>\n<pre class="ak-api-example" tabindex="0"><code class="ak-lang-${lang}">${highlighted}</code></pre>`;
  }

  // ------------------------------------------------------------ schemas

  private schemaRefName(schema: unknown): string | null {
    const ref = own(schema, '$ref');
    if (typeof ref !== 'string') return null;
    const segments = pointerSegments(ref);
    if (segments?.length === 3 && segments[0] === 'components' && segments[1] === 'schemas' && this.schemaIds.has(segments[2]!)) return segments[2]!;
    return null;
  }

  private schemaLink(name: string): string {
    return `<a class="ak-api-ref" href="#${escapeHtml(this.schemaIds.get(name)!)}">${escapeHtml(name)}</a>`;
  }

  /** Resolve references that are not to a named component schema (which are linked instead). */
  private derefSchema(schema: unknown): unknown {
    let current = schema;
    for (let hops = 0; hops < MAX_REF_HOPS; hops++) {
      const ref = own(current, '$ref');
      if (typeof ref !== 'string') return current;
      const next = this.resolveRef(ref);
      if (next === undefined) return undefined;
      current = next;
    }
    this.problems.add('error', 'openapi.ref.unresolved', `schema references form a cycle or a chain longer than ${MAX_REF_HOPS}`);
    return undefined;
  }

  /** One unit of schema work; false once the reference has used its budget. */
  private budget(): boolean {
    if (++this.nodes > MAX_SCHEMA_NODES || this.chars > MAX_OPENAPI_HTML) {
      this.truncated = true;
      return false;
    }
    return true;
  }

  /** A short type: "string (date-time)", "array of Pet", "integer | null". */
  private typeLabel(schema: unknown, depth = 0): string {
    if (schema === undefined) return '';
    if (!this.budget() || depth > 4) return '<span class="ak-api-type">…</span>';
    if (schema === true) return '<span class="ak-api-type">any</span>';
    if (schema === false) return '<span class="ak-api-type">nothing</span>';
    const name = this.schemaRefName(schema);
    if (name) return this.schemaLink(name);
    const s = this.derefSchema(schema);
    if (!isObj(s)) return '<span class="ak-api-type">any</span>';
    const type = own(s, 'type');
    const types = Array.isArray(type) ? type.map(str).filter(Boolean) : str(type) ? [str(type)] : [];
    const nullable = own(s, 'nullable') === true && !types.includes('null');
    const format = str(own(s, 'format'));
    const parts = types.map((t) => {
      if (t === 'array') {
        const items = own(s, 'items');
        return items !== undefined && typeof items === 'object' ? `array of ${this.typeLabel(items, depth + 1)}` : 'array';
      }
      return escapeHtml(t) + (format && t !== 'null' ? ` (${escapeHtml(format)})` : '');
    });
    if (!parts.length) {
      for (const [key, word] of [['oneOf', 'one of'], ['anyOf', 'any of'], ['allOf', 'all of']] as const) {
        const list = own(s, key);
        if (Array.isArray(list)) {
          parts.push(`${word} ${list.slice(0, 20).map((x) => this.typeLabel(x, depth + 1)).join(', ')}${list.length > 20 ? ', …' : ''}`);
          break;
        }
      }
    }
    if (!parts.length) {
      if (own(s, 'properties') !== undefined) parts.push('object');
      else if (own(s, 'enum') !== undefined || own(s, 'const') !== undefined) parts.push('value');
      else parts.push('any');
    }
    if (nullable) parts.push('null');
    return `<span class="ak-api-type">${parts.join(' | ')}</span>`;
  }

  /** Enum values, default, limits and flags as a short line. */
  private constraintsHtml(s: unknown): string {
    if (!isObj(s)) return '';
    const bits: string[] = [];
    const values = own(s, 'enum');
    if (Array.isArray(values)) bits.push(`One of: ${values.slice(0, 50).map((v) => `<code>${escapeHtml(compact(v))}</code>`).join(', ')}${values.length > 50 ? ', …' : ''}`);
    if (own(s, 'const') !== undefined) bits.push(`Always <code>${escapeHtml(compact(own(s, 'const')!))}</code>`);
    if (own(s, 'default') !== undefined) bits.push(`Default: <code>${escapeHtml(compact(own(s, 'default')!))}</code>`);
    // 3.0: exclusiveMinimum and exclusiveMaximum are flags on minimum and maximum; 3.1: numbers.
    const min = own(s, 'minimum');
    const max = own(s, 'maximum');
    if (typeof min === 'number') bits.push(own(s, 'exclusiveMinimum') === true ? `greater than ${min}` : `minimum ${min}`);
    if (typeof max === 'number') bits.push(own(s, 'exclusiveMaximum') === true ? `less than ${max}` : `maximum ${max}`);
    const limits: [string, string][] = [
      ['exclusiveMinimum', 'greater than'], ['exclusiveMaximum', 'less than'], ['minLength', 'min length'], ['maxLength', 'max length'],
      ['minItems', 'min items'], ['maxItems', 'max items'], ['minProperties', 'min properties'], ['maxProperties', 'max properties'], ['multipleOf', 'multiple of'],
    ];
    for (const [key, label] of limits) {
      const v = own(s, key);
      if (typeof v === 'number') bits.push(`${label} ${v}`);
    }
    if (typeof own(s, 'pattern') === 'string') bits.push(`pattern <code>${escapeHtml(str(own(s, 'pattern')))}</code>`);
    if (own(s, 'uniqueItems') === true) bits.push('unique items');
    if (own(s, 'additionalProperties') === false) bits.push('no other properties');
    if (own(s, 'readOnly') === true) bits.push('read-only');
    if (own(s, 'writeOnly') === true) bits.push('write-only');
    if (str(own(s, 'contentMediaType'))) bits.push(`content <code>${escapeHtml(str(own(s, 'contentMediaType')))}</code>`);
    if (str(own(s, 'contentEncoding'))) bits.push(`encoded ${escapeHtml(str(own(s, 'contentEncoding')))}`);
    if (own(s, 'deprecated') === true) bits.push('<span class="ak-api-flag ak-api-deprecated">Deprecated</span>');
    const docs = this.externalDocs(own(s, 'externalDocs'));
    if (docs) bits.push(docs);
    return bits.length ? `<span class="ak-api-meta">${bits.join('; ')}</span>` : '';
  }

  /**
   * A schema in full: its type, description, constraints, properties (nested), items and
   * combinations. `expandRef`: a reference to a component schema at the top is drawn out, with a
   * link to it; deeper ones are only linked, which also keeps cycles finite.
   */
  private schemaBlock(schema: unknown, expandRef: boolean, where?: Path): string {
    return `<div class="ak-api-schema-body">${this.schemaInner(schema, 0, expandRef, where)}</div>`;
  }

  private schemaInner(schema: unknown, depth: number, expandRef: boolean, where?: Path): string {
    if (!this.budget() || depth > MAX_SCHEMA_DEPTH) {
      this.truncated = true;
      return '<p class="ak-api-meta">…</p>';
    }
    const name = this.schemaRefName(schema);
    const out: string[] = [];
    const s = this.derefSchema(schema);
    const title = isObj(s) && str(own(s, 'title')) ? ` <span class="ak-api-schema-title">${escapeHtml(str(own(s, 'title')))}</span>` : '';
    if (name) {
      out.push(`<p class="ak-api-schema-type">${this.schemaLink(name)}</p>`);
      // A description beside the reference (3.1) belongs to this use of it.
      const sibling = str(own(schema, 'description'));
      if (sibling) out.push(this.markdownHtml(sibling));
      if (!expandRef) return out.join('');
    } else {
      out.push(`<p class="ak-api-schema-type">${this.typeLabel(schema)}${title}</p>`);
    }
    if (!isObj(s)) return out.join('');
    this.unknownSchemaKeys(s, where);
    const description = str(own(s, 'description'));
    if (description) out.push(this.markdownHtml(description));
    const constraints = this.constraintsHtml(s);
    if (constraints) out.push(`<p>${constraints}</p>`);
    out.push(this.schemaChildren(s, depth));
    const ex = own(s, 'example') ?? (Array.isArray(own(s, 'examples')) ? (own(s, 'examples') as Json[])[0] : undefined);
    if (ex !== undefined && depth === 0) out.push(this.exampleBlock('Example', ex, 'application/json'));
    return out.join('\n');
  }

  private unknownSchemaKeys(s: Obj, where?: Path): void {
    for (const k of keys(s)) {
      if (!KNOWN.schema.includes(k)) this.problems.add('warning', 'openapi.unsupported', `schema keyword "${k.slice(0, 60)}" is not shown in the reference`, where ? [...where, k] : undefined);
    }
  }

  /** Properties, additional properties, array items and combinations of a schema. */
  private schemaChildren(s: Obj, depth: number): string {
    const out: string[] = [];
    const props = own(s, 'properties');
    const required = new Set((Array.isArray(own(s, 'required')) ? (own(s, 'required') as Json[]) : []).map(str));
    if (isObj(props) && Object.keys(props).length) {
      const items = Object.keys(props).map((key) => this.propertyHtml(`<code class="ak-api-name">${escapeHtml(key)}</code>`, props[key], required.has(key), depth + 1));
      out.push(`<ul class="ak-api-props">${items.join('')}</ul>`);
    }
    const patterns = own(s, 'patternProperties');
    if (isObj(patterns) && Object.keys(patterns).length) {
      const items = Object.keys(patterns).map((re) => this.propertyHtml(`<em>names matching</em> <code>${escapeHtml(re)}</code>`, patterns[re], false, depth + 1));
      out.push(`<ul class="ak-api-props">${items.join('')}</ul>`);
    }
    const additional = own(s, 'additionalProperties');
    if (additional !== undefined && additional !== false && additional !== true) {
      out.push(`<ul class="ak-api-props">${this.propertyHtml('<em>other properties</em>', additional, false, depth + 1)}</ul>`);
    }
    const prefix = own(s, 'prefixItems');
    if (Array.isArray(prefix) && prefix.length) {
      out.push(`<div class="ak-api-items"><p class="ak-api-label">Items, in order</p><ol>${prefix.map((x) => `<li>${this.schemaInner(x, depth + 1, false)}</li>`).join('')}</ol></div>`);
    }
    const items = own(s, 'items');
    const itemTarget = this.derefSchema(items);
    if (items !== undefined && !this.schemaRefName(items) && isObj(itemTarget) && hasStructure(itemTarget)) {
      out.push(`<div class="ak-api-items"><p class="ak-api-label">${Array.isArray(prefix) ? 'Further items' : 'Items'}</p>${this.schemaInner(items, depth + 1, false)}</div>`);
    }
    for (const [key, label] of [['allOf', 'All of'], ['oneOf', 'One of'], ['anyOf', 'Any of']] as const) {
      const list = own(s, key);
      if (!Array.isArray(list) || !list.length) continue;
      const entries = list.map((x) => `<li>${this.schemaInner(x, depth + 1, false)}</li>`).join('');
      out.push(`<div class="ak-api-combo"><p class="ak-api-label">${label}</p><ol>${entries}</ol></div>`);
    }
    for (const [key, label] of [['not', 'Not'], ['if', 'If'], ['then', 'Then'], ['else', 'Else']] as const) {
      const sub = own(s, key);
      if (sub !== undefined) out.push(`<div class="ak-api-combo"><p class="ak-api-label">${label}</p>${this.schemaInner(sub, depth + 1, false)}</div>`);
    }
    const discriminator = own(s, 'discriminator');
    if (isObj(discriminator) && str(own(discriminator, 'propertyName'))) {
      out.push(`<p class="ak-api-meta">Discriminator: <code>${escapeHtml(str(own(discriminator, 'propertyName')))}</code></p>`);
    }
    return out.join('\n');
  }

  private propertyHtml(label: string, schema: unknown, required: boolean, depth: number): string {
    if (!this.budget() || depth > MAX_SCHEMA_DEPTH) {
      this.truncated = true;
      return '<li class="ak-api-meta">…</li>';
    }
    const s = this.derefSchema(schema);
    const title = !this.schemaRefName(schema) && isObj(s) && str(own(s, 'title')) ? ` <span class="ak-api-schema-title">${escapeHtml(str(own(s, 'title')))}</span>` : '';
    const head = `<div class="ak-api-prop">${label} ${this.typeLabel(schema)}${title}${required ? ' <span class="ak-api-required">required</span>' : ''}</div>`;
    const out = [`<li>${head}`];
    if (!this.schemaRefName(schema)) {
      if (isObj(s)) {
        this.unknownSchemaKeys(s);
        const description = str(own(s, 'description'));
        if (description) out.push(this.markdownHtml(description));
        const constraints = this.constraintsHtml(s);
        if (constraints) out.push(`<p>${constraints}</p>`);
        out.push(this.schemaChildren(s, depth));
      }
    } else {
      const description = str(own(schema, 'description'));
      if (description) out.push(this.markdownHtml(description));
    }
    out.push('</li>');
    return out.join('');
  }

  // ------------------------------------------------------------ text

  /** CommonMark from the document, rendered safely, as block HTML. Rendered once per text. */
  private markdownHtml(text: string): string {
    let html = this.markdownCache.get(text);
    if (html === undefined) {
      html = `<div class="ak-api-desc">${renderDescription(text)}</div>`;
      this.markdownCache.set(text, html);
    }
    this.chars += html.length;
    return html;
  }

  /** A description inside a table cell. */
  private inlineDescription(text: string): string {
    return text ? this.markdownHtml(text) : '';
  }
}

function hasStructure(s: Obj): boolean {
  return ['properties', 'patternProperties', 'items', 'prefixItems', 'allOf', 'oneOf', 'anyOf', 'not', 'if', 'additionalProperties'].some(
    (k) => own(s, k) !== undefined && own(s, k) !== true && own(s, k) !== false,
  );
}

function heading(level: 2 | 3, id: string, inner: string): string {
  return `<h${level} id="${escapeHtml(id)}">${inner}<a class="ak-anchor" href="#${escapeHtml(id)}" aria-label="Link to this section">#</a></h${level}>`;
}

/**
 * JSON text of a value from the document, stopped at `limit` characters. A YAML alias can make the
 * value contain itself, so repeats along a branch are written as "[cycle]".
 */
function boundedJson(value: Json, limit: number, indent = 2): string {
  let out = '';
  const ancestors = new Set<unknown>();
  const write = (v: unknown, level: number): void => {
    if (out.length > limit) return;
    const pad = indent ? `\n${' '.repeat(indent * (level + 1))}` : '';
    const end = indent ? `\n${' '.repeat(indent * level)}` : '';
    if (v === null || typeof v !== 'object') {
      out += JSON.stringify(v) ?? 'null';
      return;
    }
    if (ancestors.has(v)) {
      out += '"[cycle]"';
      return;
    }
    ancestors.add(v);
    if (Array.isArray(v)) {
      if (!v.length) out += '[]';
      else {
        out += '[';
        v.forEach((item, i) => {
          if (out.length > limit) return;
          out += (i ? ',' : '') + pad;
          write(item, level + 1);
        });
        out += `${end}]`;
      }
    } else {
      const entries = Object.keys(v);
      if (!entries.length) out += '{}';
      else {
        out += '{';
        entries.forEach((k, i) => {
          if (out.length > limit) return;
          out += `${i ? ',' : ''}${pad}${JSON.stringify(k)}:${indent ? ' ' : ''}`;
          write((v as Obj)[k], level + 1);
        });
        out += `${end}}`;
      }
    }
    ancestors.delete(v);
  };
  write(value, 0);
  return out;
}

function compact(value: Json): string {
  const text = boundedJson(value, 200, 0);
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}

function firstLine(text: string): string {
  const i = text.indexOf('\n');
  return (i < 0 ? text : text.slice(0, i)).trim();
}

function restLines(text: string): string {
  const i = text.indexOf('\n');
  return i < 0 ? '' : text.slice(i + 1).trim();
}

const SAFE_LINK = /^(https?:|mailto:)/i;

/**
 * Markdown from the document: raw HTML stays text (the parser has it off), links other than
 * http, https and mailto lose their target, images and directives render nothing, and headings
 * become paragraphs so they cannot disturb the page outline.
 */
export function renderDescription(text: string): string {
  const tokens = markdown.parse(text, {});
  const visit = (list: Token[]): void => {
    for (const tok of list) {
      if (tok.type === 'heading_open' || tok.type === 'heading_close') {
        tok.tag = 'p';
        if (tok.type === 'heading_open') tok.attrSet('class', 'ak-api-md-heading');
      } else if (tok.type === 'link_open' || tok.type === 'link_close') {
        if (tok.type === 'link_open' && !SAFE_LINK.test((tok.attrGet('href') ?? '').trim())) tok.meta = { drop: true };
      } else if (tok.type === 'image' || tok.type === 'ak_directive' || tok.type === 'ak_container_open' || tok.type === 'ak_container_close') {
        tok.meta = { html: '' };
      }
      if (tok.children) visit(tok.children);
    }
    // A dropped link's closing token is dropped too.
    let depth = 0;
    const open: boolean[] = [];
    for (const tok of list) {
      if (tok.type === 'link_open') {
        open.push(Boolean((tok.meta as { drop?: boolean } | null)?.drop));
        depth++;
      } else if (tok.type === 'link_close' && depth > 0) {
        depth--;
        if (open.pop()) tok.meta = { drop: true };
      }
    }
  };
  visit(tokens);
  return markdown.renderer.render(tokens, markdown.options, {});
}
