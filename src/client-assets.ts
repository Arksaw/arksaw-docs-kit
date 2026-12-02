// Browser scripts the kit ships next to the library (CONTRACT.md section 3, clientAssets).

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * The built Mermaid script. Next to the library when it runs from dist/ (index.cjs, index.mjs or
 * cli.cjs) or from src/ in the kit's own tests; otherwise (the kit bundled into a consumer's own
 * build) resolved through the package's "./mermaid.js" export.
 */
function mermaidScript(): string {
  const here = __dirname;
  const dist = path.basename(here) === 'dist' ? here : path.resolve(here, '..', 'dist');
  const local = path.join(dist, 'browser', 'mermaid.js');
  if (existsSync(local)) return local;
  try {
    return createRequire(path.join(process.cwd(), 'package.json')).resolve('@arksaw/docs-kit/mermaid.js');
  } catch {
    return local;
  }
}

let mermaid: string | undefined;

export const clientAssets: { readonly mermaid: string } = Object.freeze({
  /** Draws Mermaid figures (`features: ['mermaid']`); the host serves it from its own origin. */
  get mermaid(): string {
    return (mermaid ??= mermaidScript());
  },
});
