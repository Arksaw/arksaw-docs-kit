// The security review of 0.5.0: one describe per finding. Each test fails on 0.5.0.

import { readFile, rm, symlink } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { loginCommand } from '../src/cli/auth';
import { planBundle, packBundle } from '../src/cli/bundle';
import type { Context } from '../src/cli/context';
import { runCli } from '../src/cli/main';
import { hostAllowed, startServe } from '../src/cli/preview';
import { docsWorkflow } from '../src/cli/templates';
import { compileProject } from '../src/index';
import { formatDiagnostic } from '../src/util';
import { makeProject, MANIFEST, PNG, tempDir } from './helpers';

const repo = path.resolve(__dirname, '..');
const SHA = 'a'.repeat(40);
const SITE = 'https://site.test';

interface Captured extends Context {
  stdout: string;
  stderr: string;
  calls: { url: string; method: string; authorization: string | null }[];
}

/** A context whose fetch is `answer`; every request is recorded. */
function ctxFor(cwd: string, env: NodeJS.ProcessEnv = {}, answer: (url: URL, method: string) => Response = () => new Response('{}', { status: 500 })): Captured {
  const ctx: Captured = {
    cwd,
    env,
    stdout: '',
    stderr: '',
    calls: [],
    out: (t) => {
      ctx.stdout += t;
    },
    err: (t) => {
      ctx.stderr += t;
    },
    tty: false,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      ctx.calls.push({ url: url.href, method, authorization: new Headers(init?.headers).get('authorization') });
      return answer(url, method);
    }) as typeof fetch,
    sleep: async () => {},
  };
  return ctx;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeAll(async () => {
  process.env.HOME = await tempDir('docs-kit-home-');
});

/** A project beside a folder that is not part of it: <dir>/project and <dir>/outside/.hidden/_temp. */
async function withOutside(files: Record<string, string | Buffer>): Promise<{ root: string; outside: string }> {
  const dir = await tempDir();
  const outside = path.join(dir, 'outside');
  await makeProject({ '.hidden/_temp/index.md': '# Private\n\nNOT-FOR-PUBLISHING\n', '.hidden/secret.png': PNG, '.hidden/clip.mp4': Buffer.from('private video') }, outside);
  const root = await makeProject(files, path.join(dir, 'project'));
  return { root, outside };
}

describe('1. nothing is read through a symbolic link', () => {
  it('refuses a docs folder reached through a linked parent folder: not compiled, not bundled, not uploaded', async () => {
    const { root, outside } = await withOutside({ 'arksaw.yaml': `${MANIFEST}docs: a/_temp\n`, 'updates/2026-11-30-hello.md': '# Hello\n\nAn update.\n' });
    await symlink(path.join(outside, '.hidden'), path.join(root, 'a'));

    const build = await compileProject(root);
    expect(build.pages).toEqual([]);
    expect(build.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.file}: ${d.code}`)).toEqual(['a/_temp: bundle.link']);

    const plan = await planBundle(root, build.manifest);
    expect(plan.files.map((f) => f.rel)).toEqual(['arksaw.yaml', 'updates/2026-11-30-hello.md']);
    expect(plan.diagnostics.map((d) => `${d.file}: ${d.code}`)).toEqual(['a/_temp: bundle.link']);
    expect((await packBundle(root, plan)).includes('NOT-FOR-PUBLISHING')).toBe(false);

    const check = ctxFor(root);
    expect(await runCli(['check'], check)).toBe(1);
    expect(check.stdout.match(/bundle\.link/g)).toHaveLength(1);
    expect(check.stdout).toContain('a/_temp: error bundle.link symbolic links cannot be published, and "a", on the way to this folder, is one');

    const publish = ctxFor(root, { ARKSAW_SITE: SITE, ARKSAW_TOKEN: 't' });
    expect(await runCli(['publish', '--commit', SHA], publish)).toBe(1);
    expect(publish.calls).toEqual([]);
  });

  it('refuses a docs folder that is inside the project only by name (a link to a hidden folder)', async () => {
    const root = await makeProject({ 'arksaw.yaml': `${MANIFEST}docs: a/pages\n`, '.private/pages/index.md': '# Private\n' });
    await symlink(path.join(root, '.private'), path.join(root, 'a'));
    const build = await compileProject(root);
    expect(build.pages).toEqual([]);
    expect((await planBundle(root, build.manifest, build)).files.map((f) => f.rel)).toEqual(['arksaw.yaml']);
  });

  it('serve does not follow linked media or a linked docs folder out of the project', async () => {
    const { root, outside } = await withOutside({
      'arksaw.yaml': MANIFEST,
      'docs/index.md': '# Home\n\n![Pic](pic.png)\n\n![Deep](linked/secret.png)\n\n::video{src="clip.mp4"}\n',
      'docs/clip.mp4.ref': `asset: 7c1e4b0a-0000-4000-8000-000000000000\nsha256: ${'cd'.repeat(32)}\nbytes: 13\nkind: video\nfilename: clip.mp4\n`,
    });
    await symlink(path.join(outside, '.hidden/secret.png'), path.join(root, 'docs/pic.png'));
    await symlink(path.join(outside, '.hidden'), path.join(root, 'docs/linked'));
    await symlink(path.join(outside, '.hidden/clip.mp4'), path.join(root, 'docs/clip.mp4'));

    const build = await compileProject(root);
    expect(build.assets).toEqual([]);
    expect(build.diagnostics.map((d) => d.code)).toEqual(['media.link', 'media.link', 'media.link']);
    expect(build.diagnostics[1]!.message).toContain('is reached through the symbolic link docs/linked');

    const ctx = ctxFor(root);
    const handle = await startServe(ctx, root, { port: 0, watch: false });
    try {
      const page = await (await fetch(handle.url)).text();
      expect(page).not.toMatch(/_media\/[0-9a-f]{64}\.(png|mp4)/);
    } finally {
      await handle.close();
    }

    const linked = await withOutside({ 'arksaw.yaml': `${MANIFEST}docs: a/_temp\n` });
    await symlink(path.join(linked.outside, '.hidden'), path.join(linked.root, 'a'));
    const second = await startServe(ctxFor(linked.root), linked.root, { port: 0, watch: false });
    try {
      const res = await fetch(second.url);
      expect(await res.text()).not.toContain('NOT-FOR-PUBLISHING');
    } finally {
      await second.close();
    }
  });

  it('serve stops serving a file that became a link after the build', async () => {
    const { root, outside } = await withOutside({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n\n![Pic](pic.png)\n', 'docs/pic.png': PNG });
    const handle = await startServe(ctxFor(root), root, { port: 0, watch: false });
    try {
      const src = /<img[^>]* src="([^"]+)"/.exec(await (await fetch(handle.url)).text())![1]!;
      expect((await fetch(new URL(src, handle.url))).status).toBe(200);
      await rm(path.join(root, 'docs/pic.png'));
      await symlink(path.join(outside, '.hidden/secret.png'), path.join(root, 'docs/pic.png'));
      expect((await fetch(new URL(src, handle.url))).status).toBe(404);
    } finally {
      await handle.close();
    }
  });
});

describe('2. the preview server answers only to its own name', () => {
  const get = (url: string, host: string) =>
    new Promise<number>((resolve, reject) => {
      const u = new URL(url);
      httpRequest({ host: u.hostname, port: u.port, path: '/', headers: { Host: host } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      })
        .on('error', reject)
        .end();
    });

  it('refuses another Host with 403, for pages and the reload stream', async () => {
    const root = await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n' });
    const handle = await startServe(ctxFor(root), root, { port: 0, watch: false });
    try {
      const port = new URL(handle.url).port;
      expect(await get(handle.url, `127.0.0.1:${port}`)).toBe(200);
      expect(await get(handle.url, `localhost:${port}`)).toBe(200);
      expect(await get(handle.url, `[::1]:${port}`)).toBe(200);
      expect(await get(handle.url, `rebind.attacker.example:${port}`)).toBe(403);
      expect(await get(handle.url, 'localhost')).toBe(403);
      expect(await get(handle.url, `localhost:${Number(port) + 1}`)).toBe(403);
      expect(await get(`${handle.url}__reload`, `rebind.attacker.example:${port}`)).toBe(403);
    } finally {
      await handle.close();
    }
  });

  it('accepts the configured host, and any IP address only when listening on every address', () => {
    const local = { host: '127.0.0.1', port: 8000 };
    expect(hostAllowed(undefined, local)).toBe(false);
    expect(hostAllowed('', local)).toBe(false);
    expect(hostAllowed('LOCALHOST:8000', local)).toBe(true);
    expect(hostAllowed('192.168.1.20:8000', local)).toBe(false);
    expect(hostAllowed('localhost.attacker.example:8000', local)).toBe(false);
    expect(hostAllowed('localhost:8000@attacker.example', local)).toBe(false);
    expect(hostAllowed('docs.internal.example:8000', { host: 'docs.internal.example', port: 8000 })).toBe(true);
    expect(hostAllowed('other.example:8000', { host: 'docs.internal.example', port: 8000 })).toBe(false);
    expect(hostAllowed('[fd00::1]:8000', { host: 'fd00::1', port: 8000 })).toBe(true);
    expect(hostAllowed('localhost', { host: '127.0.0.1', port: 80 })).toBe(true);
    const any = { host: '0.0.0.0', port: 8000 };
    expect(hostAllowed('192.168.1.20:8000', any)).toBe(true);
    expect(hostAllowed('[fd00::1]:8000', { host: '::', port: 8000 })).toBe(true);
    expect(hostAllowed('rebind.attacker.example:8000', any)).toBe(false);
    expect(hostAllowed('0x7f.1:8000', any)).toBe(false);
  });
});

describe('3. a file name cannot write a GitHub workflow command', () => {
  it('prints one line per diagnostic whatever the file is called', async () => {
    const name = 'a\n::error title=pwn::x.md';
    const root = await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n', [`docs/${name}`]: '# Page\n\n[Broken](nowhere.md)\n' });
    const ctx = ctxFor(root);
    expect(await runCli(['check'], ctx)).toBe(1);
    const lines = ctx.stdout.split('\n').filter(Boolean);
    expect(lines.filter((l) => /^\s*(::|##\[)/.test(l))).toEqual([]);
    expect(lines.every((l) => /^docs\/.*: (error|warning) /.test(l))).toBe(true);
    expect(ctx.stdout).toContain('docs/a ::error title=pwn::x.md:3: error link.broken');
  });

  it('keeps a diagnostic from starting with a command, and from carrying control characters', () => {
    expect(formatDiagnostic({ severity: 'error', code: 'x', message: 'm', file: '::error title=pwn::x' })).toBe('./::error title=pwn::x: error x m');
    expect(formatDiagnostic({ severity: 'error', code: 'x', message: 'm', file: ' ##[error]x' })).toBe('./ ##[error]x: error x m');
    expect(formatDiagnostic({ severity: 'warning', code: 'c\r\n::warning::w', message: 'm\n::error::e\x1b[2J', file: 'docs/a.md', line: 2 })).toBe(
      'docs/a.md:2: warning c  ::warning::w m ::error::e [2J',
    );
  });
});

describe('4. what the site sends cannot drive the terminal', () => {
  const ESC = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

  it('login prints the code and the address without escapes', async () => {
    const ctx = ctxFor('/', {}, (url) =>
      url.pathname.endsWith('/cli/device')
        ? json(200, { device_code: 'd', user_code: 'AB\x1b]52;c;ZXZpbA==\x07CD', verification_uri: `${SITE}/admin/cli`, verification_uri_complete: `${SITE}/admin/cli?code=AB\x1b[2J\x1b[H\r\nopen evil.example`, expires_in: 60, interval: 1 })
        : json(400, { error: 'server_error', message: 'no\x1b[31m \x9b2J‮' }),
    );
    await expect(loginCommand(ctx, SITE)).rejects.toThrow('login failed: 400 server_error: no [31m  2J');
    expect(ctx.stderr).not.toMatch(ESC);
    expect(ctx.stderr).toContain('approve the code AB ]52;c;ZXZpbA== CD:');
    expect(ctx.stderr.split('\n')).toContain(`  ${SITE}/admin/cli?code=AB [2J [H  open evil.example`);
  });

  it('publish prints build ids, URLs, diagnostics and errors without escapes', async () => {
    const root = await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n' });
    const live = ctxFor(root, { ARKSAW_SITE: SITE, ARKSAW_TOKEN: 't' }, (url, method) =>
      method === 'POST'
        ? json(202, { buildId: 'b1\x1b[31m\x07' })
        : json(200, {
            buildId: 'b1\x1b[31m',
            status: 'live',
            diagnostics: [{ severity: 'warning', code: 'x\x1b[1m', message: 'careful\x1b]8;;https://evil.example\x07', file: 'docs/a.md\n::error title=pwn::x', line: 1 }],
            url: `${SITE}/projects/demo\x1b[2K\rhttps://evil.example`,
          }),
    );
    expect(await runCli(['publish', '--commit', SHA], live)).toBe(0);
    expect(live.stdout + live.stderr).not.toMatch(ESC);
    expect(live.stdout).toBe('docs/a.md ::error title=pwn::x:1: warning x [1m careful ]8;;https://evil.example \n');
    expect(live.stderr).toContain('build b1 [31m  accepted\n');
    expect(live.stderr).toContain(`live: ${SITE}/projects/demo [2K https://evil.example\n`);

    const refused = ctxFor(root, { ARKSAW_SITE: SITE, ARKSAW_TOKEN: 't' }, () => json(403, { error: 'not\x1b[5m_registered', message: 'no\x1b[2J\r\n::error::pwn' }));
    expect(await runCli(['publish', '--commit', SHA], refused)).toBe(1);
    expect(refused.stderr).not.toMatch(ESC);
    expect(refused.stderr.split('\n').filter(Boolean)).toHaveLength(2);
  });

  it('media push prints a refusal without escapes', async () => {
    const root = await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n', 'docs/v.mp4': Buffer.alloc(64, 1) });
    const ctx = ctxFor(root, { ARKSAW_SITE: SITE, ARKSAW_TOKEN: 't' }, () => json(403, { error: 'forbidden', message: 'no\x1b]0;title\x07 \x1b[2J' }));
    expect(await runCli(['media', 'push', 'docs/v.mp4'], ctx)).toBe(1);
    expect(ctx.stderr).not.toMatch(ESC);
    expect(ctx.stderr).toContain('upload refused: 403 forbidden: no ]0;title   [2J');
  });

  it('filters everything a command prints, last, before the terminal', async () => {
    const root = await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n' });
    const ctx = ctxFor(root);
    expect(await runCli(['new', 'no\x1b[2Jwhere', 'X'], ctx)).toBe(1);
    expect(ctx.stderr).toContain('no [2Jwhere');
    expect(ctx.stdout + ctx.stderr).not.toMatch(ESC);
  });
});

describe('5. ARKSAW_TOKEN does not follow --site', () => {
  const OTHER = 'https://other.example';
  const project = () => makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n', 'docs/v.mp4': Buffer.alloc(64, 1) });

  it('publish and media push stop instead of sending it to another site', async () => {
    const root = await project();
    for (const argv of [
      ['--site', OTHER, 'publish', '--commit', SHA],
      ['--site', OTHER, 'media', 'push', 'docs/v.mp4'],
    ]) {
      for (const env of [{ ARKSAW_TOKEN: 'arksaw_cli_secret' }, { ARKSAW_TOKEN: 'arksaw_cli_secret', ARKSAW_SITE: SITE }]) {
        const ctx = ctxFor(root, env, () => json(202, { buildId: 'b' }));
        expect(await runCli(argv, ctx), argv.join(' ')).toBe(1);
        expect(ctx.calls, argv.join(' ')).toEqual([]);
        expect(ctx.stderr).toContain(`error: ARKSAW_TOKEN is not sent to ${OTHER}: it goes only to $ARKSAW_SITE`);
        expect(ctx.stderr).not.toContain('arksaw_cli_secret');
      }
    }
  });

  it('sends it to $ARKSAW_SITE, and --token to the site it is given with', async () => {
    const root = await project();
    const answer = (_url: URL, method: string) => (method === 'POST' ? json(202, { buildId: 'b' }) : json(200, { buildId: 'b', status: 'live', diagnostics: [] }));
    const env = ctxFor(root, { ARKSAW_TOKEN: 'arksaw_cli_env', ARKSAW_SITE: OTHER }, answer);
    expect(await runCli(['publish', '--commit', SHA], env)).toBe(0);
    expect(env.calls.map((c) => [new URL(c.url).origin, c.authorization])).toEqual([
      [OTHER, 'Bearer arksaw_cli_env'],
      [OTHER, 'Bearer arksaw_cli_env'],
    ]);
    const same = ctxFor(root, { ARKSAW_TOKEN: 'arksaw_cli_env', ARKSAW_SITE: `${OTHER}/` }, answer);
    expect(await runCli(['--site', OTHER, 'publish', '--commit', SHA], same)).toBe(0);
    const option = ctxFor(root, { ARKSAW_TOKEN: 'arksaw_cli_env' }, answer);
    expect(await runCli(['--site', OTHER, 'publish', '--commit', SHA, '--token', 'arksaw_cli_option'], option)).toBe(0);
    expect(new Set(option.calls.map((c) => c.authorization))).toEqual(new Set(['Bearer arksaw_cli_option']));
  });

  it('GitHub OIDC publishing is as before: the action names the site in $ARKSAW_SITE, which is the audience', async () => {
    const root = await project();
    const action = await readFile(path.join(repo, 'action.yml'), 'utf8');
    expect(action).not.toContain('--site');
    expect(action.match(/ARKSAW_SITE: \$\{\{ inputs\.site-url \}\}/g)).toHaveLength(2);
    const ctx = ctxFor(
      root,
      { ARKSAW_SITE: OTHER, GITHUB_ACTIONS: 'true', GITHUB_SHA: SHA, GITHUB_REF: 'refs/heads/main', ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.test/token?v=1', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request' },
      (url, method) => (url.origin === 'https://oidc.test' ? json(200, { value: 'jwt' }) : method === 'POST' ? json(202, { buildId: 'b' }) : json(200, { buildId: 'b', status: 'live', diagnostics: [] })),
    );
    expect(await runCli(['publish'], ctx)).toBe(0);
    expect(ctx.calls[0]!.url).toBe(`https://oidc.test/token?v=1&audience=${encodeURIComponent(OTHER)}`);
    expect(ctx.calls.slice(1).map((c) => [new URL(c.url).origin, c.authorization])).toEqual([
      [OTHER, 'Bearer jwt'],
      [OTHER, 'Bearer jwt'],
    ]);
  });
});

describe('6. the action and the workflows', () => {
  it('the action installs without install scripts, then builds by name', async () => {
    const action = await readFile(path.join(repo, 'action.yml'), 'utf8');
    const installs = action.split('\n').filter((l) => /^\s*npm (ci|install|i)\b/.test(l));
    expect(installs).toHaveLength(1);
    expect(installs[0]).toContain('npm ci --ignore-scripts');
    expect(action).toMatch(/npm ci --ignore-scripts[^\n]*\n\s+npm run build/);
  });

  it('pins every third-party action by commit, with its version beside it', async () => {
    for (const file of ['action.yml', '.github/workflows/ci.yml']) {
      const uses = (await readFile(path.join(repo, file), 'utf8')).split('\n').filter((l) => /^\s*(- )?uses:/.test(l) && !/uses: \.\//.test(l));
      expect(uses.length, file).toBeGreaterThan(0);
      for (const line of uses) expect(line, file).toMatch(/uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    }
  });

  it('the project workflow grants id-token: write only to the job that publishes, never on pull requests', () => {
    const text = docsWorkflow('1.2.3');
    const workflow = parse(text) as { permissions: unknown; jobs: Record<string, { if: string; permissions: Record<string, string>; steps: { uses: string; with?: Record<string, unknown> }[] }> };
    expect(workflow.permissions).toEqual({});
    expect(text.match(/id-token/g)).toHaveLength(2); // the permission and the comment above the job
    expect(Object.keys(workflow.jobs)).toEqual(['docs', 'publish']);
    const { docs, publish } = workflow.jobs;
    expect(docs!.permissions).toEqual({ contents: 'read' });
    expect(docs!.if).toContain("github.event_name == 'pull_request' ||");
    expect(docs!.steps.at(-1)).toEqual({ uses: 'Arksaw/arksaw-docs-kit@v1.2.3' });
    expect(publish!.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    expect(publish!.if).toContain("github.event_name != 'pull_request' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch)");
    expect(publish!.steps.at(-1)).toEqual({ uses: 'Arksaw/arksaw-docs-kit@v1.2.3', with: { publish: 'true' } });
  });
});
