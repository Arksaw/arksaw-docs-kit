// Smoke tests against the built package in dist/, the way consumers load it.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeProject, MANIFEST } from './helpers';

const repo = path.resolve(__dirname, '..');
const node = (args: string[], cwd = repo) => execFileSync(process.execPath, args, { cwd, encoding: 'utf8' });

beforeAll(() => {
  execFileSync('npx', ['tsup', '--silent'], { cwd: repo, stdio: 'pipe' });
}, 120_000);

describe('built package', () => {
  it('loads with require() and no ESM anywhere in its dependency graph', () => {
    // --no-experimental-require-module makes require() of an ES module fail, as it does under
    // jest/ts-jest in a CommonJS NestJS app; the package and every dependency it loads must be CJS.
    const out = node([
      '--no-experimental-require-module',
      '-e',
      `const kit = require('@arksaw/docs-kit');
       const keys = Object.keys(kit).sort().join(',');
       if (typeof kit.compileProject !== 'function' || typeof kit.renderHtml !== 'function') throw new Error('missing exports');
       if (!kit.contentCss.includes('.ak-content') || kit.FORMAT_VERSION !== 2) throw new Error('bad constants');
       console.log(keys);`,
    ]);
    expect(out.trim()).toBe('FORMAT_VERSION,assetSlug,clientAssets,compileProject,contentCss,renderHtml,sanitizeSvg');
  });

  it('compiles a project through require()', async () => {
    const root = await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n\nHello.\n' });
    const out = node([
      '--no-experimental-require-module',
      '-e',
      `require('@arksaw/docs-kit').compileProject(${JSON.stringify(root)}).then((b) => console.log(JSON.stringify([b.ok, b.order, b.pages[0].html])));`,
    ]);
    expect(JSON.parse(out)).toEqual([true, [''], '<h1>Home</h1>\n<p>Hello.</p>\n']);
  });

  it('compiles inside a worker_threads worker, as the site runs it with a timeout', async () => {
    const root = await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n\n```python\nx = 1\n```\n' });
    const out = node([
      '--no-experimental-require-module',
      '-e',
      `const { Worker } = require('node:worker_threads');
       const w = new Worker(\`const { parentPort, workerData } = require('node:worker_threads');
         require('@arksaw/docs-kit').compileProject(workerData).then((b) => parentPort.postMessage(JSON.parse(JSON.stringify(b))));\`,
         { eval: true, workerData: ${JSON.stringify(root)} });
       const timer = setTimeout(() => { w.terminate(); console.log('timeout'); }, 20000);
       w.on('message', (b) => { clearTimeout(timer); console.log(JSON.stringify([b.ok, b.order, b.pages[0].html.includes('ak-hl-')])); w.terminate(); });
       w.on('error', (e) => { clearTimeout(timer); console.log('error ' + e.message); });`,
    ]);
    expect(JSON.parse(out)).toEqual([true, [''], true]);
  });

  it('loads with import', () => {
    const out = node(['--input-type=module', '-e', `import { compileProject, FORMAT_VERSION } from '@arksaw/docs-kit'; console.log(typeof compileProject, FORMAT_VERSION);`]);
    expect(out.trim()).toBe('function 2');
  });

  it('points clientAssets at the built Mermaid script from both formats', () => {
    const cjs = node(['-e', `const k = require('@arksaw/docs-kit'); console.log(k.clientAssets.mermaid)`]).trim();
    const esm = node(['--input-type=module', '-e', `import { clientAssets } from '@arksaw/docs-kit'; console.log(clientAssets.mermaid)`]).trim();
    expect(cjs).toBe(path.join(repo, 'dist/browser/mermaid.js'));
    expect(esm).toBe(cjs);
    expect(existsSync(cjs)).toBe(true);
    // The package export a bundling consumer can resolve instead.
    expect(node(['-e', `console.log(require.resolve('@arksaw/docs-kit/mermaid.js'))`]).trim()).toBe(cjs);
  });

  it('ships licence notices for everything bundled into the Mermaid script', () => {
    const script = readFileSync(path.join(repo, 'dist/browser/mermaid.js'), 'utf8');
    expect(script.startsWith('/*! @arksaw/docs-kit')).toBe(true);
    expect(script.slice(0, 300)).toContain('THIRD_PARTY_NOTICES.txt');
    const notices = readFileSync(path.join(repo, 'dist/browser/THIRD_PARTY_NOTICES.txt'), 'utf8');
    for (const name of ['mermaid', 'katex', 'cytoscape', 'd3-sankey', 'chevrotain', 'dompurify', 'elkjs', 'khroma', 'dagre-d3-es']) {
      expect(notices, name).toMatch(new RegExp(`^${name} \\d`, 'm'));
    }
    expect(notices).toContain('used under EPL-2.0');
    expect(notices).not.toMatch(/^License: see/m);
  });

  it('ships type declarations for both formats', () => {
    for (const f of ['dist/index.d.ts', 'dist/index.d.mts', 'dist/index.cjs', 'dist/index.mjs', 'dist/cli.cjs', 'dist/browser/mermaid.js']) {
      expect(existsSync(path.join(repo, f))).toBe(true);
    }
  });

  it('packs the skills into the published package', () => {
    const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: repo, encoding: 'utf8' });
    const files = (JSON.parse(out) as { files: { path: string }[] }[])[0]!.files.map((f) => f.path).sort();
    for (const name of ['ci', 'media', 'read', 'review', 'setup', 'update', 'write']) {
      expect(files).toContain(`skills/arksaw-docs-${name}/SKILL.md`);
    }
    expect(files).toEqual(expect.arrayContaining(['action.yml', 'dist/cli.cjs', 'dist/index.cjs', 'dist/browser/mermaid.js', 'dist/browser/THIRD_PARTY_NOTICES.txt', 'dist/client.cjs', 'dist/client.mjs', 'dist/client.d.ts', 'dist/client.d.mts', 'package.json']));
    expect(files.some((f) => f.startsWith('src/') || f.startsWith('test/'))).toBe(false);
  });

  it('the built CLI finds the shipped skills', async () => {
    const root = await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n' });
    node([path.join(repo, 'dist/cli.cjs'), 'skills', 'install'], root);
    expect(existsSync(path.join(root, '.claude/skills/arksaw-docs-write/SKILL.md'))).toBe(true);
    expect(node([path.join(repo, 'dist/cli.cjs'), 'skills', 'list'], root)).toMatch(/arksaw-docs-write\s+current/);
  });

  it('loads @arksaw/docs-kit/client with require() and import, with declarations', () => {
    const names = 'ApiError,InvalidRequestError,apiUrl,createClient,isReadCommand,normaliseSite,readCommands,runReadCommand';
    const cjs = node(['--no-experimental-require-module', '-e', `console.log(Object.keys(require('@arksaw/docs-kit/client')).sort().join(','))`]);
    expect(cjs.trim()).toBe(names);
    const esm = node(['--input-type=module', '-e', `import * as c from '@arksaw/docs-kit/client'; console.log(Object.keys(c).sort().join(','), c.isReadCommand(['docs', 'ls', 'x']))`]);
    expect(esm.trim()).toBe(`${names} true`);
    for (const f of ['dist/client.d.ts', 'dist/client.d.mts', 'dist/client.cjs', 'dist/client.mjs']) expect(existsSync(path.join(repo, f))).toBe(true);
    // The client is self-contained: it imports nothing, so a browser bundler needs no Node shims.
    for (const f of ['dist/client.cjs', 'dist/client.mjs']) {
      expect(readFileSync(path.join(repo, f), 'utf8')).not.toMatch(/\brequire\(|^\s*import\b|\bimport\(|^\s*export .* from|\bprocess\.|__dirname|import\.meta/m);
    }
    expect(readdirSync(path.join(repo, 'dist')).filter((f) => f.startsWith('chunk-'))).toEqual([]);
  });

  it('the built client bundles for a browser with no import at all', async () => {
    for (const f of ['dist/client.mjs', 'dist/client.cjs']) {
      const imports: string[] = [];
      const result = await build({
        entryPoints: [path.join(repo, f)],
        bundle: true,
        platform: 'browser',
        format: 'esm',
        minify: true,
        write: false,
        logLevel: 'silent',
        plugins: [
          {
            name: 'no-imports',
            setup(b) {
              b.onResolve({ filter: /.*/ }, (args) => {
                if (args.kind === 'entry-point') return undefined;
                imports.push(args.path);
                return { errors: [{ text: `${f} imports ${args.path}` }] };
              });
            },
          },
        ],
      });
      expect(imports, f).toEqual([]);
      expect(result.errors, f).toEqual([]);
      const code = result.outputFiles[0]!.text;
      expect(code, f).not.toMatch(/\bprocess\.|\brequire\(|__dirname/);
      if (f.endsWith('.mjs')) console.log(`built client, browser bundle: ${Buffer.byteLength(code)} bytes minified, ${gzipSync(code).length} gzipped`);
    }
  });

  it('runs the bin', async () => {
    const root = await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n' });
    expect(node([path.join(repo, 'dist/cli.cjs'), '--version']).trim()).toMatch(/^\d+\.\d+\.\d+/);
    expect(() => node([path.join(repo, 'dist/cli.cjs'), 'check'], root)).not.toThrow();
  });
});
