// Optional acceptance run on Marionette's real docs. Skips unless the marionette_fpv repo sits
// next to this one. Never writes into that repo: the docs are copied to a temporary folder.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Context } from '../src/cli/context';
import { runCli } from '../src/cli/main';
import { listFiles } from '../src/cli/preview';
import { compileProject } from '../src/index';
import { tempDir } from './helpers';

const marionette = path.resolve(__dirname, '../../marionette_fpv');
const available = existsSync(path.join(marionette, 'docs/index.md'));

function hasPythonBuilder(): boolean {
  try {
    execFileSync('python3', ['-c', 'import markdown_it'], { stdio: 'ignore' });
    return existsSync(path.join(marionette, 'tools/build_docs.py'));
  } catch {
    return false;
  }
}

function quietCtx(cwd: string): Context & { stdout: string } {
  const ctx = {
    cwd,
    env: {},
    stdout: '',
    out: (t: string) => {
      ctx.stdout += t;
    },
    err: () => {},
    tty: false,
    fetch: globalThis.fetch.bind(globalThis),
    sleep: async () => {},
  };
  return ctx;
}

describe.skipIf(!available)('Marionette docs (optional, local)', () => {
  it('migrates, checks clean, builds completely and orders pages like the Python builder', async () => {
    const root = await tempDir('marionette-');
    await cp(path.join(marionette, 'docs'), path.join(root, 'docs'), { recursive: true });
    await writeFile(
      path.join(root, 'arksaw.yaml'),
      'arksaw: 1\nproject:\n  slug: marionette-fpv\n  name: Marionette\n  description: Offboard navigation for a stock FPV whoop.\n  started: 2026-11-22\n  tags: [fpv, robotics]\n',
    );

    const migrate = quietCtx(root);
    expect(await runCli(['migrate'], migrate)).toBe(0);
    expect(migrate.stdout).not.toContain('manual');
    const again = quietCtx(root);
    await runCli(['migrate'], again);
    expect(again.stdout).toBe(''); // idempotent

    const check = quietCtx(root);
    const code = await runCli(['check'], check);
    expect(check.stdout).toBe('');
    expect(code).toBe(0);

    const build = await compileProject(root);
    const out = path.join(root, '_site');
    expect(await runCli(['build'], quietCtx(root))).toBe(0);
    const files = await listFiles(out);
    const pages = files.filter((f) => f.endsWith('.html'));
    expect(pages.length).toBe(build.pages.length);
    // Every image and the video, and every diagram inlined.
    // Every asset is used somewhere, and at least one use gives it a caption.
    for (const a of build.assets) {
      expect(a.usages.length, a.sourcePath).toBeGreaterThan(0);
      expect(a.usages.some((u) => u.caption.trim() !== ''), `${a.sourcePath} has no captioned use`).toBe(true);
    }
    const videos = build.assets.filter((a) => a.kind === 'video');
    expect(videos.length).toBeGreaterThanOrEqual(1);
    expect(files.filter((f) => f.startsWith('_media/')).length).toBe(build.assets.length);
    const svgRefs = new Set<string>();
    for (const p of build.pages) {
      const md = await readFile(path.join(root, p.sourcePath), 'utf8');
      for (const m of md.matchAll(/!\[[^\]]*\]\(([^)\s]+\.svg)/g)) svgRefs.add(`${p.sourcePath} ${m[1]}`);
    }
    const inlined = build.pages.reduce((n, p) => n + (p.html.match(/<figure class="ak-figure ak-diagram"><svg /g) ?? []).length, 0);
    expect(inlined).toBe(svgRefs.size);
    for (const p of build.pages) {
      // Outside code blocks (whose templates may still show the old syntax), nothing old remains.
      const prose = p.html.replace(/<pre>[\s\S]*?<\/pre>/g, '');
      expect(prose).not.toContain('&lt;!--');
      expect(prose).not.toContain('&lt;video');
    }

    if (hasPythonBuilder()) {
      // Same reading order, titles, summaries and heading ids as the Python builder.
      const pyOut = await tempDir('marionette-py-');
      const original = await tempDir('marionette-src-');
      await cp(path.join(marionette, 'docs'), original, { recursive: true });
      execFileSync('python3', [path.join(marionette, 'tools/build_docs.py'), '--src', original, '--out', pyOut], { stdio: 'pipe' });
      const py = JSON.parse(await readFile(path.join(pyOut, 'search.json'), 'utf8')) as {
        pages: { url: string; title: string; summary: string; headings: { id: string; text: string; level: number }[] }[];
      };
      const url = (sourcePath: string) => sourcePath.replace(/^docs\//, '').replace(/\.md$/, '.html');
      const ours = build.order.map((p) => build.pages.find((x) => x.path === p)!);
      expect(ours.map((p) => url(p.sourcePath))).toEqual(py.pages.map((p) => p.url));
      ours.forEach((page, i) => {
        const theirs = py.pages[i]!;
        if (theirs.url !== 'index.html') expect(page.title).toBe(theirs.title);
        expect(page.summary).toBe(theirs.summary);
        expect(page.headings).toEqual(theirs.headings.map((h) => ({ level: h.level, id: h.id, text: h.text })));
      });
    }
  }, 120_000);
});
