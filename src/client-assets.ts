// Browser scripts the kit ships next to the library (CONTRACT.md section 3, clientAssets).

import path from 'node:path';

/**
 * The folder holding the built browser scripts. The library runs from dist/ (as index.cjs,
 * index.mjs or cli.cjs); in the kit's own tests it runs from src/, and the scripts are in dist/.
 */
function clientDir(): string {
  const here = __dirname;
  const dist = path.basename(here) === 'dist' ? here : path.resolve(here, '..', 'dist');
  return path.join(dist, 'client');
}

export const clientAssets: { readonly mermaid: string } = Object.freeze({
  /** Draws Mermaid figures (`features: ['mermaid']`); the host serves it from its own origin. */
  mermaid: path.join(clientDir(), 'mermaid.js'),
});
