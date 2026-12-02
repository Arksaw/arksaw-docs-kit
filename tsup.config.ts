import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

export default defineConfig([
  {
    // The library: CommonJS and ESM, each with its own type declarations.
    entry: { index: 'src/index.ts' },
    format: ['cjs', 'esm'],
    dts: true,
    target: 'node24',
    platform: 'node',
    sourcemap: true,
    // Not dist/client: tests that read the browser scripts may run while the package test rebuilds.
    clean: ['index.*', 'cli.*', 'chunk-*'],
    // __dirname in the ESM build, for clientAssets.
    shims: true,
    outExtension: ({ format }) => ({ js: format === 'cjs' ? '.cjs' : '.mjs' }),
  },
  {
    // The read client, @arksaw/docs-kit/client: CommonJS and ESM with declarations, for browsers
    // and Node alike. Its own build so it gets no Node shims and no shared chunks: each file
    // stands alone and imports nothing (test/read.test.ts bundles them for a browser).
    entry: { client: 'src/client/index.ts' },
    format: ['cjs', 'esm'],
    dts: true,
    target: 'es2022',
    platform: 'browser',
    sourcemap: true,
    shims: false,
    splitting: false,
    clean: ['client.cjs*', 'client.mjs*', 'client.d.*'],
    tsconfig: 'tsconfig.client.json',
    outExtension: ({ format }) => ({ js: format === 'cjs' ? '.cjs' : '.mjs' }),
  },
  {
    // Browser scripts (clientAssets): one self-contained, minified file each, every dependency
    // (a pinned Mermaid) bundled in, no dynamic chunks to fetch.
    entry: { 'client/mermaid': 'src/client/mermaid.ts' },
    format: ['iife'],
    platform: 'browser',
    target: 'es2020',
    minify: true,
    sourcemap: false,
    clean: false,
    splitting: false,
    noExternal: [/.*/],
    tsconfig: 'tsconfig.client.json',
    outExtension: () => ({ js: '.js' }),
  },
  {
    // The CLI: one CommonJS file with a shebang.
    entry: { cli: 'src/cli/bin.ts' },
    define: { __VERSION__: JSON.stringify(version) },
    format: ['cjs'],
    target: 'node24',
    platform: 'node',
    sourcemap: true,
    clean: false,
    banner: { js: '#!/usr/bin/env node' },
    outExtension: () => ({ js: '.cjs' }),
  },
]);
