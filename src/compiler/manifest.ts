import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Manifest } from '../types';
import { isIsoDate, SLUG, type Diagnostics } from '../util';
import { parseYaml } from './yaml';

export const MANIFEST_FILE = 'arksaw.yaml';

const TOP_KEYS = new Set(['arksaw', 'project', 'docs', 'updates']);
const PROJECT_KEYS = new Set(['slug', 'name', 'description', 'started', 'tags']);

function emptyManifest(): Manifest {
  return {
    arksaw: 1,
    project: { slug: '', name: '', description: '', started: '', tags: [] },
    docs: 'docs',
    updates: 'updates',
  };
}

/** A folder setting: a relative path inside the project, no "..", normalised to POSIX. */
function folderSetting(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const norm = path.posix.normalize(value.trim().replaceAll('\\', '/')).replace(/\/+$/, '');
  if (norm === '.' || norm.startsWith('/') || norm === '..' || norm.startsWith('../')) return null;
  // The bundle never carries hidden folders or node_modules.
  if (norm.split('/').some((seg) => seg.startsWith('.') || seg === 'node_modules')) return null;
  return norm;
}

/**
 * Read and validate arksaw.yaml. Throws only when the file cannot be read; content problems are
 * reported as diagnostics and the returned manifest holds whatever was valid, with defaults.
 */
export async function loadManifest(root: string, diags: Diagnostics): Promise<Manifest> {
  const text = await readFile(path.join(root, MANIFEST_FILE), 'utf8');
  return parseManifest(text, diags);
}

export function parseManifest(text: string, diags: Diagnostics): Manifest {
  const file = MANIFEST_FILE;
  const manifest = emptyManifest();
  const parsed = parseYaml(text);
  for (const e of parsed.errors) diags.error('manifest.yaml', e.message, file, e.line);
  if (parsed.errors.length) return manifest;

  const data = parsed.value;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    diags.error('manifest.invalid', 'arksaw.yaml must be a mapping', file, 1);
    return manifest;
  }
  const obj = data as Record<string, unknown>;
  const at = (...keys: string[]) => parsed.lineOf(keys);

  for (const key of Object.keys(obj)) {
    if (!TOP_KEYS.has(key)) diags.warn('manifest.unknown_key', `unknown key "${key}"`, file, at(key));
  }

  if (obj.arksaw === undefined) {
    diags.error('manifest.version', 'missing "arksaw: 1" (the format version)', file, 1);
  } else if (obj.arksaw !== 1) {
    diags.error('manifest.version', `unsupported format version ${JSON.stringify(obj.arksaw)}; this kit reads version 1`, file, at('arksaw'));
  }

  const project = obj.project;
  if (!project || typeof project !== 'object' || Array.isArray(project)) {
    diags.error('manifest.project', 'missing "project" mapping', file, at('project') ?? 1);
  } else {
    const p = project as Record<string, unknown>;
    for (const key of Object.keys(p)) {
      if (!PROJECT_KEYS.has(key)) diags.warn('manifest.unknown_key', `unknown key "project.${key}"`, file, at('project', key));
    }
    const line = (key: string) => at('project', key) ?? at('project');

    if (typeof p.slug !== 'string' || !SLUG.test(p.slug)) {
      diags.error('manifest.slug', 'project.slug is required: lower-case words joined by hyphens, e.g. "marionette-fpv"', file, line('slug'));
    } else manifest.project.slug = p.slug;

    for (const key of ['name', 'description'] as const) {
      const v = p[key];
      if (typeof v !== 'string' || !v.trim()) {
        diags.error(`manifest.${key}`, `project.${key} is required and must be a non-empty string`, file, line(key));
      } else if (/[\r\n]/.test(v.trim())) {
        diags.error(`manifest.${key}`, `project.${key} must be one line`, file, line(key));
      } else manifest.project[key] = v.trim();
    }

    if (!isIsoDate(p.started)) {
      diags.error('manifest.started', 'project.started is required and must be an ISO date (YYYY-MM-DD)', file, line('started'));
    } else manifest.project.started = p.started;

    if (p.tags !== undefined) {
      if (!Array.isArray(p.tags) || p.tags.some((t) => typeof t !== 'string' || !SLUG.test(t))) {
        diags.error('manifest.tags', 'project.tags must be a list of lower-case slugs', file, line('tags'));
      } else manifest.project.tags = [...new Set(p.tags as string[])];
    }
  }

  for (const key of ['docs', 'updates'] as const) {
    if (obj[key] === undefined) continue;
    const folder = folderSetting(obj[key]);
    if (!folder) diags.error(`manifest.${key}`, `"${key}" must be a relative folder inside the project, not hidden and not in node_modules`, file, at(key));
    else manifest[key] = folder;
  }
  if (manifest.docs === manifest.updates || manifest.docs.startsWith(`${manifest.updates}/`) || manifest.updates.startsWith(`${manifest.docs}/`)) {
    diags.error('manifest.folders', 'the docs and updates folders must not overlap', file, at('updates') ?? at('docs'));
  }
  return manifest;
}
