// Regression tests for the review findings on PR #1, one block per finding.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SITE, siteUrl, type Context } from '../src/cli/context';
import { runCli } from '../src/cli/main';
import { mediaPushCommand } from '../src/cli/media';
import { nextNumber, scaffold } from '../src/cli/new';
import { SITE_MARKER, startServe } from '../src/cli/preview';
import { parseBuildStatus } from '../src/cli/publish';
import { compileProject, contentCss } from '../src/index';
import { parseSectionConfig } from '../src/schema/schema';
import { Diagnostics } from '../src/util';
import { FakeSite } from './fake-site';
import { makeProject, MANIFEST, PNG, SVG, tempDir } from './helpers';

interface Captured extends Context {
  stdout: string;
  stderr: string;
}

function ctxFor(cwd: string, env: NodeJS.ProcessEnv = {}): Captured {
  const ctx: Captured = {
    cwd,
    env,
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

const codes = async (files: Record<string, string | Buffer>) => {
  const build = await compileProject(await makeProject({ 'arksaw.yaml': MANIFEST, ...files }));
  return build.diagnostics.map((d) => `${d.file}:${d.line ?? ''} ${d.severity} ${d.code}`);
};

beforeAll(async () => {
  process.env.HOME = await tempDir('docs-kit-home-');
});

describe('1. project regular expressions run in linear time', () => {
  it('does not backtrack on a catastrophic field pattern', async () => {
    const started = Date.now();
    const result = await codes({
      'docs/index.md': '# Home\n',
      'docs/s/_section.yaml': 'page:\n  fields:\n    code:\n      type: string\n      pattern: "^(a+)+$"\n',
      'docs/s/a.md': `---\ncode: ${'a'.repeat(40)}b\n---\n# A\n`,
    });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result).toEqual(['docs/s/a.md:2 error schema.field.pattern']);
  });

  it('turns patterns RE2 cannot run, and overlong ones, into schema diagnostics', () => {
    const diags = new Diagnostics();
    parseSectionConfig(
      `page:\n  filename: "(?=x)a"\n  fields:\n    a:\n      type: string\n      pattern: '(a)\\1'\n    b:\n      type: string\n      pattern: "${'a'.repeat(300)}"\n`,
      'docs/s/_section.yaml',
      diags,
    );
    const messages = diags.sorted().map((d) => `${d.line} ${d.code} ${d.message}`);
    expect(messages).toHaveLength(3);
    expect(messages[0]).toMatch(/^2 schema.invalid "filename" is not a usable regular expression: .*RE2 syntax/);
    expect(messages[1]).toMatch(/^6 schema.invalid .*RE2 syntax/);
    expect(messages[2]).toMatch(/^9 schema.invalid .*longer than 256 characters/);
  });

  it('refuses to test overlong values', async () => {
    const result = await codes({
      'docs/index.md': '# Home\n',
      'docs/s/_section.yaml': 'page:\n  fields:\n    code:\n      type: string\n      pattern: "^a"\n',
      'docs/s/a.md': `---\ncode: a${'b'.repeat(2000)}\n---\n# A\n`,
    });
    expect(result).toEqual(['docs/s/a.md:2 error schema.field.pattern']);
  });

  it('builds the next-number pattern safely from a hostile template', () => {
    const template = `${'{slug}'.repeat(30)}-{n}.md`;
    const started = Date.now();
    expect(nextNumber(template, [`${'a'.repeat(1000)}-7.md`, 'x-3.md'])).toBe(8);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('2. build never deletes sources', () => {
  const project = () => makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n', 'docs/sub/a.md': '# A\n', 'updates/2026-01-01-x.md': '# X\n' });

  for (const out of ['docs', 'docs/sub', 'updates', 'arksaw.yaml', '.', '..']) {
    it(`refuses --out ${out}`, async () => {
      const root = await project();
      const ctx = ctxFor(root);
      expect(await runCli(['build', '--out', out], ctx)).toBe(1);
      expect(ctx.stderr).toMatch(/refusing/);
      expect(await readFile(path.join(root, 'docs/index.md'), 'utf8')).toBe('# Home\n');
      expect(await readFile(path.join(root, 'updates/2026-01-01-x.md'), 'utf8')).toBe('# X\n');
    });
  }

  it('refuses an output that is a symlink to the docs folder', async () => {
    const root = await project();
    await symlink(path.join(root, 'docs'), path.join(root, 'out'));
    expect(await runCli(['build', '--out', 'out'], ctxFor(root))).toBe(1);
    expect(existsSync(path.join(root, 'docs/index.md'))).toBe(true);
  });

  it('replaces only a folder it wrote, or an empty one', async () => {
    const root = await project();
    await mkdir(path.join(root, 'foreign'));
    await writeFile(path.join(root, 'foreign/keep.txt'), 'mine');
    const ctx = ctxFor(root);
    expect(await runCli(['build', '--out', 'foreign'], ctx)).toBe(1);
    expect(ctx.stderr).toMatch(/not empty and was not written by "arksaw-docs build"/);
    expect(await readFile(path.join(root, 'foreign/keep.txt'), 'utf8')).toBe('mine');

    await mkdir(path.join(root, 'empty'));
    expect(await runCli(['build', '--out', 'empty'], ctxFor(root))).toBe(0);
    expect(existsSync(path.join(root, 'empty', SITE_MARKER))).toBe(true);
    await writeFile(path.join(root, 'empty/stale.html'), 'old');
    expect(await runCli(['build', '--out', 'empty'], ctxFor(root))).toBe(0);
    expect(existsSync(path.join(root, 'empty/stale.html'))).toBe(false);
    expect(existsSync(path.join(root, 'empty/index.html'))).toBe(true);
  });
});

describe('3. compile and bundle agree on hidden folders', () => {
  it('rejects references through dot-folders and node_modules', async () => {
    const result = await codes({
      'docs/index.md': '# Home\n\n![a](.hidden/a.png)\n\n![b](node_modules/b.png)\n\n[c](.private/c.md)\n\n![d](.diagrams/d.svg)\n\n![e](images/.e.png)\n',
      'docs/.hidden/a.png': PNG,
      'docs/node_modules/b.png': PNG,
      'docs/.private/c.md': '# C\n',
      'docs/.diagrams/d.svg': SVG,
      'docs/images/.e.png': PNG,
    });
    expect(result).toEqual([
      'docs/index.md:3 error path.unpublished',
      'docs/index.md:5 error path.unpublished',
      'docs/index.md:7 error path.unpublished',
      'docs/index.md:9 error path.unpublished',
      'docs/index.md:11 error path.unpublished',
    ]);
  });

  it('rejects hidden docs and updates folders in the manifest', async () => {
    const result = await codes({ 'arksaw.yaml': `${MANIFEST}docs: .docs\nupdates: node_modules/u\n`, '.docs/index.md': '# H\n' });
    expect(result).toEqual(expect.arrayContaining(['arksaw.yaml:8 error manifest.docs', 'arksaw.yaml:9 error manifest.updates']));
  });
});

describe('4. the manifest must be a regular file', () => {
  it('reports a symlinked arksaw.yaml as bundle.link', async () => {
    const root = await makeProject({ 'real.yaml': MANIFEST, 'docs/index.md': '# Home\n' });
    await symlink(path.join(root, 'real.yaml'), path.join(root, 'arksaw.yaml'));
    const ctx = ctxFor(root);
    expect(await runCli(['check'], ctx)).toBe(1);
    expect(ctx.stdout).toContain('arksaw.yaml: error bundle.link');
  });
});

describe('5. content cannot make compileProject throw', () => {
  it('reports a deeply nested SVG instead of throwing', async () => {
    const deep = `<svg xmlns="http://www.w3.org/2000/svg">${'<g>'.repeat(100_000)}${'</g>'.repeat(100_000)}</svg>`;
    const result = await codes({ 'docs/index.md': '# Home\n\n![deep](d.svg)\n', 'docs/d.svg': deep });
    expect(result).toEqual(['docs/index.md:3 error svg.invalid']);
  });

  it('compiles deeply nested Markdown and front matter', async () => {
    const N = 100_000;
    const bodies = [
      `${'>'.repeat(N)} x\n`,
      `${Array.from({ length: 3000 }, (_, i) => `${' '.repeat(i * 2)}- x`).join('\n')}\n`,
      `${'['.repeat(N)}x${']'.repeat(N)}\n`,
      `${'*'.repeat(N)}x${'*'.repeat(N)}\n`,
      ':::gallery\n'.repeat(20_000),
      `---\na: ${'['.repeat(N)}${']'.repeat(N)}\n---\n# T\n`,
      `---\n${Array.from({ length: 3000 }, (_, i) => `${' '.repeat(i)}k:`).join('\n')}\n---\n# T\n`,
    ];
    for (const body of bodies) {
      await expect(codes({ 'docs/index.md': body })).resolves.toBeInstanceOf(Array);
    }
  });
});

describe('6. serve survives malformed requests', () => {
  it('answers 400 to bad percent-encoding and keeps serving', async () => {
    const root = await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n' });
    const handle = await startServe(ctxFor(root), root, { port: 0, watch: false });
    try {
      const raw = (p: string) =>
        new Promise<number>((resolve, reject) => {
          const req = httpRequest(`${handle.url}`, { path: p }, (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          });
          req.on('error', reject);
          req.end();
        });
      expect(await raw('/%E0%A4%A')).toBe(400);
      expect(await raw('/%')).toBe(400);
      expect(await raw('/')).toBe(200);
    } finally {
      await handle.close();
    }
  });
});

describe('7. the sanitised SVG stays in its figure', () => {
  it('contentCss clips the diagram figure and pins the root svg', () => {
    expect(contentCss).toMatch(/\.ak-diagram \{[^}]*overflow-x: auto; overflow-y: hidden; contain: paint;/);
    expect(contentCss).toMatch(/\.ak-diagram > svg[^{]*\{[^}]*overflow: hidden !important[^}]*transform: none !important/);
  });
});

describe('8 and 9. network commands against a flaky site', () => {
  let site: FakeSite;
  let token: string;
  beforeAll(async () => {
    site = new FakeSite();
    await site.start();
    token = 'arksaw_cli_test';
    site.cliTokens.add(token);
  });
  afterAll(async () => {
    await site.stop();
  });
  const project = () =>
    makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n\nHello there.\n', 'docs/media/v.mp4': Buffer.alloc(3000, 7) });

  it('8. retries failed status polls and validates the status shape', async () => {
    const root = await project();
    site.statusFailures = 3;
    const ctx = ctxFor(root, { ARKSAW_SITE: site.url, ARKSAW_TOKEN: token });
    expect(await runCli(['--site', site.url, 'publish', '--commit', 'a'.repeat(40)], ctx)).toBe(0);
    expect(ctx.stderr.match(/status check failed \(503\)/g)).toHaveLength(3);

    site.statusBody = { buildId: 'x', status: 42 };
    const bad = ctxFor(root, { ARKSAW_SITE: site.url, ARKSAW_TOKEN: token });
    expect(await runCli(['--site', site.url, 'publish', '--commit', 'a'.repeat(40)], bad)).toBe(1);
    expect(bad.stderr).toContain('unexpected build status response');
    site.statusBody = undefined;

    expect(parseBuildStatus({ status: 'live', diagnostics: [{ severity: 'error', code: 'x', message: 'm', file: 'f' }, { nope: 1 }, null] })).toEqual({
      buildId: '',
      status: 'live',
      diagnostics: [{ severity: 'error', code: 'x', message: 'm', file: 'f' }],
    });
    expect(parseBuildStatus({ status: 'done' })).toBeNull();
  });

  it('9. stops on a 409 that never moves', async () => {
    const root = await project();
    site.patchConflictForever = true;
    try {
      await expect(mediaPushCommand(ctxFor(root, { ARKSAW_SITE: site.url, ARKSAW_TOKEN: token }), root, site.url, 'docs/media/v.mp4', {})).rejects.toThrow(
        /rejects the upload at offset 0/,
      );
    } finally {
      site.patchConflictForever = false;
    }
    expect(existsSync(path.join(root, 'docs/media/v.mp4.ref'))).toBe(false);
  });

  it('9. refuses an asset id that is not a UUID', async () => {
    const root = await project();
    await writeFile(path.join(root, 'docs/media/v.mp4'), Buffer.alloc(2500, 3));
    site.assetIdOverride = '../../etc/passwd';
    try {
      await expect(mediaPushCommand(ctxFor(root, { ARKSAW_SITE: site.url, ARKSAW_TOKEN: token }), root, site.url, 'docs/media/v.mp4', {})).rejects.toThrow(/invalid asset id/);
    } finally {
      site.assetIdOverride = undefined;
    }
    expect(existsSync(path.join(root, 'docs/media/v.mp4.ref'))).toBe(false);
  });

  it('9. waits while the site is still verifying the upload', async () => {
    const root = await project();
    await writeFile(path.join(root, 'docs/media/v.mp4'), Buffer.alloc(2600, 9));
    site.completeInProgress = 2;
    site.completeCalls = 0;
    const ctx = ctxFor(root, { ARKSAW_SITE: site.url, ARKSAW_TOKEN: token });
    expect(await mediaPushCommand(ctx, root, site.url, 'docs/media/v.mp4', {})).toBe(0);
    expect(site.completeCalls).toBe(3);
    expect(ctx.stderr).toContain('verifying the upload');
    expect(await readFile(path.join(root, 'docs/media/v.mp4.ref'), 'utf8')).toMatch(/^asset: [0-9a-f-]{36}\n/);
  });
});

describe('10. file names', () => {
  it('makes "#", "?" and "%" in page paths an error', async () => {
    const result = await codes({ 'docs/index.md': '# Home\n', 'docs/a#b.md': '# A\n', 'docs/c?d.md': '# C\n', 'docs/e%20f.md': '# E\n', 'docs/G H.md': '# G\n' });
    expect(result).toEqual([
      'docs/G H.md:1 warning page.filename',
      'docs/a#b.md:1 error page.filename',
      'docs/c?d.md:1 error page.filename',
      'docs/e%20f.md:1 error page.filename',
    ]);
  });

  it('requires new.file to be a plain .md file name in the section', async () => {
    const diags = new Diagnostics();
    parseSectionConfig('page:\n  new:\n    file: "../../{slug}.md"\n', 'docs/s/_section.yaml', diags);
    expect(diags.sorted().map((d) => `${d.line} ${d.code}`)).toEqual(['3 schema.invalid']);

    const config = parseSectionConfig('page:\n  new:\n    file: "{title}.md"\n', 'x', new Diagnostics());
    expect(() => scaffold(config.page, '../../escape', [])).toThrow(/not a path/);
    const root = await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# H\n', 'docs/s/_section.yaml': 'page:\n  new:\n    file: "{title}.md"\n' });
    const ctx = ctxFor(root);
    expect(await runCli(['new', 's', '../../escape'], ctx)).toBe(1);
    expect(await readdir(path.join(root, 'docs/s'))).toEqual(['_section.yaml']);
    expect(existsSync(path.join(root, 'escape.md'))).toBe(false);
  });
});

describe('site URL', () => {
  it('defaults to https://projects.arksaw.com', () => {
    expect(DEFAULT_SITE).toBe('https://projects.arksaw.com');
    expect(siteUrl(ctxFor('/'))).toBe('https://projects.arksaw.com');
    expect(siteUrl(ctxFor('/', { ARKSAW_SITE: 'https://example.org/' }))).toBe('https://example.org');
    const action = execFileSync('grep', ['-A3', 'site-url:', path.join(__dirname, '../action.yml')], { encoding: 'utf8' });
    expect(action).toContain('default: https://projects.arksaw.com');
  });
});
