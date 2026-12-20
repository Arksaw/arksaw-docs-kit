// The read commands (CONTRACT.md section 9): one implementation shared by the `arksaw-docs`
// binary and the site's browser terminal. Output is plain text for people and language models:
// compact, stable, every listing ending in the command that goes one level deeper.
//
// Everything the site returns was written by a project's authors and is untrusted here:
// - text output never carries their control characters (terminal escapes, bidi overrides), see
//   `safe.ts`; `--raw` on `docs read` and `updates read` gives exact bytes, to a pipe only;
// - every value from the site in a suggested command or a listed path is shell-quoted, and `--`
//   goes before positionals when one starts with "-", so pasting a suggestion runs that command
//   with those arguments and nothing else.

import { commandHelp, parseArgs, UsageError, type CommandSpec, type OptionSpec, type Parsed } from './args';
import { ApiError, createClient, InvalidRequestError, normaliseSite, type Client } from './client';
import { cleanBody, cleanLine, cleanOutput, deepClean, jsonText, literal, shellWord, shown } from './safe';
import type { MediaItemDetail, MediaItemSummary, MediaKind, MediaUsage, NavSection, NoteSummary, ProjectSummary, UpdateDetail } from './types';

export type { ArgumentSpec, CommandSpec, OptionSpec } from './args';

export interface CommandIo {
  client: Client;
  stdout(text: string): void;
  stderr(text: string): void;
  /** For wrapping summaries and snippets; no wrapping when absent. */
  columns?: number;
  /** Bold and dim ANSI styling; only when the terminal supports it. Default false. */
  color?: boolean;
  /**
   * True when stdout is a terminal (always, in a browser terminal). Default true. `--raw` (exact
   * bytes, control characters included) is refused when it is.
   */
  terminal?: boolean;
  /** How suggested commands start. Default "arksaw-docs"; "" for bare commands. */
  program?: string;
  /** The client for `--site <url>`. Default: a client for that site with no token and the global fetch. */
  connect?(site: string): Client | Promise<Client>;
  /** Extra lines to print after a failed request's message, e.g. how to fix a bad token. */
  explain?(error: ApiError, client: Client): string | undefined;
  /** Cancels the command's requests (Ctrl+C in a browser terminal); the command then exits 130. */
  signal?: AbortSignal;
}

const MEDIA_KINDS: MediaKind[] = ['image', 'video', 'diagram', 'mermaid', 'openapi'];

const COMMON: OptionSpec[] = [
  { name: 'json', description: 'print the API response as JSON instead of text' },
  { name: 'site', value: 'url', description: 'read from this site instead of the default' },
];

const RAW: OptionSpec = {
  name: 'raw',
  description: 'print the source byte for byte, control characters included (only when output is not a terminal)',
};

/** Commands of the arksaw-docs binary that are not read commands (they need the installed CLI). */
const CLI_ONLY = ['check', 'serve', 'build', 'new', 'migrate', 'login', 'logout', 'publish', 'init', 'skills', 'media push'];

/** A placeholder in a suggested command, printed as is, e.g. <path>. */
interface Placeholder {
  ph: string;
}
const ph = (text: string): Placeholder => ({ ph: text });
type Word = string | Placeholder | undefined;

interface Run {
  io: CommandIo;
  client: Client;
  /**
   * A suggested command: its name (literal), positional arguments (quoted; placeholders as is),
   * and options built here as [flag, value] (the value quoted). --site is kept.
   */
  cmd(name: string, positionals?: Word[], options?: [string, string?][], dash?: boolean): string;
  out(text: string): void;
  /** --json: print the API response instead of text. */
  json: boolean;
  style: Style;
  /** Text mode: the response with every string made safe to print. */
  view<T>(value: T): T;
}

interface Style {
  bold(s: string): string;
  dim(s: string): string;
}

const specs: (CommandSpec & { run: (p: Parsed, x: Run) => Promise<void>; notFound?: (p: Parsed, x: Run) => string })[] = [
  {
    name: 'projects',
    summary: 'List every project you can read, newest activity first.',
    usage: 'projects [--tag <tag>] [--json]',
    arguments: [],
    options: [{ name: 'tag', value: 'tag', description: 'only projects with this tag' }, ...COMMON],
    run: async (p, x) => {
      const tag = p.options.tag as string | undefined;
      const res = await x.client.projects({ tag });
      if (x.json) return x.out(jsonText(res));
      const { projects } = x.view(res);
      const tagged = tag ? ` tagged ${cleanLine(tag)}` : '';
      if (!projects.length) return x.out(`no projects${tagged}\n`);
      x.out(`${projects.length} project${projects.length === 1 ? '' : 's'}${tagged}\n\n`);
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
      const res = await x.client.project(slug);
      if (x.json) return x.out(jsonText(res));
      const pr = x.view(res);
      const lines = [x.style.bold(`${shown(pr.slug)}  ${pr.name}`)];
      if (pr.description) lines.push(...wrap(pr.description, x.io.columns, ''));
      const m = meta([pr.started && `started ${day(pr.started)}`, pr.tags.length && `tags: ${pr.tags.join(', ')}`, pr.visibility === 'private' && 'private']);
      if (m) lines.push(m);
      lines.push(pr.url, '');
      if (pr.docs) {
        lines.push(`Docs: ${pr.docs.pageCount} page${pr.docs.pageCount === 1 ? '' : 's'}, commit ${short(pr.docs.commit)}, published ${day(pr.docs.publishedAt)}`);
        lines.push(`  list pages: ${x.cmd('docs ls', [slug])}`, `  read home:  ${x.cmd('docs read', [slug])}`);
      } else {
        lines.push('Docs: none published');
      }
      lines.push('');
      if (pr.updates.length) {
        lines.push('Recent updates:');
        for (const u of pr.updates) lines.push(`  ${day(u.date)}  ${shown(u.slug)}  ${u.title}`);
        lines.push(`  read one: ${x.cmd('updates read', [slug, ph('<update>')], [], pr.updates.some((u) => u.slug.startsWith('-')))}`, `  all:      ${x.cmd('updates', [slug])}`);
      } else {
        lines.push('Updates: none');
      }
      if (pr.related.length) {
        lines.push('', 'Related projects:');
        for (const r of pr.related) lines.push(`  ${shown(r.slug)}  ${r.name}`);
        lines.push(`  show one: ${x.cmd('project', [ph('<slug>')], [], pr.related.some((r) => r.slug.startsWith('-')))}`);
      }
      if (pr.orphanedMedia.length) {
        lines.push('', `Orphaned media no page shows any more: ${pr.orphanedMedia.length}`, `  ${x.cmd('media ls', [slug], [['--orphaned']])}`);
      }
      x.out(`${lines.join('\n')}\n`);
    },
  },
  {
    name: 'tags',
    summary: 'List every tag with how many projects and updates carry it, or show what carries one.',
    usage: 'tags [<tag>] [--json]',
    arguments: [{ name: 'tag', required: false, description: 'show the projects and updates with this tag; every tag when absent' }],
    options: [...COMMON],
    details:
      'The list puts the most used tags first; with equal use, in alphabetical order. Projects carry tags from arksaw.yaml, updates from their front matter; docs pages and media have none. Only tags something you can read carries are listed.',
    notFound: (_p, x) => `list tags: ${x.cmd('tags')}`,
    run: async (p, x) => {
      const tag = p.args.tag;
      if (tag === '') throw new UsageError('<tag> is empty');
      if (tag !== undefined) {
        const res = await x.client.tag(tag);
        if (x.json) return x.out(jsonText(res));
        const t = x.view(res);
        const lines = [x.style.bold(`${shown(t.tag)}  ${tagUse(t.projects.length, t.notes.length)}`)];
        if (t.projects.length) lines.push('', 'Projects:', '', t.projects.map((pr) => projectBlock(pr, x)).join('\n').trimEnd());
        if (t.notes.length) lines.push('', 'Updates:', '', t.notes.map((n) => noteBlock(n, x)).join('\n\n'));
        return x.out(`${lines.join('\n')}\n`);
      }
      const res = await x.client.tags();
      if (x.json) return x.out(jsonText(res));
      const use = (t: { projects: number; notes: number }) => t.projects + t.notes;
      const tags = x.view(res).tags.sort((a, b) => use(b) - use(a) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
      if (!tags.length) return x.out('no tags\n');
      const once = tags.filter((t) => use(t) === 1).length;
      const w = Math.max(...tags.map((t) => shown(t.tag).length));
      x.out(
        [
          `${tags.length} tag${tags.length === 1 ? '' : 's'}, most used first${once ? `; ${once} used only once` : ''}`,
          `show one: ${x.cmd('tags', [ph('<tag>')], [], tags.some((t) => t.tag.startsWith('-')))}`,
          '',
          ...tags.map((t) => `${shown(t.tag).padEnd(w)}  ${tagUse(t.projects, t.notes)}`),
          '',
        ].join('\n'),
      );
    },
  },
  {
    name: 'docs ls',
    summary: "List a project's docs pages as a tree, each with the path to give \"docs read\".",
    usage: 'docs ls <slug> [--long] [--json]',
    arguments: [{ name: 'slug', required: true, description: 'project slug' }],
    options: [{ name: 'long', short: 'l', description: "add each page's summary" }, ...COMMON],
    details:
      'A line is "<path>  <title>". "/" is the docs home; a path ending in "/" is a section with its own page. A path with characters outside letters, digits and ./_-+@%=:, is shown shell-quoted.',
    notFound: (_p, x) => `list projects: ${x.cmd('projects')}`,
    run: async (p, x) => {
      const slug = p.args.slug!;
      const res = await x.client.docs(slug);
      if (x.json) return x.out(jsonText(res));
      const docs = x.view(res);
      const summaries = new Map(docs.pages.map((pg) => [pg.path, pg.summary]));
      const long = Boolean(p.options.long);
      const lines = [
        `${docs.pages.length} page${docs.pages.length === 1 ? '' : 's'}, commit ${short(docs.commit)}, published ${day(docs.publishedAt)}`,
        `read a page: ${x.cmd('docs read', [slug, ph('<path>')], [], docs.pages.some((pg) => pg.path.startsWith('-')))}`,
        '',
      ];
      const listed = new Set<string>();
      const label = (path: string, section: boolean) => (path ? `${shown(path)}${section ? '/' : ''}` : '/');
      const add = (indent: string, text: string, title: string, path: string | null) => {
        lines.push(`${indent}${text}  ${title}`);
        if (path !== null) listed.add(path);
        const summary = path !== null ? summaries.get(path) : undefined;
        if (long && summary) lines.push(...wrap(summary, x.io.columns, `${indent}    `).map((l) => x.style.dim(l)));
      };
      const walk = (section: NavSection, indent: string) => {
        for (const node of section.children) {
          if (node.type === 'page') add(indent, label(node.path, false), node.title, node.path);
          else {
            if (node.path !== null) add(indent, label(node.path, true), node.title, node.path);
            else lines.push(`${indent}${node.title}:`);
            walk(node, `${indent}  `);
          }
        }
      };
      if (docs.nav.path !== null) add('', '/', docs.nav.title, docs.nav.path);
      walk(docs.nav, docs.nav.path !== null ? '  ' : '');
      const rest = docs.pages.filter((pg) => !listed.has(pg.path));
      if (rest.length) {
        lines.push('', 'Not in the navigation:');
        for (const pg of rest) add('  ', label(pg.path, false), pg.title, pg.path);
      }
      x.out(`${lines.join('\n')}\n`);
    },
  },
  {
    name: 'docs read',
    summary: "Print a page's Markdown source as written, front matter included.",
    usage: 'docs read <slug> [<path>] [--raw] [--json]',
    arguments: [
      { name: 'slug', required: true, description: 'project slug (or a page URL on the selected site)' },
      { name: 'path', required: false, description: 'page path from "docs ls"; the docs home when absent or "/"' },
    ],
    options: [RAW, ...COMMON],
    details:
      'Paths are forgiving: "format/media", "/format/media/", "format/media.md", "format/media#alt-text" and "format/index.md" all work. Control characters other than newline and tab are removed unless --raw.',
    notFound: (p, x) => `list pages: ${x.cmd('docs ls', [pageTarget(p, x.client.baseUrl).slug])}`,
    run: async (p, x) => {
      const { slug, path } = pageTarget(p, x.client.baseUrl);
      const page = await x.client.page(slug, path, { format: 'markdown' });
      if (x.json) return x.out(jsonText(page));
      if (page.markdown === null) {
        const htmlCmd = x.cmd('api', [`/projects/${encodeURIComponent(slug)}/docs/page?path=${encodeURIComponent(path)}&format=html`]);
        throw new ApiError(200, 'no_source', `the site has no stored source for this page (it went live before sources were kept); republish the project, or get its HTML with: ${htmlCmd}`, page.url);
      }
      if (typeof page.markdown !== 'string') throw new TypeError('the page response has no markdown');
      x.out(body(page.markdown, Boolean(p.options.raw)));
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
      const res = await x.client.updates(slug, { limit, cursor: p.options.cursor as string | undefined });
      if (x.json) return x.out(jsonText(res));
      const list = x.view(res);
      if (!list.updates.length) return x.out('no updates\n');
      const lines = [`read one: ${x.cmd('updates read', [slug, ph('<update>')], [], list.updates.some((u) => u.slug.startsWith('-')))}`, ''];
      for (const u of list.updates) {
        lines.push(`${day(u.date)}  ${shown(u.slug)}  ${u.title}`);
        if (u.summary) lines.push(...wrap(u.summary, x.io.columns, '  ').map((l) => x.style.dim(l)));
        if (u.tags.length) lines.push(`  tags: ${u.tags.join(', ')}`);
      }
      if (list.nextCursor) {
        const opts: [string, string?][] = limit ? [['--limit', String(limit)]] : [];
        lines.push('', `more: ${x.cmd('updates', [slug], [...opts, ['--cursor', list.nextCursor]])}`);
      }
      x.out(`${lines.join('\n')}\n`);
    },
  },
  {
    name: 'updates read',
    summary: "Print an update's Markdown source as written.",
    usage: 'updates read <slug> <update> [--raw] [--json]',
    arguments: [
      { name: 'slug', required: true, description: 'project slug' },
      { name: 'update', required: true, description: 'update slug, from "updates <slug>"' },
    ],
    options: [RAW, ...COMMON],
    details:
      'The front matter shows the tags; an update whose source has none there (one written on the site) gets a "tags:" line above it. Control characters other than newline and tab are removed. --raw does neither.',
    notFound: (p, x) => `list updates: ${x.cmd('updates', [p.args.slug])}`,
    run: async (p, x) => {
      const u = await x.client.update(p.args.slug!, p.args.update!);
      if (x.json) return x.out(jsonText(u));
      if (u.markdown === null) {
        throw new ApiError(200, 'no_source', `the site has no stored source for this update (it went live before sources were kept); republish the project, or see its HTML with --json`, u.url);
      }
      if (typeof u.markdown !== 'string') throw new TypeError('the update response has no markdown');
      const raw = Boolean(p.options.raw);
      x.out(`${raw ? '' : missingTags(x.view(u))}${body(u.markdown, raw)}`);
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
      const out = await x.client.search(q, { project: p.options.project as string | undefined, limit: p.options.limit as number | undefined });
      if (x.json) return x.out(jsonText(out));
      const res = x.view(out);
      const query = JSON.stringify(cleanLine(res.query ?? q));
      if (!res.results.length) return x.out(`no results for ${query}\n`);
      const blocks = res.results.map((r, i) => {
        const where = r.type === 'page' ? `page ${r.path ? shown(r.path) : '/'}` : `update ${shown(r.path)}`;
        const read = r.type === 'page' ? x.cmd('docs read', [r.project, r.path || undefined]) : x.cmd('updates read', [r.project, r.path]);
        const n = `${i + 1}. `;
        const pad = ' '.repeat(n.length);
        return [x.style.bold(`${n}${r.title}`) + ` (${shown(r.project)}, ${where})`, ...wrap(r.snippet, x.io.columns, pad), `${pad}${read}`].join('\n');
      });
      x.out(`${res.results.length} result${res.results.length === 1 ? '' : 's'} for ${query}\n\n${blocks.join('\n\n')}\n`);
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
      const res = await x.client.media(slug, orphanedOnly ? { orphaned: 'only' } : {});
      if (x.json) return x.out(jsonText(res));
      const list = x.view(res);
      if (!list.items.length) return x.out(orphanedOnly ? 'no orphaned media\n' : 'no media\n');
      const lines = [`history of one: ${x.cmd('media history', [slug, ph('<kind>/<asset-slug>')], [], slug.startsWith('-'))}`, ''];
      for (const it of list.items) lines.push(...mediaLines(it));
      if (list.truncated) lines.push('', `(the site lists at most ${list.items.length} items; --json for the same list)`);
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
    notFound: (p, x) => `list media: ${x.cmd('media ls', [p.args.slug])}`,
    run: async (p, x) => {
      const { kind, assetSlug } = mediaTarget(p.args.item!);
      const item = await x.client.mediaItem(p.args.slug!, kind, assetSlug);
      if (x.json) return x.out(jsonText(item));
      x.out(historyText(x.view(item)));
    },
  },
  {
    name: 'api',
    summary: 'GET any read endpoint and print its JSON, e.g. "api /tags" or "api /notes?limit=5".',
    usage: 'api <path> [--json]',
    arguments: [{ name: 'path', required: true, description: 'path below /api/v1, with its query string' }],
    options: [...COMMON],
    details: 'The endpoints are listed by "api /openapi.json". The path must stay below /api/v1.',
    run: async (p, x) => {
      x.out(jsonText(await x.client.get(p.args.path!)));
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

/** True when argv names a read command, the docs group, or "help" (the read commands' help). */
export function isReadCommand(argv: string[]): boolean {
  const { rest } = splitLeading(argv);
  if (rest[0] === 'media') return rest[1] === 'ls' || rest[1] === 'history';
  if (rest[0] === 'docs' || rest[0] === 'help') return true;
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

/** Run a read command. Returns the exit code: 0 success, 1 failed request, 2 bad usage, 130 cancelled. */
export async function runReadCommand(argv: string[], io: CommandIo): Promise<number> {
  const program = io.program ?? 'arksaw-docs';
  const pre = program ? `${program} ` : '';
  const color = Boolean(io.color);
  let raw = false;
  // Nothing reaches the terminal unfiltered except --raw output to a pipe.
  const stdout = (t: string) => io.stdout(raw ? t : cleanOutput(t, color));
  const stderr = (t: string) => io.stderr(cleanOutput(t, false));
  const { leading, rest } = splitLeading(argv);
  const [first, second] = rest;

  if (!first || first === 'help' || first === '--help' || first === '-h') {
    const topic = first === 'help' ? rest.slice(1) : [];
    if (topic.length) return runReadCommand([...topic, '--help'], io);
    stdout(groupHelp(program));
    return 0;
  }
  const found = findSpec(rest);
  if (!found) {
    if (GROUPS.includes(first) && (!second || second === '--help' || second === '-h')) {
      const help = groupHelp(program, first);
      if (second) stdout(help);
      else stderr(help);
      return second ? 0 : 2;
    }
    const cliOnly = CLI_ONLY.find((c) => c === first || c === `${first} ${second}`);
    if (cliOnly) {
      stderr(`"${cliOnly}" needs the installed CLI: npx arksaw-docs ${cliOnly}, in a project that has @arksaw/docs-kit\n`);
      return 1;
    }
    stderr(`error: unknown command ${JSON.stringify(first === 'media' && second ? `${first} ${second}` : first)}\n${groupHelp(program)}`);
    return 2;
  }

  const { spec, used } = found;
  const args = [...leading, ...rest.slice(used)];
  const usage = (message: string) => {
    stderr(`error: ${message}\nusage: ${pre}${spec.usage}\nhelp: ${pre}${spec.name} --help\n`);
    return 2;
  };
  let parsed: Parsed;
  try {
    parsed = parseArgs(spec, args);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    return usage(err.message);
  }
  if (parsed.help) {
    stdout(commandHelp(spec, program));
    return 0;
  }
  if (parsed.options.raw) {
    if (io.terminal ?? true) return usage('--raw prints control characters as they are, so it only writes to a file or a pipe, not a terminal');
    if (parsed.options.json) return usage('--raw and --json do not go together');
  }

  // The client: the default site's, or --site's. A site that is invalid or refused is a usage error.
  const site = parsed.options.site as string | undefined;
  let base: Client;
  try {
    if (site !== undefined) {
      normaliseSite(site);
      base = io.connect ? await io.connect(site) : createClient({ baseUrl: site });
    } else {
      base = io.client;
    }
  } catch (err) {
    stderr(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  const client = io.signal ? base.withSignal(io.signal) : base;

  const style: Style = {
    bold: (s) => (color ? `\x1b[1m${s}\x1b[22m` : s),
    dim: (s) => (color ? `\x1b[2m${s}\x1b[22m` : s),
  };
  const siteWords = site !== undefined ? ['--site', site] : [];
  const x: Run = {
    io,
    client,
    style,
    out: stdout,
    json: Boolean(parsed.options.json),
    view: (v) => deepClean(v),
    cmd: (name, positionals = [], options = [], forceDash = false) => {
      // A value no quoting keeps literal in every shell (a quote or a backslash) is not put in the
      // command: the command shows a placeholder, and the value follows on its own, labelled.
      const argNames = specs.find((c) => c.name === name)?.arguments.map((a) => (a.name === 'item' ? 'kind>/<asset-slug' : a.name)) ?? [];
      const apart: string[] = [];
      const word = (value: string, placeholder: string) => {
        const w = shellWord(value);
        if (w !== null) return w;
        apart.push(`${placeholder} is, literally, the JSON string ${literal(value)}`);
        return placeholder;
      };
      const pos = positionals.filter((w): w is string | Placeholder => w !== undefined && w !== '');
      const posWords = pos.map((w, i) => (typeof w === 'string' ? word(w, `<${argNames[i] ?? 'argument'}>`) : w.ph));
      const optWords = options.flatMap(([flag, value]) => {
        if (value === undefined) return [flag];
        const placeholder = `<${specs.find((c) => c.name === name)?.options.find((o) => `--${o.name}` === flag)?.value ?? 'value'}>`;
        return [flag, word(value, placeholder)];
      });
      const site = siteWords.length ? ['--site', word(siteWords[1]!, '<url>')] : [];
      // "--" ends the options, so a value that starts with "-" cannot be read as one.
      const dash = forceDash || pos.some((w) => typeof w === 'string' && w.startsWith('-'));
      const words = dash ? [...optWords, ...site, '--', ...posWords] : [...posWords, ...optWords, ...site];
      const command = [`${pre}${name}`, ...words].join(' ');
      if (!apart.length) return command;
      return [command, ...apart.map((a) => `    (${a}; shown apart because no quoting is safe in every shell)`)].join('\n');
    },
  };

  raw = Boolean(parsed.options.raw);
  try {
    await spec.run(parsed, x);
    return 0;
  } catch (err) {
    raw = false;
    if (err instanceof UsageError || err instanceof InvalidRequestError) return usage(err.message);
    if (!(err instanceof ApiError)) {
      // A 2xx whose JSON is not the shape this version reads (an older or newer site).
      stderr(`error: ${client.baseUrl} answered in a shape this version does not read (${err instanceof Error ? err.message : String(err)}); --json shows the response\n`);
      return 1;
    }
    if (err.code === 'aborted') {
      stderr('cancelled\n');
      return 130;
    }
    const lines = [`error: ${cleanLine(err.message)}`];
    const extra = io.explain?.(err, base);
    if (extra) lines.push(extra);
    else if (err.status === 401) lines.push('the site refused the token sent with the request (invalid or expired)');
    if (err.status === 503) lines.push('the site is busy; try again in a moment');
    if (err.status === 429) lines.push('too many requests; wait a minute and try again');
    if (err.status === 404 && spec.notFound) lines.push(spec.notFound(parsed, x));
    stderr(`${lines.join('\n')}\n`);
    return 1;
  }
}

// ---------------------------------------------------------------- formatting

function body(markdown: string, raw: boolean): string {
  const text = raw ? markdown : cleanBody(markdown);
  return text.endsWith('\n') ? text : `${text}\n`;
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
  const lines = [x.style.bold(`${shown(pr.slug)}  ${pr.name}`)];
  if (pr.description) lines.push(...wrap(pr.description, x.io.columns, '  '));
  const m = meta([pr.tags.length && `tags: ${pr.tags.join(', ')}`, pr.updatedAt && `updated ${day(pr.updatedAt)}`, pr.visibility === 'private' && 'private']);
  if (m) lines.push(`  ${m}`);
  lines.push(`  ${pr.hasDocs ? x.cmd('docs ls', [pr.slug]) : `no docs; ${x.cmd('project', [pr.slug])}`}`);
  return `${lines.join('\n')}\n`;
}

/** How much a tag is used: "1 project, 4 updates"; a count of zero is left out. */
function tagUse(projects: number, updates: number): string {
  const count = (n: number, what: string) => n > 0 && `${n} ${what}${n === 1 ? '' : 's'}`;
  return [count(projects, 'project'), count(updates, 'update')].filter(Boolean).join(', ') || 'unused';
}

/** An update found by tag, with the command that reads it. */
function noteBlock(n: NoteSummary, x: Run): string {
  const lines = [`${day(n.date)}  ${n.title}${n.project ? ` (${shown(n.project)})` : ''}`];
  if (n.summary) lines.push(...wrap(n.summary, x.io.columns, '  ').map((l) => x.style.dim(l)));
  if (n.tags.length) lines.push(`  tags: ${n.tags.join(', ')}`);
  // The note of a repository's update is "<project>--<update>"; "updates read" takes the update's own slug.
  const prefix = `${n.project}--`;
  const slug = n.slug.startsWith(prefix) ? n.slug.slice(prefix.length) : n.slug;
  lines.push(`  ${n.project ? x.cmd('updates read', [n.project, slug]) : x.cmd('api', [`/notes/${encodeURIComponent(n.slug)}`])}`);
  return lines.join('\n');
}

/** A line with an update's tags when its source has no front matter that shows them, else "". */
function missingTags(u: UpdateDetail): string {
  if (!u.tags.length) return '';
  const front = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(u.markdown ?? '')?.[1];
  return front !== undefined && /^tags[ \t]*:/m.test(front) ? '' : `tags: ${u.tags.join(', ')}\n\n`;
}

function where(u: MediaUsage): string {
  return `${u.in} ${u.in === 'page' && !u.path ? '/' : shown(u.path)}`;
}

function usageList(usages: MediaUsage[]): string {
  return [...new Set(usages.map(where))].join(', ');
}

function mediaLines(it: MediaItemSummary): string[] {
  const head = `${shown(`${it.kind}/${it.slug}`)}  ${it.versions} version${it.versions === 1 ? '' : 's'}${it.orphaned ? `, orphaned${it.orphanedAt ? ` since ${day(it.orphanedAt)}` : ''}` : ''}`;
  const on = it.orphaned ? usageList(it.lastUsages ?? []) : usageList(it.usages ?? []);
  return [head, `  ${it.orphaned ? 'last on' : 'on'}: ${on || 'nothing'}`];
}

/** The slug and page path from the arguments; a page URL is accepted only on the selected site. */
export function pageTarget(p: Parsed, baseUrl: string): { slug: string; path: string } {
  let slug = p.args.slug!;
  let raw = p.args.path ?? '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(slug)) {
    if (p.args.path !== undefined) throw new UsageError('give either a page URL or a slug and a path');
    let url: URL;
    try {
      url = new URL(slug);
    } catch {
      throw new UsageError(`not a valid URL: ${JSON.stringify(slug)}`);
    }
    const base = new URL(`${baseUrl}/`);
    const rel = url.origin === base.origin && url.pathname.startsWith(base.pathname) ? url.pathname.slice(base.pathname.length) : null;
    const m = rel === null ? null : /^projects\/([^/]+)\/docs(?:\/(.*))?$/.exec(rel);
    if (!m) throw new UsageError(`${url.origin}${url.pathname} is not a docs page on ${baseUrl}; give --site for another site`);
    try {
      slug = decodeURIComponent(m[1]!);
      raw = decodeURIComponent(m[2] ?? '');
    } catch {
      throw new UsageError('the URL has a malformed % escape');
    }
  }
  return { slug, path: normalisePagePath(raw) };
}

/** "format/media", "/format/media/", "format/media.md", "format/index.md", "x#y" → DocPage.path. */
export function normalisePagePath(raw: string): string {
  let p = raw.split('#')[0]!.trim().replace(/^(?:\.\/|\/)+|\/+$/g, '');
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
    `${shown(`${item.kind}/${item.slug}`)}  ${n} version${n === 1 ? '' : 's'}${item.orphaned ? `, orphaned${item.orphanedAt ? ` since ${day(item.orphanedAt)}` : ''}` : ''}`,
  ];
  if (item.url) lines.push(item.url);
  if (item.orphaned && item.lastUsages?.length) lines.push(`last on: ${usageList(item.lastUsages)}`);
  item.versions.forEach((v, i) => {
    const number = typeof v.number === 'number' ? v.number : n - i;
    const current = v.current ? '  (current)' : '';
    if (v.purged) {
      lines.push('', `v${number}  purged ${day(v.purgedAt)}${current}`);
      return;
    }
    lines.push('', `v${number}  ${day(v.publishedAt)}  commit ${short(v.commit)}  sha256 ${v.sha256.slice(0, 12)}${current}`);
    for (const u of v.usages) {
      const text = [u.alt && `alt ${JSON.stringify(u.alt)}`, u.caption && `caption ${JSON.stringify(u.caption)}`].filter(Boolean).join(', ');
      lines.push(`  ${where(u)}${text ? `: ${text}` : ''}`);
    }
    const show = v.src ?? v.poster;
    if (show && v.content === undefined) lines.push(`  ${v.src ? 'src' : 'poster'}: ${show}`);
    if (v.content !== undefined) lines.push('  content:', ...v.content.replace(/\n$/, '').split('\n').map((l) => `    ${l}`));
  });
  return `${lines.join('\n')}\n`;
}
