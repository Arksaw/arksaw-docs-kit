import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { ProjectBounds } from './bounds';
import type { AssetRef } from '../types';

/** An asset as the resolver finds it; the compiler adds its usages. */
export type ResolvedAsset = Omit<AssetRef, 'usages'>;
import { parseYaml } from './yaml';

export const MAX_BUNDLE_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_BUNDLE_BYTES = 250 * 1024 * 1024;
export const POINTER_SUFFIX = '.ref';

export const MEDIA_TYPES: Record<string, { kind: 'image' | 'video'; mimeType: string }> = {
  '.jpg': { kind: 'image', mimeType: 'image/jpeg' },
  '.jpeg': { kind: 'image', mimeType: 'image/jpeg' },
  '.png': { kind: 'image', mimeType: 'image/png' },
  '.gif': { kind: 'image', mimeType: 'image/gif' },
  '.webp': { kind: 'image', mimeType: 'image/webp' },
  '.avif': { kind: 'image', mimeType: 'image/avif' },
  '.mp4': { kind: 'video', mimeType: 'video/mp4' },
  '.m4v': { kind: 'video', mimeType: 'video/mp4' },
  '.webm': { kind: 'video', mimeType: 'video/webm' },
  '.mov': { kind: 'video', mimeType: 'video/quicktime' },
};

export function mediaType(file: string): { kind: 'image' | 'video'; mimeType: string } | undefined {
  return MEDIA_TYPES[path.extname(file).toLowerCase()];
}

/**
 * An asset's slug (CONTRACT.md section 2): the file name without its extension, with accents
 * removed (Unicode NFKD, combining marks dropped: "Résumé" is "resume"), lower-cased, each run of
 * characters outside [a-z0-9] replaced by one hyphen, leading and trailing hyphens removed. null
 * (asset.slug.invalid) when nothing is left, or when the name has letters or digits that have no
 * a-z or 0-9 form ("日本", "straße"), which would otherwise vanish from the slug. Folders in the
 * argument are ignored. An id (a fenced Mermaid block's) is used as it is: pass it with no
 * extension; it is valid only when it comes back unchanged.
 */
export function assetSlug(fileNameOrId: string): string | null {
  const base = fileNameOrId.slice(fileNameOrId.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  const stem = (dot > 0 ? base.slice(0, dot) : base).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  if (/[^\x00-\x7f]/.test(stem.replace(/[^\p{L}\p{N}]/gu, ''))) return null;
  const slug = stem.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || null;
}

/** Assets that are text files in the bundle, which the compiler reads itself. */
export const TEXT_ASSET_TYPES: Record<string, { kind: 'diagram' | 'mermaid' | 'openapi'; mimeType: string }> = {
  '.svg': { kind: 'diagram', mimeType: 'image/svg+xml' },
  '.mmd': { kind: 'mermaid', mimeType: 'text/vnd.mermaid' },
  '.yaml': { kind: 'openapi', mimeType: 'application/yaml' },
  '.yml': { kind: 'openapi', mimeType: 'application/yaml' },
  '.json': { kind: 'openapi', mimeType: 'application/json' },
};

export function textAssetType(file: string): { kind: 'diagram' | 'mermaid' | 'openapi'; mimeType: string } | undefined {
  return TEXT_ASSET_TYPES[path.extname(file).toLowerCase()];
}

/** Largest text asset (diagram, Mermaid file, OpenAPI document) the compiler reads. */
export const MAX_TEXT_ASSET_BYTES = 5 * 1024 * 1024;

export type TextLookup =
  | { ok: true; text: string; sha256: string; bytes: number }
  | { ok: false; code: string; message: string };

export interface Pointer {
  asset: string;
  sha256: string;
  bytes: number;
  kind: 'image' | 'video';
  filename: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Parse and validate a .ref pointer file. */
export function parsePointer(text: string): { pointer?: Pointer; errors: { message: string; line?: number }[] } {
  const parsed = parseYaml(text);
  if (parsed.errors.length) return { errors: parsed.errors };
  const v = parsed.value as Record<string, unknown> | null;
  const errors: { message: string; line?: number }[] = [];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { errors: [{ message: 'pointer file must be a YAML mapping', line: 1 }] };
  const at = (k: string) => parsed.lineOf([k]) ?? 1;
  if (typeof v.asset !== 'string' || !UUID.test(v.asset)) errors.push({ message: '"asset" must be the site media asset id (a uuid)', line: at('asset') });
  if (typeof v.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(v.sha256)) errors.push({ message: '"sha256" must be 64 lower-case hex digits', line: at('sha256') });
  if (typeof v.bytes !== 'number' || !Number.isInteger(v.bytes) || v.bytes < 0) errors.push({ message: '"bytes" must be a whole number', line: at('bytes') });
  if (v.kind !== 'image' && v.kind !== 'video') errors.push({ message: '"kind" must be "image" or "video"', line: at('kind') });
  if (typeof v.filename !== 'string' || !v.filename || /[\\/]/.test(v.filename)) errors.push({ message: '"filename" must be the original file name', line: at('filename') });
  if (errors.length) return { errors };
  return {
    pointer: {
      asset: (v.asset as string).toLowerCase(),
      sha256: v.sha256 as string,
      bytes: v.bytes as number,
      kind: v.kind as 'image' | 'video',
      filename: v.filename as string,
    },
    errors,
  };
}

export function formatPointer(p: Pointer): string {
  return [
    `asset: ${p.asset}`,
    // Quoted: an all-digit digest would otherwise parse as a YAML number.
    `sha256: "${p.sha256}"`,
    `bytes: ${p.bytes}`,
    `kind: ${p.kind}`,
    `filename: ${/^[A-Za-z0-9_][\w.-]*$/.test(p.filename) ? p.filename : JSON.stringify(p.filename)}`,
    '',
  ].join('\n');
}

export async function sha256File(file: string, onProgress?: (bytes: number) => void): Promise<string> {
  const hash = createHash('sha256');
  let done = 0;
  for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) {
    hash.update(chunk as Buffer);
    done += (chunk as Buffer).length;
    onProgress?.(done);
  }
  return hash.digest('hex');
}

export async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

export async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

export type MediaLookup =
  | { ok: true; asset: ResolvedAsset }
  | { ok: false; code: string; message: string; file?: string; line?: number };

/**
 * Resolves media paths to AssetRefs for one compile, caching hashes and pointers.
 */
export class MediaResolver {
  private readonly cache = new Map<string, Promise<MediaLookup>>();
  private readonly textCache = new Map<string, Promise<TextLookup>>();
  constructor(
    private readonly root: string,
    private readonly bounds: ProjectBounds = new ProjectBounds(root),
  ) {}

  /** The error for a file that is, or is reached through, a symbolic link; null when it is not. */
  private async linked(rel: string): Promise<{ ok: false; code: string; message: string } | null> {
    const link = await this.bounds.escape(rel);
    if (!link) return null;
    return {
      ok: false,
      code: 'media.link',
      message: `${rel} ${link === rel ? 'is a symbolic link' : `is reached through the symbolic link ${link}`}; links are not followed or published. Replace it with the file itself`,
    };
  }

  /** Read a text asset (diagram, Mermaid file, OpenAPI document) once per compile. */
  text(rel: string): Promise<TextLookup> {
    let p = this.textCache.get(rel);
    if (!p) {
      p = this.loadText(rel);
      this.textCache.set(rel, p);
    }
    return p;
  }

  private async loadText(rel: string): Promise<TextLookup> {
    const abs = path.join(this.root, rel);
    const link = await this.linked(rel);
    if (link) return link;
    if (!(await isFile(abs))) return { ok: false, code: 'media.missing', message: `${rel} does not exist` };
    const info = await stat(abs);
    if (info.size > MAX_TEXT_ASSET_BYTES) {
      return { ok: false, code: 'media.too_large', message: `${rel} is ${(info.size / 1024 / 1024).toFixed(1)} MB; text assets may be at most ${MAX_TEXT_ASSET_BYTES / 1024 / 1024} MB` };
    }
    const buffer = await readFile(abs);
    return {
      ok: true,
      text: buffer.toString('utf8'),
      sha256: createHash('sha256').update(buffer).digest('hex'),
      bytes: buffer.length,
    };
  }

  /** `rel` is the project-relative POSIX path of the media file a page references. */
  lookup(rel: string): Promise<MediaLookup> {
    let p = this.cache.get(rel);
    if (!p) {
      p = this.load(rel);
      this.cache.set(rel, p);
    }
    return p;
  }

  private async load(rel: string): Promise<MediaLookup> {
    const type = mediaType(rel);
    if (!type) {
      const ext = path.extname(rel) || '(none)';
      return {
        ok: false,
        code: 'media.unsupported',
        message: `unsupported media type ${ext} for ${rel}; images: ${Object.keys(MEDIA_TYPES).filter((e) => MEDIA_TYPES[e]!.kind === 'image').join(' ')}; videos: ${Object.keys(MEDIA_TYPES).filter((e) => MEDIA_TYPES[e]!.kind === 'video').join(' ')}; diagrams: .svg; Mermaid: .mmd; OpenAPI (with ::openapi): .yaml .yml .json`,
      };
    }
    const abs = path.join(this.root, rel);
    const refRel = rel + POINTER_SUFFIX;
    const refAbs = abs + POINTER_SUFFIX;
    const link = (await this.linked(refRel)) ?? (await this.linked(rel));
    if (link) return link;
    if (await isFile(refAbs)) {
      const { pointer, errors } = parsePointer(await readFile(refAbs, 'utf8'));
      if (!pointer) {
        const e = errors[0]!;
        return { ok: false, code: 'pointer.invalid', message: e.message, file: refRel, line: e.line };
      }
      if (pointer.kind !== type.kind) {
        return { ok: false, code: 'pointer.invalid', message: `pointer kind is ${pointer.kind} but ${rel} is ${type.kind === 'image' ? 'an image' : 'a video'}`, file: refRel, line: 1 };
      }
      const pointerType = mediaType(pointer.filename) ?? type;
      return {
        ok: true,
        asset: {
          sha256: pointer.sha256,
          kind: pointer.kind,
          slug: assetSlug(rel) ?? '',
          mimeType: pointerType.mimeType,
          bytes: pointer.bytes,
          sourcePath: rel,
          inBundle: false,
          assetId: pointer.asset,
        },
      };
    }
    if (!(await isFile(abs))) {
      return { ok: false, code: 'media.missing', message: `${rel} does not exist (and has no ${POINTER_SUFFIX} pointer)` };
    }
    const info = await stat(abs);
    if (info.size > MAX_BUNDLE_FILE_BYTES) {
      return {
        ok: false,
        code: 'media.too_large',
        message: `${rel} is ${(info.size / 1024 / 1024).toFixed(1)} MB; files over 25 MB cannot be published. Run "arksaw-docs media push ${rel}" and commit the pointer instead`,
      };
    }
    return {
      ok: true,
      asset: {
        sha256: await sha256File(abs),
        kind: type.kind,
        slug: assetSlug(rel) ?? '',
        mimeType: type.mimeType,
        bytes: info.size,
        sourcePath: rel,
        inBundle: true,
      },
    };
  }
}
