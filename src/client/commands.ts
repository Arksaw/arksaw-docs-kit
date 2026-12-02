// The read commands (CONTRACT.md section 9): one implementation shared by the `arksaw-docs`
// binary and the site's browser terminal. Output is plain text for people and language models:
// compact, stable, every listing ending in the command that goes one level deeper.

import { commandHelp, parseArgs, UsageError, type CommandSpec, type OptionSpec, type Parsed } from './args';
import { ApiError, createClient, normaliseSite, type Client } from './client';
import type { MediaItemDetail, MediaItemSummary, MediaKind, MediaUsage, NavSection, ProjectSummary } from './types';

export type { ArgumentSpec, CommandSpec, OptionSpec } from './args';

export interface CommandIo {
  client: Client;
  stdout(text: string): void;
  stderr(text: string): void;
  /** For wrapping summaries and snippets; no wrapping when absent. */
  columns?: number;
  /** Bold and dim ANSI styling; only when the terminal supports it. Default false. */
  color?: boolean;
  /** How suggested commands start. Default "arksaw-docs"; "" for bare commands. */
  program?: string;
  /** The client for `--site <url>`. Default: a client for that site with no token and the global fetch. */
  connect?(site: string): Client | Promise<Client>;
  /** Extra lines to print after a failed request's message, e.g. how to fix a bad token. */
  explain?(error: ApiError, client: Client): string | undefined;
}

const MEDIA_KINDS: MediaKind[] = ['image', 'video', 'diagram', 'mermaid', 'openapi'];

const COMMON: OptionSpec[] = [
  { name: 'json', description: 'print the API response as JSON instead of text' },
  { name: 'site', value: 'url', description: 'read from this site instead of the default' },
];

/** Commands of the arksaw-docs binary that are not read commands (they need the installed CLI). */
const CLI_ONLY = ['check', 'serve', 'build', 'new', 'migrate', 'login', 'logout', 'publish', 'init', 'skills', 'media push'];

interface Runner {
  (p: Parsed, x: Run): Promise<void>;
}

interface Run {
  io: CommandIo;
  client: Client;
  /** A suggested command (its name, then arguments), with --site when the user gave one. */
  cmd(name: string, ...args: (string | undefined)[]): string;
  out(text: string): void;
  /** --json: print the API response instead of text. */
  json: boolean;
  style: Style;
}

interface Style {
  bold(s: string): string;
  dim(s: string): string;
}

const specs: (CommandSpec & { run: Runner; notFound?: (p: Parsed, x: Run) => string })[] = [
  {
    name: 'projects',
    summary: 'List every project you can read, newest activity first.',
    usage: 'projects [--tag <tag>] [--json]',
    arguments: [],
    options: [{ name: 'tag', value: 'tag', description: 'only projects with this tag' }, ...COMMON],
    run: async (p, x) => {
      const tag = p.options.tag as string | undefined;
      const res = await x.client.projects({ tag });
      if (x.json) return x.out(json(res));
      const { projects } = res;
      if (!projects.length) return x.out(tag ? `no projects tagged ${tag}\n` : 'no projects\n');
      x.out(`${projects.length} project${projects.length === 1 ? '' : 's'}${tag ? ` tagged ${tag}` : ''}\n\n`);
      x.out(projects.map((pr) => projectBlock(pr, x)).join('\n'));
    },
  },
  {
    name: 'project',
    summary: 'Show one project: description, docs, recent updates, related projects.',
    usage: 'project <slug> [--json]',
    arguments: [{ name: 'slug', required: true, description: 'project slug, from "projects"' }],
    options: [...COMMON],
    notFound: (_p, x) => `list projects: ${x.cmd('projects')}`,
    run: async (p, x) => {
      const slug = p.args.slug!;
      const pr = await x.client.project(slug);
      if (x.json) return x.out(json(pr));
      const lines = [x.style.bold(`${pr.slug}  ${pr.name}`)];
      if (pr.description) lines.push(...wrap(pr.description, x.io.columns, ''));
      const m = meta([pr.started && `started ${day(pr.started)}`, pr.tags.length && `tags: ${pr.tags.join(', ')}`, pr.visibility === 'private' && 'private']);
      if (m) lines.push(m);
      lines.push(pr.url, '');
      if (pr.docs) {
        lines.push(`Docs: ${pr.docs.pageCount} page${pr.docs.pageCount === 1 ? '' : 's'}, commit ${short(pr.docs.commit)}, published ${day(pr.docs.publishedAt)}`);
        lines.push(`  list pages: ${x.cmd('docs ls', slug)}`, `  read home:  ${x.cmd('docs read', slug)}`);
      } else {
        lines.push('Docs: none published');
      }
      lines.push('');
      if (pr.updates.length) {
        lines.push('Recent updates:');
        for (const u of pr.updates) lines.push(`  ${day(u.date)}  ${u.slug}  ${u.title}`);
        lines.push(`  read one: ${x.cmd('updates read', slug, '<update>')}`, `  all:      ${x.cmd('updates', slug)}`);
      } else {
        lines.push('Updates: none');
      }
      if (pr.related.length) {
        lines.push('', 'Related projects:');
        for (const r of pr.related) lines.push(`  ${r.slug}  ${r.name}`);
        lines.push(`  show one: ${x.cmd('project', '<slug>')}`);
      }
      if (pr.orphanedMedia.length) {
        lines.push('', `Orphaned media no page shows any more: ${pr.orphanedMedia.length}`, `  ${x.cmd('media ls', slug, '--orphaned')}`);
      }
      x.out(`${lines.join('\n')}\n`);
    },
  },
  {
    name: 'docs ls',
    summary: "List a project's docs pages as a tree, each with the path to give \"docs read\".",
    usage: 'docs ls <slug> [--long] [--json]',
    arguments: [{ name: 'slug', required: true, description: 'project slug' }],
    options: [{ name: 'long', short: 'l', description: "add each page's summary" }, ...COMMON],
    details: 'A line is "<path>  <title>". "/" is the docs home; a path ending in "/" is a section with its own page.',
    notFound: (_p, x) => `list projects: ${x.cmd('projects')}`,
    run: async (p, x) => {
      const slug = p.args.slug!;
      const docs = await x.client.docs(slug);
      if (x.json) return x.out(json(docs));
      const summaries = new Map(docs.pages.map((pg) => [pg.path, pg.summary]));
      const long = Boolean(p.options.long);
      const lines = [
        `${docs.pages.length} page${docs.pages.length === 1 ? '' : 's'}, commit ${short(docs.commit)}, published ${day(docs.publishedAt)}`,
        `read a page: ${x.cmd('docs read', slug, '<path>')}`,
        '',
      ];
      const shown = new Set<string>();
      const add = (indent: string, label: string, title: string, path: string | null) => {
        lines.push(`${indent}${label}  ${title}`);
        if (path !== null) shown.add(path);
        const summary = path !== null ? summaries.get(path) : undefined;
        if (long && summary) lines.push(...wrap(summary, x.io.columns, `${indent}    `).map((l) => x.style.dim(l)));
      };
      const walk = (section: NavSection, indent: string) => {
        for (const node of section.children) {
          if (node.type === 'page') add(indent, node.path || '/', node.title, node.path);
          else {
            if (node.path !== null) add(indent, node.path ? `${node.path}/` : '/', node.title, node.path);
            else lines.push(`${indent}${node.title}:`);
            walk(node, `${indent}  `);
          }
        }
      };
      if (docs.nav.path !== null) add('', '/', docs.nav.title, docs.nav.path);
      walk(docs.nav, docs.nav.path !== null ? '  ' : '');
      const rest = docs.pages.filter((pg) => !shown.has(pg.path));
      if (rest.length) {
        lines.push('', 'Not in the navigation:');
        for (const pg of rest) add('  ', pg.path || '/', pg.title, pg.path);
      }
      x.out(`${lines.join('\n')}\n`);
    },
  },
  {
    name: 'docs read',
    summary: "Print a page's Markdown source as written, front matter included.",
    usage: 'docs read <slug> [<path>] [--json]',
    arguments: [
      { name: 'slug', required: true, description: 'project slug (or a page URL on the site)' },
      { name: 'path', required: false, description: 'page path from "docs ls"; the docs home when absent or "/"' },
    ],
    options: [...COMMON],
    details: 'Paths are forgiving: "format/media", "/format/media/", "format/media.md", "format/media#alt-text" and "format/index.md" all work.',
    notFound: (p, x) => `list pages: ${x.cmd('docs ls', pageTarget(p).slug)}`,
    run: async (p, x) => {
      const { slug, path } = pageTarget(p);
      const page = await x.client.page(slug, path, { format: 'markdown' });
      if (x.json) return x.out(json(page));
      if (typeof page.markdown !== 'string') throw new ApiError(200, 'invalid_response', 'the page response has no markdown', page.url);
      x.out(page.markdown.endsWith('\n') ? page.markdown : `${page.markdown}\n`);
    },
  },
  {
    name: 'updates',
    summary: "List a project's updates, newest first.",
    usage: 'updates <slug> [--limit <n>] [--cursor <cursor>] [--json]',
    arguments: [{ name: 'slug', required: true, description: 'project slug' }],
    options: [
      { name: 'limit', value: 'n', int: { min: 1, max: 100 }, description: 'how many (default 20, at most 100)' },
      { name: 'cursor', value: 'cursor', description: 'continue a previous listing' },
      ...COMMON,
    ],
    notFound: (_p, x) => `list projects: ${x.cmd('projects')}`,
    run: async (p, x) => {
      const slug = p.args.slug!;
      const limit = p.options.limit as number | undefined;
      const list = await x.client.updates(slug, { limit, cursor: p.options.cursor as string | undefined });
      if (x.json) return x.out(json(list));
      if (!list.updates.length) return x.out('no updates\n');
      const lines = [`read one: ${x.cmd('updates read', slug, '<update>')}`, ''];
      for (const u of list.updates) {
        lines.push(`${day(u.date)}  ${u.slug}  ${u.title}`);
        if (u.summary) lines.push(...wrap(u.summary, x.io.columns, '  ').map((l) => x.style.dim(l)));
      }
      if (list.nextCursor) lines.push('', `more: ${x.cmd('updates', slug, limit ? `--limit ${limit}` : undefined, '--cursor', list.nextCursor)}`);
      x.out(`${lines.join('\n')}\n`);
    },
  },
  {
    name: 'updates read',
    summary: "Print an update's Markdown source as written.",
    usage: 'updates read <slug> <update> [--json]',
    arguments: [
      { name: 'slug', required: true, description: 'project slug' },
      { name: 'update', required: true, description: 'update slug, from "updates <slug>"' },
    ],
    options: [...COMMON],
    notFound: (p, x) => `list updates: ${x.cmd('updates', p.args.slug)}`,
    run: async (p, x) => {
      const u = await x.client.update(p.args.slug!, p.args.update!);
      if (x.json) return x.out(json(u));
      x.out(u.markdown.endsWith('\n') ? u.markdown : `${u.markdown}\n`);
    },
  },
  {
    name: 'search',
    summary: 'Search page and update titles, headings and text across every project you can read.',
    usage: 'search <query> [--project <slug>] [--limit <n>] [--json]',
    arguments: [{ name: 'query', required: true, variadic: true, description: 'words to find (several words need no quotes)' }],
    options: [
      { name: 'project', value: 'slug', description: 'only this project' },
      { name: 'limit', value: 'n', int: { min: 1, max: 50 }, description: 'how many results (default 20, at most 50)' },
      ...COMMON,
    ],
    run: async (p, x) => {
      const q = p.args.query!;
      const res = await x.client.search(q, { project: p.options.project as string | undefined, limit: p.options.limit as number | undefined });
      if (x.json) return x.out(json(res));
      if (!res.results.length) return x.out(`no results for ${JSON.stringify(res.query ?? q)}\n`);
      const blocks = res.results.map((r, i) => {
        const where = r.type === 'page' ? `page ${r.path || '/'}` : `update ${r.path}`;
        const read = r.type === 'page' ? x.cmd('docs read', r.project, r.path || undefined) : x.cmd('updates read', r.project, r.path);
        const n = `${i + 1}. `;
        const pad = ' '.repeat(n.length);
        return [x.style.bold(`${n}${r.title}`) + ` (${r.project}, ${where})`, ...wrap(oneLine(r.snippet), x.io.columns, pad), `${pad}${read}`].join('\n');
      });
      x.out(`${res.results.length} result${res.results.length === 1 ? '' : 's'} for ${JSON.stringify(res.query ?? q)}\n\n${blocks.join('\n\n')}\n`);
    },
  },
  {
    name: 'media ls',
    summary: "List a project's media items (images, videos, diagrams, Mermaid, OpenAPI) and where each is shown.",
    usage: 'media ls <slug> [--orphaned] [--json]',
    arguments: [{ name: 'slug', required: true, description: 'project slug' }],
    options: [{ name: 'orphaned', description: 'only items no page or update shows any more' }, ...COMMON],
    notFound: (_p, x) => `list projects: ${x.cmd('projects')}`,
    run: async (p, x) => {
      const slug = p.args.slug!;
      const orphanedOnly = Boolean(p.options.orphaned);
      const list = await x.client.media(slug, orphanedOnly ? { orphaned: 'only' } : {});
      if (x.json) return x.out(json(list));
      if (!list.items.length) return x.out(orphanedOnly ? 'no orphaned media\n' : 'no media\n');
      const lines = [`history of one: ${x.cmd('media history', slug, '<kind>/<asset-slug>')}`, ''];
      for (const it of list.items) lines.push(...mediaLines(it));
      x.out(`${lines.join('\n')}\n`);
    },
  },
  {
    name: 'media history',
    summary: "Show one media item's versions, newest first, with where each was used.",
    usage: 'media history <slug> <kind>/<asset-slug> [--json]',
    arguments: [
      { name: 'slug', required: true, description: 'project slug' },
      { name: 'item', required: true, description: `kind and asset slug from "media ls", e.g. image/wiring; kinds: ${MEDIA_KINDS.join(', ')}` },
    ],
    options: [...COMMON],
    notFound: (p, x) => `list media: ${x.cmd('media ls', p.args.slug)}`,
    run: async (p, x) => {
      const { kind, assetSlug } = mediaTarget(p.args.item!);
      const item = await x.client.mediaItem(p.args.slug!, kind, assetSlug);
      if (x.json) return x.out(json(item));
      x.out(historyText(item));
    },
  },
  {
    name: 'api',
    summary: 'GET any read endpoint and print its JSON, e.g. "api /tags" or "api /notes?limit=5".',
    usage: 'api <path> [--json]',
    arguments: [{ name: 'path', required: true, description: 'path below /api/v1, with its query string' }],
    options: [...COMMON],
    details: 'The endpoints are listed by "api /openapi.json".',
    run: async (p, x) => {
      let body: unknown;
      try {
        body = await x.client.get(p.args.path!);
      } catch (err) {
        if (err instanceof TypeError) throw new UsageError(err.message);
        throw err;
      }
      x.out(json(body));
    },
  },
];

/** Every read command: name, summary, usage, arguments and options. */
export const readCommands: CommandSpec[] = specs.map(({ name, summary, usage, arguments: a, options, details }) => ({
  name,
  summary,
  usage,
  arguments: a,
  options,
  ...(details ? { details } : {}),
}));

const GROUPS = ['docs', 'updates', 'media'];

/** Drop leading --json / --site <url> so the command words can be found. */
function splitLeading(argv: string[]): { leading: string[]; rest: string[] } {
  let i = 0;
  while (i < argv.length) {
    const a = argv[i]!;
    if (a === '--site') i += 2;
    else if (a.startsWith('--site=') || a === '--json') i += 1;
    else break;
  }
  return { leading: argv.slice(0, i), rest: argv.slice(i) };
}

function findSpec(words: string[]) {
  const [a, b] = words;
  const two = specs.find((s) => s.name === `${a} ${b}`);
  if (two) return { spec: two, used: 2 };
  // "media" alone is not a command; "updates" and the others are.
  const one = specs.find((s) => s.name === a && !s.name.includes(' '));
  return one ? { spec: one, used: 1 } : null;
}

/** True when argv names a read command (or asks for its help). */
export function isReadCommand(argv: string[]): boolean {
  const { rest } = splitLeading(argv);
  if (rest[0] === 'media') return rest[1] === 'ls' || rest[1] === 'history';
  if (rest[0] === 'docs') return true;
  return Boolean(rest[0] && findSpec(rest));
}

function groupHelp(program: string, group?: string): string {
  const pre = program ? `${program} ` : '';
  const list = specs.filter((s) => !group || s.name === group || s.name.startsWith(`${group} `));
  const w = Math.max(...list.map((s) => s.usage.replace(/ \[--json\]$/, '').length));
  const lines = [
    group ? `usage: ${pre}${group} <command>` : `Read published docs across projects. Public projects need no login.`,
    '',
    ...list.map((s) => `  ${pre}${s.usage.replace(/ \[--json\]$/, '').padEnd(w)}  ${s.summary}`),
    '',
    'Every command takes --json (the API response) and --site <url>.',
    `Help on one: ${pre}<command> --help`,
  ];
  if (!group) {
    lines.push(
      '',
      'Start with:',
      `  ${pre}search "battery sag"          find pages across projects`,
      `  ${pre}projects                      then ${pre}docs ls <slug>, ${pre}docs read <slug> <path>`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** Run a read command. Returns the exit code: 0 success, 1 failed request, 2 bad usage. */
export async function runReadCommand(argv: string[], io: CommandIo): Promise<number> {
  const program = io.program ?? 'arksaw-docs';
  const pre = program ? `${program} ` : '';
  const { leading, rest } = splitLeading(argv);
  const [first, second] = rest;

  if (!first || first === 'help' || first === '--help' || first === '-h') {
    const topic = first === 'help' ? rest.slice(1) : [];
    if (topic.length) return runReadCommand([...topic, '--help'], io);
    io.stdout(groupHelp(program));
    return 0;
  }
  const found = findSpec(rest);
  if (!found) {
    if (GROUPS.includes(first) && (!second || second === '--help' || second === '-h')) {
      const help = groupHelp(program, first);
      if (second) io.stdout(help);
      else io.stderr(help);
      return second ? 0 : 2;
    }
    const cliOnly = CLI_ONLY.find((c) => c === first || c === `${first} ${second}`);
    if (cliOnly) {
      io.stderr(`"${cliOnly}" needs the installed CLI: npx arksaw-docs ${cliOnly}, in a project that has @arksaw/docs-kit\n`);
      return 1;
    }
    io.stderr(`error: unknown command ${JSON.stringify(first === 'media' && second ? `${first} ${second}` : first)}\n${groupHelp(program)}`);
    return 2;
  }

  const { spec, used } = found;
  const args = [...leading, ...rest.slice(used)];
  let parsed: Parsed;
  try {
    parsed = parseArgs(spec, args);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    io.stderr(`error: ${err.message}\nusage: ${pre}${spec.usage}\nhelp: ${pre}${spec.name} --help\n`);
    return 2;
  }
  if (parsed.help) {
    io.stdout(commandHelp(spec, program));
    return 0;
  }

  let client = io.client;
  const site = parsed.options.site as string | undefined;
  if (site !== undefined) {
    try {
      normaliseSite(site);
    } catch (err) {
      io.stderr(`error: ${(err as Error).message}\n`);
      return 2;
    }
    try {
      client = io.connect ? await io.connect(site) : createClient({ baseUrl: site });
    } catch (err) {
      io.stderr(`error: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }

  const color = Boolean(io.color);
  const style: Style = {
    bold: (s) => (color ? `\x1b[1m${s}\x1b[22m` : s),
    dim: (s) => (color ? `\x1b[2m${s}\x1b[22m` : s),
  };
  const siteSuffix = site !== undefined ? ['--site', site] : [];
  const x: Run = {
    io,
    client,
    style,
    out: (t) => io.stdout(t),
    json: Boolean(parsed.options.json),
    cmd: (name, ...args) => {
      // Placeholders (<path>) and options we built stay as they are; values are quoted for a shell.
      const words = [...args.filter((a): a is string => a !== undefined && a !== ''), ...siteSuffix];
      return `${pre}${[name, ...words.map((w) => (/^<.+>$/.test(w) || w.startsWith('--') ? w : quote(w)))].join(' ')}`;
    },
  };

  try {
    await spec.run(parsed, x);
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      io.stderr(`error: ${err.message}\nusage: ${pre}${spec.usage}\n`);
      return 2;
    }
    if (!(err instanceof ApiError)) {
      // A 2xx whose JSON is not the shape this version reads (an older or newer site).
      io.stderr(`error: ${client.baseUrl} answered in a shape this version does not read (${err instanceof Error ? err.message : String(err)}); --json shows the response\n`);
      return 1;
    }
    const lines = [`error: ${err.message}`];
    const extra = io.explain?.(err, client);
    if (extra) lines.push(extra);
    else if (err.status === 401) lines.push('the site refused the token sent with the request (invalid or expired)');
    if (err.status === 404 && spec.notFound) lines.push(spec.notFound(parsed, x));
    io.stderr(`${lines.join('\n')}\n`);
    return 1;
  }
}

// ---------------------------------------------------------------- formatting

function json(v: unknown): string {
  return `${JSON.stringify(v, null, 2)}\n`;
}

/** Quote a word for a POSIX shell when it needs it. */
function quote(w: string): string {
  return /^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`;
}

function day(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : iso;
}

function short(commit: string): string {
  return /^[0-9a-f]{40}$/i.test(commit) ? commit.slice(0, 7) : commit;
}

function meta(parts: (string | false | 0 | undefined | null)[]): string {
  return parts.filter(Boolean).join('; ');
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Wrap text to `columns` with `indent` on every line; one line per paragraph when columns is absent. */
export function wrap(text: string, columns: number | undefined, indent: string): string[] {
  const words = oneLine(text).split(' ').filter(Boolean);
  if (!words.length) return [];
  if (!columns) return [`${indent}${words.join(' ')}`];
  const width = Math.max(20, columns - indent.length);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    if (line && line.length + 1 + w.length > width) {
      lines.push(`${indent}${line}`);
      line = w;
    } else {
      line = line ? `${line} ${w}` : w;
    }
  }
  if (line) lines.push(`${indent}${line}`);
  return lines;
}

function projectBlock(pr: ProjectSummary, x: Run): string {
  const lines = [x.style.bold(`${pr.slug}  ${pr.name}`)];
  if (pr.description) lines.push(...wrap(pr.description, x.io.columns, '  '));
  const m = meta([pr.tags.length && `tags: ${pr.tags.join(', ')}`, pr.updatedAt && `updated ${day(pr.updatedAt)}`, pr.visibility === 'private' && 'private']);
  if (m) lines.push(`  ${m}`);
  lines.push(`  ${pr.hasDocs ? x.cmd('docs ls', pr.slug) : `no docs; ${x.cmd('project', pr.slug)}`}`);
  return `${lines.join('\n')}\n`;
}

function usageList(usages: MediaUsage[]): string {
  const seen = new Set<string>();
  for (const u of usages) seen.add(`${u.in} ${u.in === 'page' ? u.path || '/' : u.path}`);
  return [...seen].join(', ');
}

function mediaLines(it: MediaItemSummary): string[] {
  const head = `${it.kind}/${it.slug}  ${it.versions} version${it.versions === 1 ? '' : 's'}${it.orphaned ? `, orphaned${it.orphanedAt ? ` since ${day(it.orphanedAt)}` : ''}` : ''}`;
  const where = it.orphaned ? usageList(it.lastUsages ?? []) : usageList(it.usages ?? []);
  return [head, `  ${it.orphaned ? 'last on' : 'on'}: ${where || 'nothing'}`];
}

export function pageTarget(p: Parsed): { slug: string; path: string } {
  let slug = p.args.slug!;
  let raw = p.args.path ?? '';
  const url = /^https?:\/\/[^/]+(?:\/[^?#]*)?\/projects\/([^/?#]+)\/docs(?:\/([^?#]*))?/.exec(slug);
  if (url && p.args.path === undefined) {
    slug = decodeURIComponent(url[1]!);
    raw = decodeURIComponent(url[2] ?? '');
  }
  return { slug, path: normalisePagePath(raw) };
}

/** "format/media", "/format/media/", "format/media.md", "format/index.md", "x#y" → DocPage.path. */
export function normalisePagePath(raw: string): string {
  let p = raw.split('#')[0]!.trim().replace(/^\/+|\/+$/g, '');
  p = p.replace(/\.md$/i, '');
  if (p === 'index') return '';
  return p.replace(/\/index$/, '');
}

function mediaTarget(item: string): { kind: MediaKind; assetSlug: string } {
  const i = item.indexOf('/');
  const kind = (i < 0 ? '' : item.slice(0, i)) as MediaKind;
  const assetSlug = i < 0 ? '' : item.slice(i + 1);
  if (!MEDIA_KINDS.includes(kind) || !assetSlug) {
    throw new UsageError(`give the item as <kind>/<asset-slug>, e.g. image/wiring; kinds: ${MEDIA_KINDS.join(', ')}`);
  }
  return { kind, assetSlug };
}

function historyText(item: MediaItemDetail): string {
  const n = item.versions.length;
  const lines = [
    `${item.kind}/${item.slug}  ${n} version${n === 1 ? '' : 's'}${item.orphaned ? `, orphaned${item.orphanedAt ? ` since ${day(item.orphanedAt)}` : ''}` : ''}`,
  ];
  if (item.url) lines.push(item.url);
  if (item.orphaned && item.lastUsages?.length) lines.push(`last on: ${usageList(item.lastUsages)}`);
  item.versions.forEach((v, i) => {
    lines.push('', `v${n - i}  ${day(v.publishedAt)}  commit ${short(v.commit)}  sha256 ${v.sha256.slice(0, 12)}`);
    for (const u of v.usages) {
      const text = [u.alt && `alt ${JSON.stringify(u.alt)}`, u.caption && `caption ${JSON.stringify(u.caption)}`].filter(Boolean).join(', ');
      lines.push(`  ${u.in} ${u.in === 'page' ? u.path || '/' : u.path}${text ? `: ${text}` : ''}`);
    }
    const show = v.src ?? v.poster;
    if (show) lines.push(`  ${v.src ? 'src' : 'poster'}: ${show}`);
    if (v.content !== undefined) lines.push('  content:', ...v.content.replace(/\n$/, '').split('\n').map((l) => `    ${l}`));
  });
  return `${lines.join('\n')}\n`;
}
