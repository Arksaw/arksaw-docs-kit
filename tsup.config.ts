import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Options } from 'tsup';

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

/**
 * Licences of packages offered under a choice: the one the kit uses them under; and of packages
 * whose package.json names none (the licence file says it).
 */
const CHOSEN_LICENCE: Record<string, string> = { elkjs: 'EPL-2.0', dompurify: 'Apache-2.0', khroma: 'MIT' };

/**
 * Writes THIRD_PARTY_NOTICES.txt beside a browser bundle: every npm package esbuild put in it,
 * with its version, licence and licence text, read from the build's own metafile so the list
 * cannot drift from what is shipped.
 */
const thirdPartyNotices = {
  name: 'third-party-notices',
  setup(build: { initialOptions: { metafile?: boolean }; onEnd(cb: (result: { metafile?: { inputs: Record<string, unknown> } }) => void): void }) {
    build.initialOptions.metafile = true;
    build.onEnd((result) => {
      if (!result.metafile) return;
      const packages = new Map<string, string>();
      for (const input of Object.keys(result.metafile.inputs)) {
        const m = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input);
        if (m) packages.set(m[1]!, input.slice(0, m.index + m[0].length));
      }
      const sections: string[] = [];
      for (const [name, dir] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
        const meta = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version?: string; license?: string; homepage?: string };
        const files = readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f)).sort();
        const texts = files.map((f) => readFileSync(path.join(dir, f), 'utf8').trim());
        const chosen = CHOSEN_LICENCE[name];
        const licence = chosen ? (meta.license ? `${chosen} (offered as ${meta.license}; used under ${chosen})` : `${chosen} (from its licence file)`) : (meta.license ?? 'see the licence text below');
        sections.push(
          [`${name} ${meta.version ?? ''}`.trim(), `License: ${licence}`, meta.homepage ? `Homepage: ${meta.homepage}` : '', '', texts.length ? texts.join('\n\n') : `(No licence file in the package; its package.json declares ${meta.license ?? 'no licence'}.)`]
            .filter((l, i) => l !== '' || i === 3)
            .join('\n'),
        );
      }
      const header = `Third-party software in mermaid.js, the Mermaid script of @arksaw/docs-kit ${version}.\nGenerated at build time from the bundle's contents: ${packages.size} packages.\n`;
      mkdirSync('dist/browser', { recursive: true });
      writeFileSync('dist/browser/THIRD_PARTY_NOTICES.txt', `${header}\n${'='.repeat(78)}\n\n${sections.join(`\n\n${'='.repeat(78)}\n\n`)}\n`);
    });
  },
};

const browser: Options = {
  // Browser scripts (clientAssets): one self-contained, minified file each, every dependency
  // (a pinned Mermaid) bundled in, no chunks to fetch.
  entry: { 'browser/mermaid': 'src/browser/mermaid.ts' },
  format: ['iife'],
  platform: 'browser',
  target: 'es2020',
  minify: true,
  sourcemap: false,
  clean: false,
  splitting: false,
  noExternal: [/.*/],
  tsconfig: 'tsconfig.browser.json',
  banner: { js: `/*! @arksaw/docs-kit ${version} Mermaid script. Contains third-party software; see THIRD_PARTY_NOTICES.txt beside this file. */` },
  esbuildPlugins: [thirdPartyNotices],
  outExtension: () => ({ js: '.js' }),
};

// Stale outputs are removed here, once, before the builds start, not with tsup's `clean`: with
// `dts`, tsup's clean also deletes every declaration file in dist/, so one config's clean raced
// another's declaration build (dist/client.d.ts went missing). Not dist/browser: tests that read
// the browser script may run while the package test rebuilds. chunk-*: leftovers of old builds.
for (const f of existsSync('dist') ? readdirSync('dist') : []) {
  if (/^(index|cli|client)\.|^chunk-/.test(f)) rmSync(path.join('dist', f), { force: true });
}

// The GitHub action only checks and publishes: it skips the browser bundle.
const withBrowser = !process.env.ARKSAW_DOCS_SKIP_BROWSER;

export default defineConfig([
  {
    // The library: CommonJS and ESM, each with its own type declarations.
    entry: { index: 'src/index.ts' },
    format: ['cjs', 'esm'],
    dts: true,
    target: 'node24',
    platform: 'node',
    sourcemap: true,
    clean: false, // see above
    // __dirname in the ESM build, for clientAssets.
    shims: true,
    outExtension: ({ format }) => ({ js: format === 'cjs' ? '.cjs' : '.mjs' }),
  },
  {
    // The read client, @arksaw/docs-kit/client: CommonJS and ESM with declarations, for browsers
    // and Node alike. Its own build so it gets no Node shims and no shared chunks: each file
    // stands alone and imports nothing (test/package.test.ts bundles the built files for a browser).
    entry: { client: 'src/client/index.ts' },
    format: ['cjs', 'esm'],
    dts: true,
    target: 'es2022',
    platform: 'browser',
    sourcemap: true,
    shims: false,
    splitting: false,
    clean: false, // see above
    outExtension: ({ format }) => ({ js: format === 'cjs' ? '.cjs' : '.mjs' }),
  },
  ...(withBrowser ? [browser] : []),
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
