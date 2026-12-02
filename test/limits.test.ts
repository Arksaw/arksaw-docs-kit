// Small hostile inputs must not make a compile slow or large: each runs under a time bound and,
// where output could explode, a size bound. Inputs from the security review of format 2.

import { describe, expect, it } from 'vitest';
import { inlineSvg } from '../src/compiler/svg';
import { compileProject } from '../src/index';
import { Diagnostics, MAX_DIAGNOSTICS, MAX_TRUNCATED_SUMMARIES } from '../src/util';
import type { Build } from '../src/types';
import { makeProject, MANIFEST } from './helpers';

const compile = async (files: Record<string, string>) => compileProject(await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n', ...files }));
const codes = (b: Build) => [...new Set(b.diagnostics.map((d) => d.code))].sort();
const html = (b: Build, path = 'api') => b.pages.find((p) => p.path === path)?.html ?? '';

async function timed<T>(limitMs: number, work: () => Promise<T> | T): Promise<T> {
  const started = performance.now();
  const result = await work();
  const ms = performance.now() - started;
  expect(ms, `took ${Math.round(ms)} ms`).toBeLessThan(limitMs);
  return result;
}

const api = (spec: string, directives = 1) => ({
  'docs/api.md': `# API\n\n${'::openapi{src="spec.yaml"}\n\n'.repeat(directives)}`,
  'docs/spec.yaml': spec,
});

describe('compile limits', () => {
  it('a oneOf of self-references through a non-component pointer', async () => {
    for (const n of [20, 30, 60]) {
      const refs = Array.from({ length: n }, () => '{$ref: "#/x-s/a"}').join(', ');
      const spec = `openapi: 3.1.0\ninfo: {title: T, version: "1"}\nx-s:\n  a: {oneOf: [${refs}]}\npaths:\n  /a:\n    get:\n      responses:\n        "200":\n          description: ok\n          content:\n            application/json:\n              schema: {$ref: "#/x-s/a"}\n`;
      const b = await timed(3000, () => compile(api(spec)));
      expect(html(b).length, `n=${n}`).toBeLessThan(6_000_000);
    }
  });

  it('thousands of operations sharing one schema with a long description', async () => {
    const description = 'word '.repeat(40_000);
    let spec = `openapi: 3.1.0\ninfo: {title: T, version: "1"}\ncomponents:\n  schemas:\n    S:\n      type: object\n      description: "${description}"\n      properties: {a: {type: string, description: "${description.slice(0, 2000)}"}}\npaths:\n`;
    for (let i = 0; i < 3000; i++) spec += `  /p${i}:\n    get:\n      responses: {"200": {description: ok, content: {application/json: {schema: {$ref: "#/components/schemas/S"}}}}}\n`;
    const b = await timed(8000, () => compile(api(spec)));
    expect(html(b).length).toBeLessThan(12_000_000);
    expect(codes(b)).toContain('openapi.truncated');
  });

  it('many ::openapi directives on one page', async () => {
    const spec = `openapi: 3.1.0\ninfo: {title: T, version: "1"}\npaths:\n  /a:\n    get: {summary: A, responses: {"200": {description: ok}}}\n`;
    const b = await timed(4000, () => compile(api(spec, 3000)));
    expect(codes(b)).toContain('openapi.too_many');
    expect(html(b).length).toBeLessThan(2_000_000);
  });

  it('a Mermaid source of trailing spaces', async () => {
    const src = `flowchart LR\n${' '.repeat(200_000)}x`;
    await timed(1500, () => compile({ 'docs/a.md': `# A\n\n![d](d.mmd)\n\n\`\`\`mermaid {id="f" alt="f"}\n${src}\n\`\`\`\n`, 'docs/d.mmd': src }));
  });

  it('long SVG attribute and CSS values', async () => {
    await timed(1500, () => inlineSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect fill="${'a'.repeat(50_000)}"/><style>.a { fill: ${'a'.repeat(50_000)} }</style><rect style="fill: ${'b'.repeat(50_000)}"/></svg>`, 'x'));
  });

  it('an OpenAPI map with 50,000 keys, and duplicate keys', async () => {
    let spec = 'openapi: 3.1.0\ninfo: {title: T, version: "1"}\nx-big:\n';
    for (let i = 0; i < 50_000; i++) spec += `  k${i}: ${i}\n`;
    const b = await timed(4000, () => compile(api(spec)));
    expect(b.ok).toBe(true);
    const dup = await compile(api('openapi: 3.1.0\ninfo: {title: T, version: "1"}\ninfo: {title: U, version: "2"}\n'));
    expect(dup.diagnostics.find((d) => d.code === 'openapi.invalid' && d.file === 'docs/spec.yaml')).toMatchObject({ line: 3 });
    expect(dup.diagnostics.find((d) => d.file === 'docs/spec.yaml')!.message).toContain('"info" is given twice');
  });

  it('front matter with 50,000 keys, and duplicate keys', async () => {
    let fm = '---\n';
    for (let i = 0; i < 50_000; i++) fm += `k${i}: ${i}\n`;
    await timed(4000, () => compile({ 'docs/a.md': `${fm}---\n# A\n` }));
    const dup = await compile({ 'docs/a.md': '---\nsummary: a\nsummary: b\n---\n# A\n' });
    expect(dup.diagnostics.find((d) => d.code === 'frontmatter.yaml')).toMatchObject({ file: 'docs/a.md', line: 3 });
  });

  it('80,000 unresolved references', async () => {
    let spec = 'openapi: 3.1.0\ninfo: {title: T, version: "1"}\ncomponents:\n  schemas:\n    A:\n      allOf:\n';
    for (let i = 0; i < 80_000; i++) spec += `        - {$ref: "#/nope/${i}"}\n`;
    const b = await timed(6000, () => compile(api(spec)));
    const refs = b.diagnostics.filter((d) => d.code === 'openapi.ref.unresolved');
    expect(refs.length).toBeGreaterThan(0);
    expect(refs.length).toBeLessThanOrEqual(101);
  });

  it('a page whose HTML would be enormous', async () => {
    const row = `| ${'x'.repeat(50)} | ${'y'.repeat(50)} |\n`;
    const b = await timed(8000, () => compile({ 'docs/big.md': `# Big\n\n| a | b |\n| - | - |\n${row.repeat(120_000)}` }));
    expect(codes(b)).toContain('page.too_large');
    expect(html(b, 'big').length).toBeLessThan(1000);
  });
});

describe('project limits', () => {
  it('one large OpenAPI document shown on many pages', async () => {
    let spec = 'openapi: 3.1.0\ninfo: {title: T, version: "1"}\npaths:\n';
    for (let i = 0; i < 3000; i++) spec += `  /p${i}: {get: {summary: S${i}, responses: {"200": {description: ok}}}}\n`;
    const files: Record<string, string> = { 'docs/spec.yaml': spec };
    for (let p = 0; p < 200; p++) files[`docs/p${p}.md`] = `# P${p}\n\n${'::openapi{src="spec.yaml"}\n\n'.repeat(5)}`;
    const before = process.memoryUsage().heapUsed;
    const b = await timed(30_000, () => compile(files));
    const total = b.pages.reduce((n, p) => n + p.html.length, 0);
    expect(total).toBeLessThan(80_000_000);
    expect(b.diagnostics.some((d) => d.code === 'project.too_large' || d.code === 'page.too_large')).toBe(true);
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(800_000_000);
  });
});

describe('diagnostic limits', () => {
  it('a _section.yaml with 200,000 unknown keys', async () => {
    let yaml = 'title: S\n';
    for (let i = 0; i < 200_000; i++) yaml += `k${i}: ${i}\n`;
    const b = await timed(8000, () => compile({ 'docs/s/_section.yaml': yaml, 'docs/s/a.md': '# A\n' }));
    const mine = b.diagnostics.filter((d) => d.file === 'docs/s/_section.yaml');
    expect(mine.length).toBeLessThanOrEqual(101);
    expect(mine.find((d) => d.code === 'section.unknown_key')).toMatchObject({ line: 2 });
    expect(mine.find((d) => d.code === 'diagnostics.truncated')).toMatchObject({ severity: 'warning' });
  });

  it('front matter with 100,000 duplicate keys', async () => {
    let fm = '---\n';
    for (let i = 0; i < 100_000; i++) fm += 'summary: x\n';
    const b = await timed(6000, () => compile({ 'docs/a.md': `${fm}---\n# A\n` }));
    const mine = b.diagnostics.filter((d) => d.file === 'docs/a.md');
    expect(mine.length).toBeLessThanOrEqual(101);
    expect(b.ok).toBe(false);
  });

  it('lists an error past a file\'s cap in place of a warning', async () => {
    // 150 warnings first (raw HTML), then an error: the error is past the cap.
    const body = `${'<b>x</b>\n\n'.repeat(150)}[broken](nowhere.md)\n`;
    const b = await compile({ 'docs/a.md': `# A\n\n${body}` });
    const mine = b.diagnostics.filter((d) => d.file === 'docs/a.md');
    expect(mine.length).toBeLessThanOrEqual(101);
    expect(mine.filter((d) => d.severity === 'error').map((d) => d.code)).toEqual(['link.broken']);
    expect(mine.find((d) => d.code === 'diagnostics.truncated')).toMatchObject({ severity: 'warning', message: expect.stringMatching(/^\d+ more problems in this file/) });
    expect(b.ok).toBe(false);
  });

  it('keeps a build failed when the dropped diagnostics include an error', () => {
    const d = new Diagnostics();
    for (let i = 0; i < 150; i++) d.error('e', 'x', 'a.md', i + 1);
    expect(d.sorted().filter((x) => x.file === 'a.md').length).toBe(101);
    expect(d.sorted().find((x) => x.code === 'diagnostics.truncated')).toMatchObject({ severity: 'error' });
    expect(d.hasErrors).toBe(true);
  });

  it('lists errors past the compile\'s cap, and folds the summaries of many files into one', () => {
    const d = new Diagnostics();
    for (let i = 0; i < 2500; i++) d.warn('w', 'warning', `docs/w${i}.md`, 1);
    d.error('e', 'first', 'docs/zz1.md', 1);
    d.error('e', 'second', 'docs/zz2.md', 1);
    const all = d.sorted();
    expect(all.filter((x) => x.code === 'e').map((x) => x.message)).toEqual(['first', 'second']);
    const summaries = all.filter((x) => x.code === 'diagnostics.truncated');
    expect(summaries.length).toBe(MAX_TRUNCATED_SUMMARIES);
    expect(all.length).toBeLessThanOrEqual(MAX_DIAGNOSTICS + MAX_TRUNCATED_SUMMARIES);
    const folded = summaries.find((x) => x.file === '.')!;
    // 2,500 warnings; 2,000 kept less the two that gave way; 99 files with summaries of their own.
    expect(folded).toMatchObject({ severity: 'warning', message: '403 more problems in 403 more files not listed; fix the ones above and check again' });
    expect(d.hasErrors).toBe(true);
    // An error with no warning left to give way is dropped, but still fails the build.
    const e = new Diagnostics();
    for (let i = 0; i < MAX_DIAGNOSTICS + 5; i++) e.error('e', 'x', `f${i}.md`);
    expect(e.sorted().filter((x) => x.code === 'diagnostics.truncated').every((x) => x.severity === 'error')).toBe(true);
  });
  it('a large OpenAPI file on many pages whose own headings collide with its ids', async () => {
    let spec = 'openapi: 3.1.0\ninfo: {title: T, version: "1"}\npaths:\n';
    for (let i = 0; i < 3000; i++) spec += `  /p${i}:\n    get: {summary: "Op ${i}", responses: {"200": {description: ok}}}\n`;
    const files: Record<string, string> = { 'docs/spec.yaml': spec };
    const pages = 40;
    for (let i = 0; i < pages; i++) files[`docs/p${i}.md`] = `# P\n\n## Operations\n\n::openapi{src="spec.yaml"}\n`;
    const b = await timed(3000, () => compile(files));
    // The project budget stops the later pages; it is checked before any per-page work.
    expect(codes(b)).toEqual(['project.too_large']);
    const page = html(b, 'p1');
    expect(page.length).toBeGreaterThan(500_000);
    const ids = [...page.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('operations');
    expect(ids).toContain('operations-1');
    expect(page).not.toMatch(/akid[0-9a-f]+n\d+z/);
    for (const m of page.matchAll(/ href="#([^"]+)"/g)) expect(ids).toContain(m[1]);
  });
});
