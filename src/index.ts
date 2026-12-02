// @arksaw/docs-kit: the library API (CONTRACT.md section 3).

export { compileProject } from './compiler/compile';
export { renderHtml } from './render';
export { contentCss } from './content-css';
export { sanitizeSvg } from './compiler/svg';
export { assetSlug } from './compiler/media';
export { clientAssets } from './client-assets';
export { FORMAT_VERSION } from './types';
export type {
  AssetKind,
  AssetRef,
  AssetUsage,
  Build,
  CompileOptions,
  Diagnostic,
  DocPage,
  Heading,
  Manifest,
  NavNode,
  NavSection,
  PageFeature,
  ResolvedMedia,
  Resolver,
  Update,
} from './types';
