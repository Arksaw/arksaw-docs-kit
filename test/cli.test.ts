import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { credentialsFile } from '../src/cli/api';
import type { Context } from '../src/cli/context';
import { runCli } from '../src/cli/main';
import { mediaPushCommand } from '../src/cli/media';
import { migrateMarkdown } from '../src/cli/migrate';
import { listFiles, startServe } from '../src/cli/preview';
import { fillTemplate, nextNumber } from '../src/cli/new';
import { FONT_FACES } from '../src/site/chrome';
import { compileProject } from '../src/index';
import { FakeSite } from './fake-site';
import { makeProject, MANIFEST, PNG, tempDir } from './helpers';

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

const SHA = 'a'.repeat(40);

let home: string;
beforeAll(async () => {
  home = await tempDir('docs-kit-home-');
  process.env.HOME = home;
});

const project = () =>
  makeProject({
    'arksaw.yaml': MANIFEST,
    'docs/index.md': '# Home\n\nWelcome to the demo docs, which are long enough for a summary line.\n\n- [Notes](notes/index.md)\n',
    'docs/notes/_section.yaml': 'title: Notes\nnav_order: 1\nschema: arksaw/research-note\n',
    'docs/notes/index.md': '# Notes\n\n::toc\n',
    'docs/notes/first.md': '---\nsummary: First.\n---\n# First\n\n## Question\n\nQ.\n\n## Recommendation\n\nR.\n\n![Pic](images/pic.png "A picture")\n',
    'docs/notes/images/pic.png': PNG,
    'docs/media/clip.mp4': Buffer.from('not really a video'),
    'updates/2026-11-30-hello.md': '# Hello\n\nFirst update.\n',
  });

describe('check', () => {
  it('passes a clean project and exits 0', async () => {
    const root = await project();
    const ctx = ctxFor(root);
    expect(await runCli(['check'], ctx)).toBe(0);
    expect(ctx.stdout).toBe('');
    expect(ctx.stderr).toContain('checked 3 pages and 1 update: 0 errors, 0 warnings');
  });

  it('prints file:line: severity code message and exits 1 on errors', async () => {
    const root = await project();
    await writeFile(path.join(root, 'docs/notes/first.md'), '---\nsummary: First.\n---\n# First\n\n[x](gone.md)\n');
    const ctx = ctxFor(root);
    expect(await runCli(['--dir', root, 'check'], ctxFor('/'))).toBe(1);
    expect(await runCli(['check'], ctx)).toBe(1);
    expect(ctx.stdout.split('\n')).toEqual([
      'docs/notes/first.md:6: error link.broken link gone.md points to no page',
      'docs/notes/first.md:6: error schema.heading.missing required heading "## Question" is missing',
      'docs/notes/first.md:6: error schema.heading.missing required heading "## Recommendation" is missing',
      '',
    ]);
  });

  it('flags files the bundle cannot carry', async () => {
    const root = await project();
    await writeFile(path.join(root, 'docs/huge.bin'), Buffer.alloc(26 * 1024 * 1024));
    const ctx = ctxFor(root);
    expect(await runCli(['check'], ctx)).toBe(1);
    expect(ctx.stdout).toContain('docs/huge.bin: error bundle.file_too_large');
  });

  it('fails clearly without a manifest', async () => {
    const root = await tempDir();
    const ctx = ctxFor(root);
    expect(await runCli(['check'], ctx)).toBe(1);
    expect(ctx.stderr).toContain('no arksaw.yaml');
  });
});

describe('build and serve', () => {
  it('writes a complete static site', async () => {
    const root = await project();
    const out = path.join(root, '_site');
    const ctx = ctxFor(root);
    expect(await runCli(['build'], ctx)).toBe(0);
    const files = await listFiles(out);
    const sha = createHash('sha256').update(PNG).digest('hex');
    expect(files).toEqual([
      '.arksaw-docs-site',
      ...FONT_FACES.map((f) => `_assets/fonts/${f.file}`).sort(),
      '_assets/site.css',
      '_assets/site.js',
      `_media/${sha}.png`,
      'index.html',
      'notes/first.html',
      'notes/index.html',
      'updates/hello.html',
      'updates/index.html',
    ]);
    const first = await readFile(path.join(out, 'notes/first.html'), 'utf8');
    expect(first).toContain(`<img class="ak-image" src="../_media/${sha}.png" alt="Pic"`);
    expect(first).toContain('<div class="ak-content"'.slice(0, 0));
    expect(first).toContain('<article class="ak-content">');
    expect(first).toContain('rel="prev"><span class="aside">previous</span> Notes</a>');
    // The contents tree, as on the site: a section is open only on the pages inside it.
    expect(first).toContain('<details open>\n<summary><a href="index.html">Notes</a></summary>');
    const home = await readFile(path.join(out, 'index.html'), 'utf8');
    expect(home).toContain('<details>\n<summary><a href="notes/index.html">Notes</a></summary>');
    expect(home).not.toContain('<details open>');
    // The site's typeface is served from the preview itself.
    const css = await readFile(path.join(out, '_assets/site.css'), 'utf8');
    expect(css).toContain('url(fonts/ibm-plex-mono-latin-400-normal.woff2)');
    expect(await runCli(['build', '--out', '.'], ctxFor(root))).toBe(1);
  });

  it('serves pages, media with ranges, and pushes reloads', async () => {
    const root = await project();
    await writeFile(path.join(root, 'docs/notes/first.md'), '---\nsummary: First.\n---\n# First\n\n## Question\n\n## Recommendation\n\n::video{src="../media/clip.mp4"}\n');
    await writeFile(
      path.join(root, 'docs/notes/second.md'),
      `---\nsummary: Second.\n---\n# Second\n\n## Question\n\n## Recommendation\n\n::video{src="remote.mp4" caption="Remote"}\n`,
    );
    await writeFile(path.join(root, 'docs/notes/remote.mp4.ref'), `asset: 7c1e4b0a-0000-4000-8000-000000000000\nsha256: ${'cd'.repeat(32)}\nbytes: 10\nkind: video\nfilename: remote.mp4\n`);
    const ctx = ctxFor(root);
    const handle = await startServe(ctx, root, { port: 0, watch: false });
    try {
      const page = await (await fetch(`${handle.url}notes/first`)).text();
      expect(page).toContain('<script>(function(){var s=new EventSource("/__reload")');
      const src = /<video[^>]* src="([^"]+)"/.exec(page)![1]!;
      const ranged = await fetch(new URL(src, `${handle.url}notes/first`), { headers: { Range: 'bytes=4-9' } });
      expect(ranged.status).toBe(206);
      expect(await ranged.text()).toBe('really');
      const second = await (await fetch(`${handle.url}notes/second.html`)).text();
      const poster = /<video[^>]* poster="([^"]+)"/.exec(second)![1]!;
      expect(second).not.toMatch(/<video[^>]* src=/);
      expect(await (await fetch(new URL(poster, `${handle.url}notes/second.html`))).text()).toContain('stored on projects.arksaw.com');
      expect((await fetch(`${handle.url}../../etc/passwd`)).status).toBe(404);

      const events = await fetch(`${handle.url}__reload`);
      const reader = events.body!.getReader();
      await reader.read(); // ": connected"
      await handle.rebuild();
      const { value } = await reader.read();
      expect(new TextDecoder().decode(value)).toContain('data: reload');
      await reader.cancel();
    } finally {
      await handle.close();
    }
  });
});

describe('serve on a taken port', () => {
  it('says the port is in use and names --port', async () => {
    const root = await project();
    const first = await startServe(ctxFor(root), root, { port: 0, watch: false });
    try {
      const port = Number(new URL(first.url).port);
      await expect(startServe(ctxFor(root), root, { port, watch: false })).rejects.toThrow(`port ${port} on 127.0.0.1 is already in use`);
      await expect(startServe(ctxFor(root), root, { port, watch: false })).rejects.toThrow(`serve --port ${port + 1}`);
    } finally {
      await first.close();
    }
  });
});

describe('new', () => {
  it('fills file templates and finds the next number', () => {
    expect(nextNumber('ft-{n:3}-{slug}.md', ['ft-001-a.md', 'ft-012-b.md', 'template.md'])).toBe(13);
    expect(fillTemplate('FT-{n:3}: {title}', { title: 'Hover', slug: 'hover', date: '2026-01-01', n: 7 })).toBe('FT-007: Hover');
  });

  it('scaffolds a page that follows the section schema', async () => {
    const root = await project();
    await writeFile(path.join(root, 'docs/notes/_section.yaml'), 'title: Tests\nschema: arksaw/flight-test\n');
    await writeFile(path.join(root, 'docs/notes/ft-004-old.md'), '# x\n');
    const ctx = ctxFor(root);
    expect(await runCli(['new', 'notes', 'Trainer handover'], ctx)).toBe(0);
    expect(ctx.stdout.trim()).toBe(path.join('docs', 'notes', 'ft-005-trainer-handover.md'));
    const text = await readFile(path.join(root, 'docs/notes/ft-005-trainer-handover.md'), 'utf8');
    expect(text).toMatch(/^---\nsummary: ""\nnav_order: 5\nstatus: planned\n---\n\n# FT-005: Trainer handover\n\n## Objective\n\nWhat we want to do/);
    expect(text).not.toContain('## Open questions');
    expect(ctx.stderr).toContain('fill in the front matter: summary');
    expect(ctx.stderr).toContain('"## Open questions"');
    // The only remaining problem is the summary the author has to write.
    const build = await compileProject(root);
    expect(build.diagnostics.filter((d) => d.file.endsWith('ft-005-trainer-handover.md')).map((d) => d.code)).toEqual(['schema.field.missing']);
    expect(await runCli(['new', 'nowhere', 'X'], ctxFor(root))).toBe(1);
  });
});

describe('migrate', () => {
  const old = `<!-- nav_order: 3 -->
<!-- summary: A page
     over two lines. -->
# Title

<!-- toc -->

Text with an <!-- inline note --> comment.

<video controls src="media/a.mp4"></video>

*The "caption" here.*

<!-- a note to self -->

\`\`\`markdown
<!-- nav_order: N -->
<!-- toc -->
\`\`\`

<details><summary>More</summary>

Hidden.

</details>
`;

  it('converts comment metadata, toc, video and comments, and leaves code alone', () => {
    const result = migrateMarkdown(old, 'docs/x.md');
    expect(result.text).toBe(`---
nav_order: 3
summary: A page over two lines.
---

# Title

::toc

Text with an comment.

::video{src="media/a.mp4" caption="The \\"caption\\" here."}

\`\`\`markdown
<!-- nav_order: N -->
<!-- toc -->
\`\`\`

<details><summary>More</summary>

Hidden.

</details>
`);
    expect(result.manual.map((m) => `${m.line} ${m.message.split(':')[0]}`)).toEqual(['21 raw HTML block needs a manual rewrite (it would show as text)', '25 raw HTML block needs a manual rewrite (it would show as text)']);
    expect(migrateMarkdown(result.text, 'docs/x.md').text).toBe(result.text);
  });

  it('merges into existing front matter', () => {
    const result = migrateMarkdown('---\ntitle_note: keep\n---\n<!-- nav_order: 2 -->\n# T\n', 'x.md');
    expect(result.text).toBe('---\ntitle_note: keep\nnav_order: 2\n---\n\n# T\n');
  });

  it('runs over a tree', async () => {
    const root = await makeProject({
      'arksaw.yaml': MANIFEST,
      'docs/index.md': '<!-- nav_order: 0 -->\n# Home\n',
      'docs/s/_section.yaml': 'title: Apps: and more # comment\nnav_order: 2\n',
      'docs/s/index.md': '# S\n\n<!-- toc -->\n',
    });
    const ctx = ctxFor(root);
    expect(await runCli(['migrate'], ctx)).toBe(0);
    expect(await readFile(path.join(root, 'docs/s/_section.yaml'), 'utf8')).toBe('title: "Apps: and more"\nnav_order: 2\n');
    expect(await readFile(path.join(root, 'docs/s/index.md'), 'utf8')).toBe('# S\n\n::toc\n');
    expect(await runCli(['check'], ctxFor(root))).toBe(0);
  });
});

describe('network commands against a fake site', () => {
  let site: FakeSite;
  beforeAll(async () => {
    site = new FakeSite();
    await site.start();
  });
  afterAll(async () => {
    await site.stop();
  });
  beforeEach(async () => {
    await writeFile(credentialsFile(), '{}').catch(() => {});
  });

  it('logs in with the device flow and stores the token privately', async () => {
    const ctx = ctxFor(home, { ARKSAW_SITE: site.url });
    expect(await runCli(['login'], ctx)).toBe(0);
    expect(ctx.stderr).toContain('ABCD-EFGH');
    expect(ctx.stderr).toContain(`${site.url}/admin/cli?code=ABCD-EFGH`);
    const creds = JSON.parse(await readFile(credentialsFile(), 'utf8')) as Record<string, { access_token: string; expires_at: string }>;
    expect(creds[site.url]!.access_token).toMatch(/^arksaw_cli_/);
    expect(Date.parse(creds[site.url]!.expires_at)).toBeGreaterThan(Date.now() + 23 * 3600 * 1000);
    expect((await stat(credentialsFile())).mode & 0o777).toBe(0o600);
    expect(await runCli(['logout'], ctx)).toBe(0);
    expect(JSON.parse(await readFile(credentialsFile(), 'utf8'))).toEqual({});
  });

  it('reports a denied login', async () => {
    const original = site.devices.set.bind(site.devices);
    site.devices.set = (k, v) => original(k, { ...v, approve: false });
    try {
      const ctx = ctxFor(home);
      expect(await runCli(['--site', site.url, 'login'], ctx)).toBe(1);
      expect(ctx.stderr).toContain('the login was denied');
    } finally {
      site.devices.set = original;
    }
  });

  it('publishes with a stored login, waits for the build and reports it live', async () => {
    const root = await project();
    expect(await runCli(['login'], ctxFor(home, { ARKSAW_SITE: site.url }))).toBe(0);
    const ctx = ctxFor(root, { ARKSAW_SITE: site.url });
    expect(await runCli(['publish', '--commit', SHA], ctx)).toBe(0);
    expect(ctx.stderr).toContain('token from login');
    expect(ctx.stderr).toMatch(/compiling\n {2}processing media\nlive: http/);
    const build = [...site.builds.values()].at(-1)!;
    expect(build.commit).toBe(SHA);
    expect(build.files).toEqual([
      'arksaw.yaml',
      'docs/index.md',
      'docs/media/clip.mp4',
      'docs/notes/_section.yaml',
      'docs/notes/first.md',
      'docs/notes/images/pic.png',
      'docs/notes/index.md',
      'updates/2026-11-30-hello.md',
    ]);
    expect(build.diagnostics).toEqual([]);
  });

  it('leaves draft pages and updates out of the bundle', async () => {
    const root = await project();
    await writeFile(path.join(root, 'docs/notes/secret.md'), '---\nsummary: Not ready.\ndraft: true\n---\n# Secret\n\n## Question\n\n## Recommendation\n');
    await writeFile(path.join(root, 'docs/notes/not-a-draft.md'), '---\nsummary: Says draft only in its text.\n---\n# Ready\n\n## Question\n\ndraft: true\n\n## Recommendation\n');
    await writeFile(path.join(root, 'updates/2026-12-01-soon.md'), '---\ndraft: true\n---\n# Soon\n\nNot yet.\n');
    expect(await runCli(['login'], ctxFor(home, { ARKSAW_SITE: site.url }))).toBe(0);
    const ctx = ctxFor(root, { ARKSAW_SITE: site.url });
    expect(await runCli(['publish', '--commit', SHA], ctx)).toBe(0);
    const build = [...site.builds.values()].at(-1)!;
    expect(build.files).toContain('docs/notes/not-a-draft.md');
    expect(build.files).not.toContain('docs/notes/secret.md');
    expect(build.files).not.toContain('updates/2026-12-01-soon.md');
    expect(build.diagnostics).toEqual([]);
  });

  it('leaves pointed-to originals out of the bundle', async () => {
    const root = await project();
    await writeFile(path.join(root, 'docs/media/clip.mp4.ref'), `asset: 7c1e4b0a-0000-4000-8000-000000000000\nsha256: ${'cd'.repeat(32)}\nbytes: 10\nkind: video\nfilename: clip.mp4\n`);
    const ctx = ctxFor(root, { ARKSAW_SITE: site.url, ARKSAW_TOKEN: [...site.cliTokens][0]! });
    expect(await runCli(['--site', site.url, 'publish', '--commit', SHA], ctx)).toBe(0);
    const files = [...site.builds.values()].at(-1)!.files;
    expect(files).toContain('docs/media/clip.mp4.ref');
    expect(files).not.toContain('docs/media/clip.mp4');
  });

  it('uses a GitHub Actions OIDC token with the site as audience', async () => {
    const root = await project();
    const ctx = ctxFor(root, {
      ARKSAW_SITE: site.url,
      GITHUB_ACTIONS: 'true',
      GITHUB_SHA: 'b'.repeat(40),
      GITHUB_REF: 'refs/heads/main',
      ACTIONS_ID_TOKEN_REQUEST_URL: `${site.url}/github-oidc?api-version=2.0`,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'gh-request-token',
    });
    expect(await runCli(['publish'], ctx)).toBe(0);
    expect(site.oidcAudiences.at(-1)).toBe(site.url);
    expect(site.publishes.at(-1)).toEqual({ auth: site.oidcToken, commit: 'b'.repeat(40), ref: 'refs/heads/main' });
  });

  it('explains the missing id-token permission in Actions', async () => {
    const root = await project();
    const ctx = ctxFor(root, { ARKSAW_SITE: site.url, GITHUB_ACTIONS: 'true', GITHUB_SHA: 'b'.repeat(40) });
    expect(await runCli(['publish'], ctx)).toBe(1);
    expect(ctx.stderr).toContain('id-token: write');
  });

  it('refuses to publish when check finds errors', async () => {
    const root = await project();
    await writeFile(path.join(root, 'docs/index.md'), '# Home\n\n[x](nope.md)\n');
    const before = site.publishes.length;
    const ctx = ctxFor(root, { ARKSAW_SITE: site.url, ARKSAW_TOKEN: 'whatever' });
    expect(await runCli(['publish', '--commit', SHA], ctx)).toBe(1);
    expect(ctx.stderr).toContain('not publishing: 1 error');
    expect(site.publishes.length).toBe(before);
  });

  it('reports rejected publishes and failed builds', async () => {
    const root = await project();
    const ctx = ctxFor(root, { ARKSAW_SITE: site.url, ARKSAW_TOKEN: 'bad-token' });
    expect(await runCli(['publish', '--commit', SHA], ctx)).toBe(1);
    expect(ctx.stderr).toContain('publish rejected: 401 unauthenticated');

    site.registeredSlug = 'other';
    const ctx2 = ctxFor(root, { ARKSAW_SITE: site.url, ARKSAW_TOKEN: [...site.cliTokens][0]! });
    expect(await runCli(['publish', '--commit', SHA], ctx2)).toBe(1);
    expect(ctx2.stderr).toContain('403 slug_mismatch');
    site.registeredSlug = 'demo-project';
  });

  it('pushes media in chunks, resumes after an interruption, writes the pointer and ignores the original', async () => {
    const root = await project();
    execFileSync('git', ['init', '-q'], { cwd: root });
    const token = [...site.cliTokens][0]!;
    const video = path.join(root, 'docs/media/flight.mp4');
    const data = Buffer.alloc(5500);
    for (let i = 0; i < data.length; i++) data[i] = (i * 7) % 251;
    await writeFile(video, data);
    site.failPatches = new Set([3]);
    site.patchCalls = 0;

    const first = ctxFor(root, { ARKSAW_SITE: site.url, ARKSAW_TOKEN: token });
    await expect(mediaPushCommand(first, root, site.url, 'docs/media/flight.mp4', { retries: 0 })).rejects.toThrow(/run the same command again to resume/);

    const second = ctxFor(root, { ARKSAW_SITE: site.url, ARKSAW_TOKEN: token });
    expect(await runCli(['--site', site.url, 'media', 'push', 'docs/media/flight.mp4'], second)).toBe(0);
    expect(second.stderr).toContain('resuming upload at');
    expect(second.stderr).toContain('uploading 100%');
    const upload = [...site.uploads.values()].find((u) => u.filename === 'flight.mp4')!;
    expect(upload.data.equals(data)).toBe(true);
    expect(upload.project).toBe('demo-project');

    const pointer = await readFile(`${video}.ref`, 'utf8');
    const sha = createHash('sha256').update(data).digest('hex');
    expect(pointer).toBe(`asset: ${site.assetsBySha.get(sha)}\nsha256: "${sha}"\nbytes: 5500\nkind: video\nfilename: flight.mp4\n`);
    expect(await readFile(path.join(root, '.gitignore'), 'utf8')).toBe('/docs/media/flight.mp4\n');
    execFileSync('git', ['check-ignore', '-q', 'docs/media/flight.mp4'], { cwd: root });

    // Pushing again finds the asset by sha256 and leaves .gitignore alone.
    const third = ctxFor(root, { ARKSAW_SITE: site.url, ARKSAW_TOKEN: token });
    expect(await runCli(['--site', site.url, 'media', 'push', 'docs/media/flight.mp4'], third)).toBe(0);
    expect(third.stderr).toContain('the site already has this file');
    expect(await readFile(path.join(root, '.gitignore'), 'utf8')).toBe('/docs/media/flight.mp4\n');

    // The page can reference the plain path now, and the bundle leaves the original out.
    await writeFile(path.join(root, 'docs/notes/index.md'), '# Notes\n\n::toc\n\n::video{src="../media/flight.mp4"}\n');
    const build = await compileProject(root);
    expect(build.assets.find((a) => a.sourcePath === 'docs/media/flight.mp4')).toMatchObject({ inBundle: false, sha256: sha, kind: 'video' });
  });

  it('rejects unsupported media and refuses plain http to remote hosts', async () => {
    const root = await project();
    await writeFile(path.join(root, 'docs/notes.pdf'), 'x');
    const ctx = ctxFor(root, { ARKSAW_SITE: site.url, ARKSAW_TOKEN: 't' });
    expect(await runCli(['--site', site.url, 'media', 'push', 'docs/notes.pdf'], ctx)).toBe(1);
    expect(ctx.stderr).toContain('not a supported image or video');
    const ctx2 = ctxFor(root);
    expect(await runCli(['--site', 'http://example.com', 'login'], ctx2)).toBe(1);
    expect(ctx2.stderr).toContain('refusing to send credentials over plain http');
  });
});
