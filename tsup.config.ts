import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

export default defineConfig([
  {
    // The library, and the browser-safe read client (@arksaw/docs-kit/client, which imports
    // nothing outside src/client): CommonJS and ESM, each with its own type declarations.
    entry: { index: 'src/index.ts', client: 'src/client/index.ts' },
    format: ['cjs', 'esm'],
    dts: true,
    target: 'node24',
    platform: 'node',
    sourcemap: true,
    clean: true,
    outExtension: ({ format }) => ({ js: format === 'cjs' ? '.cjs' : '.mjs' }),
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
