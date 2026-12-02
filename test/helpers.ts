import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(made.map((d) => rm(d, { recursive: true, force: true })));
});

export async function tempDir(prefix = 'docs-kit-'): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

/** Write a project from a map of relative path to content. */
export async function makeProject(files: Record<string, string | Buffer>, dir?: string): Promise<string> {
  const root = dir ?? (await tempDir());
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content);
  }
  return root;
}

export const MANIFEST = `arksaw: 1
project:
  slug: demo-project
  name: Demo
  description: A demo project.
  started: 2026-11-22
  tags: [demo]
`;

/** A 1x1 PNG. */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export const SVG = `<?xml version="1.0"?>
<svg class="fl-root" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" width="100" height="50">
  <title>Flow</title>
  <style>
    .fl-root { --ink: #222; }
    @media (prefers-color-scheme: dark) {
      .fl-root { --ink: #eee; }
    }
    .fl-box { fill: var(--ink); marker-end: url(#fl-arrow); }
  </style>
  <defs><marker id="fl-arrow" viewBox="0 0 8 8"><path d="M0,0 L8,4 L0,8 z"/></marker></defs>
  <rect class="fl-box" x="1" y="1" width="10" height="10"/>
  <text x="20" y="20">A &amp; B</text>
</svg>
`;

export const POINTER = `asset: 7c1e4b0a-0000-4000-8000-000000000000
sha256: ${'ab'.repeat(32)}
bytes: 48211034
kind: video
filename: clip.mp4
`;
