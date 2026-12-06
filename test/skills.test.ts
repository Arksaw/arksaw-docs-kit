// Shipped Claude Code skills, `skills install|list|remove`, the check notice, and `init`.

import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { Context } from '../src/cli/context';
import { runCli } from '../src/cli/main';
import { kitVersion, readProvenance, sha256, shippedSkills, skillFile, splitSkill, withProvenance } from '../src/cli/skills';
import { docsWorkflow } from '../src/cli/templates';
import { compileProject } from '../src/index';
import { makeProject, MANIFEST, tempDir } from './helpers';

interface Captured extends Context {
  stdout: string;
  stderr: string;
}

function ctxFor(cwd: string): Captured {
  const ctx: Captured = {
    cwd,
    env: {},
    stdout: '',
    stderr: '',
    out: (t) => {
      ctx.stdout += t;
    },
    err: (t) => {
      ctx.stderr += t;
    },
    tty: false,
    fetch: globalThis.fetch.bind(globalThis),
    sleep: async () => {},
  };
  return ctx;
}

const repo = path.resolve(__dirname, '..');
const NAMES = ['arksaw-docs-ci', 'arksaw-docs-media', 'arksaw-docs-read', 'arksaw-docs-review', 'arksaw-docs-setup', 'arksaw-docs-update', 'arksaw-docs-write'];

describe('shipped skills', () => {
  it('are the seven skills, each with valid front matter', async () => {
    const dirs = (await readdir(path.join(repo, 'skills'))).sort();
    expect(dirs).toEqual(NAMES);
    for (const name of dirs) {
      const text = await readFile(path.join(repo, 'skills', name, 'SKILL.md'), 'utf8');
      // Claude Code reads front matter only when "---" is the first line.
      expect(text.startsWith('---\n'), name).toBe(true);
      const parts = splitSkill(text);
      expect(parts, name).not.toBeNull();
      const front = parseYaml(parts!.front) as Record<string, unknown>;
      expect(Object.keys(front).sort(), name).toEqual(['description', 'name']);
      // Agent Skills spec: 1-64 lower-case letters, digits and single hyphens, matching the folder.
      expect(front.name).toBe(name);
      expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(name.length).toBeLessThanOrEqual(64);
      const description = front.description as string;
      expect(description.length, name).toBeGreaterThan(50);
      expect(description.length, name).toBeLessThanOrEqual(1024);
      expect(description, name).not.toMatch(/[<>]/); // shown escaped in Claude Code's listing
      expect(description, name).toMatch(/\bUse when\b/);
      // Instructions every skill carries.
      expect(parts!.body, name).toContain("The project's own AGENTS.md or CLAUDE.md wins");
      expect(parts!.body, name).toContain('npx arksaw-docs check');
      expect(parts!.body, name).toContain('https://projects.arksaw.com/projects/arksaw-docs/docs/');
      expect(parts!.body, name).toContain('the `Arksaw/arksaw-docs` repository');
      expect(text.split('\n').length, name).toBeLessThan(500);
    }
    expect((await shippedSkills()).map((s) => s.name)).toEqual(NAMES);
  });

  // The kit's documentation is published from Arksaw/arksaw-docs (docs/), which CI here cannot
  // read, so the pages the skills may link to are listed. Keep it in step with that repository.
  const PUBLISHED_PAGES = new Set([
    'publishing/publishing-from-ci',
    'publishing/skills',
    'cli/scaffolding',
    'format',
    'format/pages',
    'format/directives',
    'format/media',
    'format/diagrams',
    'format/manifest',
    'format/section-schemas',
    'format/updates',
  ]);

  it('link only to published docs pages that exist', async () => {
    for (const name of NAMES) {
      const text = await readFile(path.join(repo, 'skills', name, 'SKILL.md'), 'utf8');
      const links = [...text.matchAll(/https:\/\/projects\.arksaw\.com\/projects\/([\w-]+)\/docs\/?([\w/-]*)/g)];
      expect(links.length, name).toBeGreaterThan(0);
      for (const [, project, page] of links) {
        expect(project, name).toBe('arksaw-docs');
        expect(PUBLISHED_PAGES.has(page!), `${name} links to ${page}`).toBe(true);
      }
    }
  });

  it('the ci skill shows exactly the workflow init writes', async () => {
    const workflow = docsWorkflow(kitVersion());
    expect(workflow).toContain(`uses: Arksaw/arksaw-docs-kit@v${kitVersion()}`);
    expect(await readFile(path.join(repo, 'skills/arksaw-docs-ci/SKILL.md'), 'utf8')).toContain(`\`\`\`yaml\n${workflow}\`\`\``);
    for (const file of ['README.md', 'skills/arksaw-docs-setup/SKILL.md']) {
      const text = await readFile(path.join(repo, file), 'utf8');
      for (const [, v] of text.matchAll(/arksaw-docs-kit[#@]v(\d+\.\d+\.\d+)/g)) expect(v, file).toBe(kitVersion());
    }
  });

  it('provenance round-trips and detects edits', async () => {
    const [skill] = await shippedSkills();
    const installed = withProvenance(skill!.content, '9.9.9');
    expect(splitSkill(installed)).not.toBeNull();
    expect((parseYaml(splitSkill(installed)!.front) as { metadata: unknown }).metadata).toEqual({
      'arksaw-docs-version': '9.9.9',
      'arksaw-docs-sha256': skill!.sha256,
    });
    const prov = readProvenance(installed)!;
    expect(prov.content).toBe(skill!.content);
    expect(sha256(readProvenance(`${installed}edited\n`)!.content)).not.toBe(prov.sha256);
  });
});

describe('skills install, list and remove', () => {
  const project = () => makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n\nThe demo project docs home, with enough words for a summary.\n' });

  it('installs every skill, and is idempotent', async () => {
    const root = await project();
    const first = ctxFor(root);
    expect(await runCli(['skills', 'install'], first)).toBe(0);
    expect(first.stdout).toBe(`created: ${NAMES.join(', ')}\n`);
    for (const name of NAMES) {
      const text = await readFile(skillFile(root, name), 'utf8');
      expect(text).toContain(`arksaw-docs-version: "${kitVersion()}"`);
    }
    expect(await readdir(path.join(root, '.claude/skills'))).toEqual(NAMES); // no manifest file
    const again = ctxFor(root);
    expect(await runCli(['skills', 'install'], again)).toBe(0);
    expect(again.stdout).toBe(`unchanged: ${NAMES.join(', ')}\n`);
  });

  it('installs from a project without arksaw.yaml into the current folder', async () => {
    const root = await tempDir();
    expect(await runCli(['skills', 'install'], ctxFor(root))).toBe(0);
    expect(existsSync(skillFile(root, 'arksaw-docs-setup'))).toBe(true);
  });

  it('protects a hand-edited skill unless --force, showing the difference', async () => {
    const root = await project();
    await runCli(['skills', 'install'], ctxFor(root));
    const file = skillFile(root, 'arksaw-docs-write');
    const edited = (await readFile(file, 'utf8')).replace('## 1. Find the right place', '## 1. Find the right place (our way)');
    await writeFile(file, edited);

    const list = ctxFor(root);
    await runCli(['skills', 'list'], list);
    expect(list.stdout).toMatch(/arksaw-docs-write\s+modified locally/);

    const ctx = ctxFor(root);
    expect(await runCli(['skills', 'install'], ctx)).toBe(1);
    expect(ctx.stdout).toContain('skipped: arksaw-docs-write');
    expect(ctx.stdout).toContain('    + ## 1. Find the right place (our way)');
    expect(ctx.stdout).toContain('    - ## 1. Find the right place');
    expect(ctx.stderr).toContain('--force');
    expect(await readFile(file, 'utf8')).toBe(edited);

    const removing = ctxFor(root);
    expect(await runCli(['skills', 'remove'], removing)).toBe(1);
    expect(existsSync(file)).toBe(true);
    expect(existsSync(skillFile(root, 'arksaw-docs-ci'))).toBe(false);

    const forced = ctxFor(root);
    expect(await runCli(['skills', 'install', '--force'], forced)).toBe(0);
    expect(forced.stdout).toContain('updated: arksaw-docs-write');
    expect(await readFile(file, 'utf8')).not.toContain('(our way)');
  });

  it('reports outdated skills, and check fails on them unless --no-skills is given', async () => {
    const root = await project();
    const ok = ctxFor(root);
    expect(await runCli(['check'], ok)).toBe(0);
    expect(ok.stderr).not.toContain('notice:');

    await runCli(['skills', 'install'], ctxFor(root));
    // As if installed from an older kit whose shipped text differed.
    const [skill] = await shippedSkills();
    const older = skill!.content.replace('Before you finish', 'Before finishing');
    await writeFile(skillFile(root, skill!.name), withProvenance(older, '0.2.0'));

    const list = ctxFor(root);
    await runCli(['skills', 'list'], list);
    expect(list.stdout).toMatch(new RegExp(`${skill!.name}\\s+outdated \\(from 0\\.2\\.0\\)`));

    const check = ctxFor(root);
    expect(await runCli(['check'], check)).toBe(1);
    expect(check.stdout).toBe('');
    expect(check.stderr).toContain('0 errors, 0 warnings');
    expect(check.stderr).toContain(`error: 1 Claude Code skill is older than this kit (${skill!.name}); run "arksaw-docs skills install" to update`);
    expect(check.stderr).toContain('pass --no-skills to check the docs alone');

    const lenient = ctxFor(root);
    expect(await runCli(['check', '--no-skills'], lenient)).toBe(0);
    expect(lenient.stderr).toContain(`notice: 1 Claude Code skill is older than this kit (${skill!.name})`);
    expect(lenient.stderr).not.toContain('the check fails');

    await writeFile(path.join(root, 'docs/index.md'), '# Home\n\n[x](missing.md)\n');
    const failing = ctxFor(root);
    expect(await runCli(['check'], failing)).toBe(1);
    expect(failing.stdout).not.toContain('notice');
    expect(failing.stderr).toContain('error: 1 Claude Code skill is older');

    // A skill the kit ships and the project lacks, and one a kit installed that is no longer shipped.
    const [, second] = await shippedSkills();
    await rm(path.dirname(skillFile(root, second!.name)), { recursive: true });
    await mkdir(path.dirname(skillFile(root, 'arksaw-docs-gone')), { recursive: true });
    await writeFile(skillFile(root, 'arksaw-docs-gone'), withProvenance(skill!.content.replace(`name: ${skill!.name}`, 'name: arksaw-docs-gone'), '0.2.0'));
    const gaps = ctxFor(root);
    expect(await runCli(['check'], gaps)).toBe(1);
    expect(gaps.stderr).toContain(`error: 1 Claude Code skill this kit ships is not installed (${second!.name}); run "arksaw-docs skills install" to add it`);
    expect(gaps.stderr).toContain('error: 1 Claude Code skill this kit no longer ships is still installed (arksaw-docs-gone)');
    await rm(path.dirname(skillFile(root, 'arksaw-docs-gone')), { recursive: true });

    const update = ctxFor(root);
    expect(await runCli(['skills', 'install'], update)).toBe(0);
    expect(update.stdout).toContain(`updated: ${skill!.name}`);
  });

  it('never touches skills the kit did not install', async () => {
    const root = await project();
    const foreign = skillFile(root, 'arksaw-docs-write');
    await mkdir(path.dirname(foreign), { recursive: true });
    await writeFile(foreign, '---\nname: arksaw-docs-write\ndescription: Ours.\n---\nOur own skill.\n');
    await mkdir(path.join(root, '.claude/skills/my-skill'), { recursive: true });
    await writeFile(path.join(root, '.claude/skills/my-skill/SKILL.md'), '---\nname: my-skill\ndescription: Mine.\n---\n');

    const install = ctxFor(root);
    expect(await runCli(['skills', 'install'], install)).toBe(1);
    expect(install.stdout).toContain('a SKILL.md the kit did not install is already there');
    const list = ctxFor(root);
    await runCli(['skills', 'list'], list);
    expect(list.stdout).toMatch(/arksaw-docs-write\s+not from the kit/);

    expect(await runCli(['skills', 'remove', '--force'], ctxFor(root))).toBe(0);
    expect(await readFile(foreign, 'utf8')).toContain('Our own skill.');
    expect(existsSync(path.join(root, '.claude/skills/my-skill/SKILL.md'))).toBe(true);
    expect(existsSync(skillFile(root, 'arksaw-docs-ci'))).toBe(false);
  });

  it('removes skills the kit no longer ships, and keeps other files in their folders', async () => {
    const root = await project();
    await runCli(['skills', 'install'], ctxFor(root));
    const [skill] = await shippedSkills();
    const retired = skillFile(root, 'arksaw-docs-old');
    await mkdir(path.dirname(retired), { recursive: true });
    await writeFile(retired, withProvenance(skill!.content.replace(`name: ${skill!.name}`, 'name: arksaw-docs-old'), '0.1.0'));
    await writeFile(path.join(root, '.claude/skills/arksaw-docs-media/notes.txt'), 'keep me');

    const list = ctxFor(root);
    await runCli(['skills', 'list'], list);
    expect(list.stdout).toMatch(/arksaw-docs-old\s+no longer shipped/);

    const remove = ctxFor(root);
    expect(await runCli(['skills', 'remove'], remove)).toBe(0);
    expect(remove.stdout).toContain('arksaw-docs-old');
    expect(existsSync(retired)).toBe(false);
    expect(await readdir(path.join(root, '.claude/skills'))).toEqual(['arksaw-docs-media']);
    expect(await readdir(path.join(root, '.claude/skills/arksaw-docs-media'))).toEqual(['notes.txt']);
    expect((await runCli(['skills', 'remove'], ctxFor(root)))).toBe(0);
  });
});

describe('init', () => {
  it('scaffolds docs that pass check with no diagnostics', async () => {
    const root = path.join(await tempDir(), 'robot_arm');
    await mkdir(root);
    await writeFile(path.join(root, '.gitignore'), 'node_modules/');
    const ctx = ctxFor(root);
    expect(await runCli(['init', '--started', '2026-11-22', '--branch', 'trunk'], ctx)).toBe(0);
    expect(ctx.stdout).toContain('wrote arksaw.yaml');
    expect(ctx.stderr).toContain('npx arksaw-docs skills install');
    const build = await compileProject(root);
    expect(build.diagnostics).toEqual([]);
    expect(build.manifest.project).toMatchObject({ slug: 'robot-arm', name: 'Robot Arm', started: '2026-11-22' });
    expect(build.order).toEqual(['', 'guides', 'guides/getting-started']);
    const check = ctxFor(root);
    expect(await runCli(['check'], check)).toBe(0);
    expect(check.stdout).toBe('');
    expect(check.stderr).toContain('0 errors, 0 warnings');
    expect(await readFile(path.join(root, '.github/workflows/docs.yml'), 'utf8')).toBe(docsWorkflow(kitVersion(), 'trunk'));
    expect(await readFile(path.join(root, '.gitignore'), 'utf8')).toBe('node_modules/\n# arksaw-docs build output\n/_site/\n');
    expect(existsSync(path.join(root, 'updates'))).toBe(true);
    expect(existsSync(path.join(root, '.claude'))).toBe(false);
  });

  it('takes the manifest fields from options', async () => {
    const root = await tempDir();
    expect(await runCli(['init', '--slug', 'arm', '--name', 'Arm: the robot', '--description', 'A "quoted" arm.', '--section', 'specs'], ctxFor(root))).toBe(0);
    const build = await compileProject(root);
    expect(build.diagnostics).toEqual([]);
    expect(build.manifest.project).toMatchObject({ slug: 'arm', name: 'Arm: the robot', description: 'A "quoted" arm.' });
    expect(build.nav.children).toEqual([expect.objectContaining({ title: 'Specs', path: 'specs' })]);
  });

  it('refuses to overwrite and writes nothing when anything exists', async () => {
    const root = await tempDir();
    await mkdir(path.join(root, '.github/workflows'), { recursive: true });
    await writeFile(path.join(root, '.github/workflows/docs.yml'), 'mine');
    const ctx = ctxFor(root);
    expect(await runCli(['init'], ctx)).toBe(1);
    expect(ctx.stderr).toContain('refusing to overwrite existing files: .github/workflows/docs.yml');
    expect(existsSync(path.join(root, 'arksaw.yaml'))).toBe(false);
    expect(await readFile(path.join(root, '.github/workflows/docs.yml'), 'utf8')).toBe('mine');

    const withDocs = await makeProject({ 'docs/notes.md': '# Notes\n' });
    const ctx2 = ctxFor(withDocs);
    expect(await runCli(['init'], ctx2)).toBe(1);
    expect(ctx2.stderr).toContain('docs/ (not empty)');
    expect(ctx2.stderr).toContain('becomes a public page');
    expect(existsSync(path.join(withDocs, 'arksaw.yaml'))).toBe(false);
  });

  it('rejects bad options', async () => {
    const root = await tempDir();
    for (const args of [['--slug', 'Bad Slug'], ['--started', '2026-13-01'], ['--name', ''], ['--section', '../x'], ['--branch', 'a b']]) {
      const ctx = ctxFor(root);
      expect(await runCli(['init', ...args], ctx), args.join(' ')).toBe(1);
    }
    expect(await readdir(root)).toEqual([]);
  });
});
