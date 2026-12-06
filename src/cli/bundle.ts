// The publish bundle (CONTRACT.md section 5): a gzipped tar of arksaw.yaml, the docs folder and
// the updates folder. No file over 25 MB, no media original that has a pointer, no draft page or
// update, 250 MB in all, regular files and directories only.

import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { create } from 'tar';
import { folderLinkMessage, ProjectBounds } from '../compiler/bounds';
import { MANIFEST_FILE } from '../compiler/manifest';
import { MAX_BUNDLE_BYTES, MAX_BUNDLE_FILE_BYTES, mediaType, POINTER_SUFFIX } from '../compiler/media';
import { parseYaml, splitFrontMatter } from '../compiler/yaml';
import type { Build, Diagnostic, Manifest } from '../types';
import { compareStrings } from '../util';

export interface BundleFile {
  rel: string;
  bytes: number;
}

export interface BundlePlan {
  files: BundleFile[];
  /** Pages and updates with `draft: true`: never packed, so a draft stays on the author's machine. */
  drafts: string[];
  bytes: number;
  diagnostics: Diagnostic[];
}

/**
 * True when a Markdown file's front matter says `draft: true`, read the way the compiler reads it.
 * A file whose front matter cannot be read is not a draft: the compiler reports it as an error.
 */
async function isDraft(file: string): Promise<boolean> {
  const fm = splitFrontMatter(await readFile(file, 'utf8'));
  if (fm.unterminated || fm.yaml === null) return false;
  const parsed = parseYaml(fm.yaml, fm.yamlFirstLine);
  if (parsed.errors.length || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) return false;
  return (parsed.value as Record<string, unknown>).draft === true;
}

async function walk(root: string, rel: string, plan: BundlePlan, referenced: Set<string>, bounds: ProjectBounds): Promise<void> {
  // The folder every file below is read from must really be inside the project.
  const link = await bounds.escape(rel);
  if (link) {
    plan.diagnostics.push({ severity: 'error', code: 'bundle.link', message: folderLinkMessage(rel, link), file: rel });
    return;
  }
  let entries;
  try {
    entries = await readdir(path.join(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  const names = new Set(entries.map((e) => e.name));
  for (const e of entries.sort((a, b) => compareStrings(a.name, b.name))) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const child = `${rel}/${e.name}`;
    if (e.isSymbolicLink()) {
      plan.diagnostics.push({ severity: 'error', code: 'bundle.link', message: 'symbolic links cannot be published; replace it with the file itself', file: child });
    } else if (e.isDirectory()) {
      await walk(root, child, plan, referenced, bounds);
    } else if (e.isFile()) {
      // A media original beside its pointer stays out: the site already has it.
      if (mediaType(e.name) && names.has(e.name + POINTER_SUFFIX)) continue;
      const { size } = await lstat(path.join(root, child));
      if (size > MAX_BUNDLE_FILE_BYTES) {
        if (!referenced.has(child)) {
          plan.diagnostics.push({
            severity: 'error',
            code: 'bundle.file_too_large',
            message: `${(size / 1024 / 1024).toFixed(1)} MB; files over 25 MB cannot be published${mediaType(e.name) ? ` (run "arksaw-docs media push ${child}")` : ''}`,
            file: child,
          });
        }
        continue;
      }
      // A draft is left out of every compile, so the site has no use for it, and its author
      // expects it to stay private until the flag is removed.
      if (e.name.toLowerCase().endsWith('.md') && (await isDraft(path.join(root, child)))) {
        plan.drafts.push(child);
        continue;
      }
      plan.files.push({ rel: child, bytes: size });
      plan.bytes += size;
    } else {
      plan.diagnostics.push({ severity: 'error', code: 'bundle.special_file', message: 'only regular files and folders can be published', file: child });
    }
  }
}

/** Decide what goes in the bundle. `build` supplies the media the compiler already checked. */
export async function planBundle(root: string, manifest: Manifest, build?: Build): Promise<BundlePlan> {
  const plan: BundlePlan = { files: [], drafts: [], bytes: 0, diagnostics: [] };
  const referenced = new Set((build?.assets ?? []).map((a) => a.sourcePath));
  const manifestInfo = await lstat(path.join(root, MANIFEST_FILE));
  if (manifestInfo.isSymbolicLink()) {
    plan.diagnostics.push({ severity: 'error', code: 'bundle.link', message: 'symbolic links cannot be published; replace it with the file itself', file: MANIFEST_FILE });
  } else if (!manifestInfo.isFile()) {
    plan.diagnostics.push({ severity: 'error', code: 'bundle.special_file', message: 'only regular files and folders can be published', file: MANIFEST_FILE });
  } else {
    plan.files.push({ rel: MANIFEST_FILE, bytes: manifestInfo.size });
    plan.bytes += manifestInfo.size;
  }
  // Neither folder may be, or be reached through, a symbolic link: tar would follow a linked
  // parent folder and pack files from wherever it points.
  const bounds = new ProjectBounds(root);
  for (const folder of [manifest.docs, manifest.updates]) {
    const link = await bounds.escape(folder);
    if (link) {
      // The compiler reports the same thing; say it once.
      if (!build?.diagnostics.some((d) => d.code === 'bundle.link' && d.file === folder)) {
        plan.diagnostics.push({ severity: 'error', code: 'bundle.link', message: folderLinkMessage(folder, link), file: folder });
      }
      continue;
    }
    try {
      if (!(await lstat(path.join(root, folder))).isDirectory()) continue;
    } catch {
      continue;
    }
    await walk(root, folder, plan, referenced, bounds);
  }
  if (plan.bytes > MAX_BUNDLE_BYTES) {
    plan.diagnostics.push({
      severity: 'error',
      code: 'bundle.too_large',
      message: `the bundle would be ${(plan.bytes / 1024 / 1024).toFixed(0)} MB; the limit is 250 MB. Move large media to projects.arksaw.com with "arksaw-docs media push"`,
      file: MANIFEST_FILE,
    });
  }
  return plan;
}

/** Pack the planned files into a gzipped tar, in memory. Deterministic for the same files. */
export async function packBundle(root: string, plan: BundlePlan): Promise<Buffer> {
  const stream = create(
    {
      gzip: { level: 9 },
      cwd: root,
      portable: true,
      noDirRecurse: true,
      mtime: new Date(0),
    },
    plan.files.map((f) => f.rel),
  );
  const chunks: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}
