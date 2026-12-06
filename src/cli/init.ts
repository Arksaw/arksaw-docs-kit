// `arksaw-docs init`: start docs in a project that has none.

import { execFile } from 'node:child_process';
import { access, appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { MANIFEST_FILE } from '../compiler/manifest';
import { fileSlug, humanize, isIsoDate, SLUG } from '../util';
import { CliError, type Context } from './context';
import { kitVersion } from './skills';
import { docsWorkflow } from './templates';

const run = promisify(execFile);

export interface InitOptions {
  slug?: string;
  name?: string;
  description?: string;
  started?: string;
  section?: string;
  branch?: string;
}

/** Lines the kit needs in .gitignore: the preview site `build` writes. */
export const GITIGNORE_LINES = ['/_site/'];

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function yamlString(value: string): string {
  return JSON.stringify(value);
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function defaultBranch(root: string): Promise<string> {
  try {
    const { stdout } = await run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: root });
    const branch = stdout.trim().replace(/^origin\//, '');
    if (branch) return branch;
  } catch {
    /* no remote HEAD */
  }
  return 'main';
}

/** The files init writes, by project-relative path. */
export function initFiles(o: Required<Omit<InitOptions, 'branch'>> & { branch: string; version: string }): Record<string, string> {
  const sectionTitle = humanize(o.section);
  return {
    [MANIFEST_FILE]: `arksaw: 1
project:
  slug: ${o.slug}
  name: ${yamlString(o.name)}
  description: ${yamlString(o.description)}
  started: ${o.started}
`,
    'docs/index.md': `---
summary: ${yamlString(`What ${o.name} is, and where to find each part of its documentation.`)}
---

# ${o.name}

${o.description}

Start with the [${sectionTitle.toLowerCase()}](${o.section}/index.md).
`,
    [`docs/${o.section}/_section.yaml`]: `title: ${yamlString(sectionTitle)}
nav_order: 1
`,
    [`docs/${o.section}/index.md`]: `---
summary: ${yamlString(`The ${sectionTitle.toLowerCase()} for ${o.name}.`)}
---

# ${sectionTitle}

::toc
`,
    [`docs/${o.section}/getting-started.md`]: `---
summary: ${yamlString(`How to get ${o.name} running for the first time.`)}
nav_order: 1
---

# Getting started

Replace this page with the first thing a new reader needs to do.
`,
    'updates/.gitkeep': '',
    '.github/workflows/docs.yml': docsWorkflow(o.version, o.branch),
  };
}

export async function initCommand(ctx: Context, root: string, opts: InitOptions): Promise<number> {
  const dirName = path.basename(root);
  const slug = opts.slug ?? fileSlug(dirName);
  const name = opts.name ?? humanize(dirName);
  const description = opts.description ?? `Documentation for ${name}.`;
  const started = opts.started ?? today();
  const section = opts.section ?? 'guides';
  if (!SLUG.test(slug)) throw new CliError(`--slug must be lower-case words joined by hyphens, e.g. "my-project" (got "${slug}")`);
  if (!SLUG.test(section)) throw new CliError(`--section must be a lower-case folder name, e.g. "guides" (got "${section}")`);
  if (!isIsoDate(started)) throw new CliError(`--started must be an ISO date, YYYY-MM-DD (got "${started}")`);
  for (const [flag, value] of [['--name', name], ['--description', description]] as const) {
    if (!value.trim() || /[\r\n]/.test(value)) throw new CliError(`${flag} must be one non-empty line`);
  }
  const branch = opts.branch ?? (await defaultBranch(root));
  if (!/^[\w./-]+$/.test(branch)) throw new CliError(`--branch "${branch}" is not a valid branch name`);

  const files = initFiles({ slug, name: name.trim(), description: description.trim(), started, section, branch, version: kitVersion() });

  // Refuse before writing anything: init never overwrites.
  const existing: string[] = [];
  for (const rel of Object.keys(files)) if (await exists(path.join(root, rel))) existing.push(rel);
  if (await exists(path.join(root, 'docs'))) {
    const entries = await readdir(path.join(root, 'docs')).catch(() => []);
    if (entries.length && !existing.includes('docs/index.md')) existing.push('docs/ (not empty)');
  }
  if (existing.length) {
    const publicNote = existing.includes('docs/ (not empty)')
      ? '. Every Markdown file in the docs folder becomes a public page, so move internal notes, plans and runbooks out before making it the docs folder'
      : '';
    throw new CliError(`refusing to overwrite existing files: ${existing.join(', ')}. init is for a project without docs${publicNote}`);
  }

  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content, { flag: 'wx' });
    ctx.out(`wrote ${rel}\n`);
  }

  const ignoreFile = path.join(root, '.gitignore');
  const ignore = (await exists(ignoreFile)) ? await readFile(ignoreFile, 'utf8') : '';
  const have = new Set(ignore.split('\n').map((l) => l.trim()));
  const missing = GITIGNORE_LINES.filter((l) => !have.has(l) && !have.has(l.replace(/^\//, '')));
  if (missing.length) {
    await appendFile(ignoreFile, `${ignore && !ignore.endsWith('\n') ? '\n' : ''}# arksaw-docs build output\n${missing.join('\n')}\n`);
    ctx.out(`added ${missing.join(', ')} to .gitignore\n`);
  }

  const version = kitVersion();
  ctx.err(
    [
      '',
      'Next:',
      `  npm i -D github:Arksaw/arksaw-docs-kit#v${version}   # if the project does not have the kit yet`,
      '  npx arksaw-docs check                 # should report no problems',
      '  npx arksaw-docs serve                 # preview',
      '  npx arksaw-docs skills install        # Claude Code skills for writing these docs',
      `Every Markdown file in docs/ becomes a public page once ${branch} publishes, linked or not; keep internal material in another folder.`,
      `Before the first publish, register this repository, branch (${branch}) and slug (${slug}) on the site; see the arksaw-docs-ci skill or https://projects.arksaw.com/projects/arksaw-docs/docs/publishing/publishing-from-ci.`,
      '',
    ].join('\n'),
  );
  return 0;
}
