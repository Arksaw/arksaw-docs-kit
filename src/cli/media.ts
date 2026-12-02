// `arksaw-docs media push <file>`: upload a large media file with the resumable protocol
// (CONTRACT.md section 6), write the .ref pointer beside it, and keep the original out of git.

import { execFile } from 'node:child_process';
import { appendFile, open, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadManifest } from '../compiler/manifest';
import { formatPointer, mediaType, POINTER_SUFFIX, sha256File } from '../compiler/media';
import { Diagnostics } from '../util';
import { cliToken, configDir, describeError, NetworkError, readError, request, writePrivateJson } from './api';
import { ensureManifest } from './check';
import { CliError, type Context } from './context';

const run = promisify(execFile);
export const MAX_CHUNK = 8 * 1024 * 1024;

interface UploadState {
  uploadId: string;
  chunkSize: number;
  bytes: number;
}

function stateFile(): string {
  return path.join(configDir(), 'uploads.json');
}

async function loadStates(): Promise<Record<string, UploadState>> {
  try {
    return JSON.parse(await readFile(stateFile(), 'utf8')) as Record<string, UploadState>;
  } catch {
    return {};
  }
}

async function saveState(key: string, state: UploadState | null): Promise<void> {
  const all = await loadStates();
  if (state) all[key] = state;
  else delete all[key];
  await writePrivateJson(stateFile(), all);
}

class Progress {
  private lastShown = -1;
  constructor(
    private readonly ctx: Context,
    private readonly label: string,
    private readonly total: number,
  ) {}

  update(done: number): void {
    const pct = this.total ? Math.floor((done / this.total) * 100) : 100;
    if (this.ctx.tty) {
      if (pct === this.lastShown) return;
      const width = 24;
      const filled = Math.round((pct / 100) * width);
      this.ctx.err(`\r${this.label} [${'#'.repeat(filled)}${'-'.repeat(width - filled)}] ${String(pct).padStart(3)}% ${(done / 1024 / 1024).toFixed(1)}/${(this.total / 1024 / 1024).toFixed(1)} MB`);
    } else {
      const step = Math.floor(pct / 25) * 25;
      if (step === this.lastShown) return;
      this.ctx.err(`${this.label} ${step}%\n`);
      this.lastShown = step;
      return;
    }
    this.lastShown = pct;
  }

  done(): void {
    if (this.ctx.tty) this.ctx.err('\n');
  }
}

async function git(cwd: string, args: string[]): Promise<{ code: number; stdout: string }> {
  try {
    const { stdout } = await run('git', args, { cwd });
    return { code: 0, stdout: stdout.trim() };
  } catch (err) {
    const e = err as { code?: number | string; stdout?: string };
    return { code: typeof e.code === 'number' ? e.code : 127, stdout: (e.stdout ?? '').trim() };
  }
}

/** Make sure git ignores `file`; append it to the repository's .gitignore if not. */
export async function ensureIgnored(ctx: Context, givenFile: string, fallbackRoot: string): Promise<void> {
  // git prints real paths (macOS /var is /private/var), so compare real paths.
  const file = await realpath(givenFile);
  fallbackRoot = await realpath(fallbackRoot);
  const dir = path.dirname(file);
  const check = await git(dir, ['check-ignore', '-q', '--', path.basename(file)]);
  if (check.code === 0) return;
  const top = check.code === 1 ? (await git(dir, ['rev-parse', '--show-toplevel'])).stdout || fallbackRoot : fallbackRoot;
  const rel = path.relative(top, file).split(path.sep).join('/');
  const ignore = path.join(top, '.gitignore');
  let existing = '';
  try {
    existing = await readFile(ignore, 'utf8');
  } catch {
    /* no .gitignore yet */
  }
  const entry = `/${rel.replace(/([*?[\]!#\\ ])/g, '\\$1')}`;
  if (existing.split('\n').some((l) => l.trim() === entry)) return;
  await appendFile(ignore, `${existing && !existing.endsWith('\n') ? '\n' : ''}${entry}\n`);
  ctx.err(`added ${entry} to ${path.relative(ctx.cwd, ignore) || '.gitignore'}\n`);
  if ((await git(dir, ['ls-files', '--error-unmatch', '--', path.basename(file)])).code === 0) {
    ctx.err(`warning: ${rel} is already committed; run "git rm --cached ${rel}" so the original leaves the repository\n`);
  }
}

export interface PushOptions {
  token?: string;
  /** Retries per chunk before giving up (the next run resumes). */
  retries?: number;
}

export async function mediaPushCommand(ctx: Context, root: string, site: string, fileArg: string, opts: PushOptions): Promise<number> {
  await ensureManifest(root);
  const manifest = await loadManifest(root, new Diagnostics());
  if (!manifest.project.slug) throw new CliError('arksaw.yaml has no valid project.slug');
  const file = path.resolve(ctx.cwd, fileArg);
  let info;
  try {
    info = await stat(file);
  } catch {
    throw new CliError(`${fileArg} does not exist`);
  }
  if (!info.isFile()) throw new CliError(`${fileArg} is not a file`);
  const type = mediaType(file);
  if (!type) throw new CliError(`${path.extname(file) || 'this file type'} is not a supported image or video`);
  const relToRoot = path.relative(root, file).split(path.sep).join('/');
  if (relToRoot.startsWith('..') || (!relToRoot.startsWith(`${manifest.docs}/`) && !relToRoot.startsWith(`${manifest.updates}/`))) {
    ctx.err(`warning: ${fileArg} is outside ${manifest.docs}/ and ${manifest.updates}/, so no page can reference it\n`);
  }

  const token = await cliToken(ctx, site, opts.token);
  const bytes = info.size;
  const filename = path.basename(file);

  const hashing = new Progress(ctx, 'hashing  ', bytes);
  const sha256 = await sha256File(file, (n) => hashing.update(n));
  hashing.done();

  const key = `${site} ${sha256}`;
  let state = (await loadStates())[key];
  let offset = 0;
  let assetId: string | undefined;

  const resync = async (uploadId: string): Promise<number | null> => {
    const res = await request(ctx, site, 'HEAD', `/media/uploads/${encodeURIComponent(uploadId)}`, { token });
    if (res.status === 200) {
      const value = Number(res.headers.get('upload-offset'));
      return Number.isFinite(value) && value >= 0 ? value : null;
    }
    return null;
  };

  if (state && state.bytes === bytes) {
    const resumed = await resync(state.uploadId).catch(() => null);
    if (resumed === null) {
      await saveState(key, null);
      state = undefined;
    } else {
      offset = resumed;
      ctx.err(`resuming upload at ${(offset / 1024 / 1024).toFixed(1)} MB\n`);
    }
  } else state = undefined;

  if (!state) {
    const res = await request(ctx, site, 'POST', '/media/uploads', {
      token,
      json: { filename, bytes, sha256, mimeType: type.mimeType, project: manifest.project.slug },
    });
    if (res.status === 200) {
      assetId = ((await res.json()) as { assetId: string }).assetId;
      ctx.err('the site already has this file\n');
    } else if (res.status === 201) {
      const body = (await res.json()) as { uploadId: string; chunkSize: number; offset: number };
      state = { uploadId: body.uploadId, chunkSize: Math.min(Number(body.chunkSize) || MAX_CHUNK, MAX_CHUNK), bytes };
      offset = Number(body.offset) || 0;
      await saveState(key, state);
    } else {
      const e = await readError(res);
      throw new CliError(`upload refused: ${describeError(e)}${e.status === 401 ? ' (run "arksaw-docs login")' : ''}`);
    }
  }

  if (!assetId && state) {
    const progress = new Progress(ctx, 'uploading', bytes);
    progress.update(offset);
    const handle = await open(file, 'r');
    const retries = opts.retries ?? 5;
    try {
      let failures = 0;
      while (offset < bytes) {
        const size = Math.min(state.chunkSize, bytes - offset);
        const chunk = Buffer.alloc(size);
        await handle.read(chunk, 0, size, offset);
        let res: Response;
        try {
          res = await request(ctx, site, 'PATCH', `/media/uploads/${encodeURIComponent(state.uploadId)}`, {
            token,
            body: chunk,
            headers: { 'Content-Type': 'application/octet-stream', 'Upload-Offset': String(offset) },
          });
        } catch (err) {
          if (!(err instanceof NetworkError) || ++failures > retries) {
            progress.done();
            throw new CliError(`upload interrupted at ${(offset / 1024 / 1024).toFixed(1)} MB; run the same command again to resume`);
          }
          await ctx.sleep(Math.min(30_000, 500 * 2 ** failures));
          offset = (await resync(state.uploadId).catch(() => null)) ?? offset;
          continue;
        }
        if (res.status === 204 || res.status === 200) {
          const next = Number(res.headers.get('upload-offset'));
          offset = Number.isFinite(next) && next > offset ? next : offset + size;
          failures = 0;
          progress.update(offset);
        } else if (res.status === 409) {
          const actual = await resync(state.uploadId);
          if (actual === null) throw new CliError('the upload is gone on the site; run the command again to start over');
          offset = actual;
        } else if (res.status >= 500 && ++failures <= retries) {
          await ctx.sleep(Math.min(30_000, 500 * 2 ** failures));
          offset = (await resync(state.uploadId).catch(() => null)) ?? offset;
        } else {
          progress.done();
          throw new CliError(`upload failed: ${describeError(await readError(res))}; run the same command again to resume`);
        }
      }
    } finally {
      await handle.close();
    }
    progress.done();
    const res = await request(ctx, site, 'POST', `/media/uploads/${encodeURIComponent(state.uploadId)}/complete`, { token, json: {} });
    if (!res.ok) {
      const e = await readError(res);
      if (e.error === 'checksum_mismatch') await saveState(key, null);
      throw new CliError(`the site did not accept the upload: ${describeError(e)}`);
    }
    assetId = ((await res.json()) as { assetId: string }).assetId;
    await saveState(key, null);
  }

  const pointer = `${file}${POINTER_SUFFIX}`;
  await writeFile(pointer, formatPointer({ asset: assetId!, sha256, bytes, kind: type.kind, filename }));
  ctx.out(`${path.relative(ctx.cwd, pointer)}\n`);
  await ensureIgnored(ctx, file, root);
  ctx.err(`uploaded ${filename} as asset ${assetId}; commit ${path.basename(pointer)}, not the original\n`);
  return 0;
}
