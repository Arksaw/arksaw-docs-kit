// `build` writes the static preview site to a folder; `serve` serves it with live reload.

import { createReadStream, watch, type FSWatcher } from 'node:fs';
import { cp, mkdir, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import path from 'node:path';
import { ProjectBounds } from '../compiler/bounds';
import { compileProject } from '../compiler/compile';
import { loadManifest, MANIFEST_FILE } from '../compiler/manifest';
import { Diagnostics } from '../util';
import { buildSite, type Site, type SiteEntry } from '../site/build-site';
import { printDiagnostics, ensureManifest, summary } from './check';
import { CliError, type Context } from './context';

async function compileSite(root: string, drafts: boolean, liveReload: boolean) {
  const build = await compileProject(root, { includeDrafts: drafts });
  const site = await buildSite(build, root, { liveReload });
  const errors = build.diagnostics.filter((d) => d.severity === 'error').length;
  return { build, site, errors, warnings: build.diagnostics.length - errors };
}

/** Written into every folder `build` creates, so a later build knows the folder is its own. */
export const SITE_MARKER = '.arksaw-docs-site';

/** Resolve symlinks in the longest existing prefix of `p`, so comparisons see real locations. */
async function realish(p: string): Promise<string> {
  const rest: string[] = [];
  let current = path.resolve(p);
  for (;;) {
    try {
      return path.join(await realpath(current), ...rest);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...rest);
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Refuse any output folder that would overwrite or delete sources: the project root or a folder
 * holding it, the docs or updates folder or anything inside or around them, the manifest. An
 * existing folder is replaced only if a previous build wrote it (it holds SITE_MARKER) or it is
 * empty.
 */
export async function checkOutputFolder(root: string, out: string, docs: string, updates: string): Promise<'absent' | 'empty' | 'ours'> {
  const realOut = await realish(out);
  const realRoot = await realish(root);
  const protectedPaths = [
    { p: realRoot, what: 'the project folder', containsOnly: true },
    { p: await realish(path.join(root, docs)), what: `the docs folder (${docs})`, containsOnly: false },
    { p: await realish(path.join(root, updates)), what: `the updates folder (${updates})`, containsOnly: false },
    { p: await realish(path.join(root, MANIFEST_FILE)), what: MANIFEST_FILE, containsOnly: false },
  ];
  if (realOut === path.parse(realOut).root) throw new CliError(`refusing to write the site to ${out}: it is a filesystem root`);
  for (const { p, what, containsOnly } of protectedPaths) {
    // The output may sit inside the project (the default _site), but never be or hold it; it may
    // be neither, nor inside, nor around the docs folder, the updates folder or the manifest.
    if (inside(p, realOut) || (!containsOnly && inside(realOut, p))) {
      throw new CliError(`refusing to write the site to ${out}: it would overwrite ${what}`);
    }
  }
  let info;
  try {
    info = await stat(realOut);
  } catch {
    return 'absent';
  }
  if (!info.isDirectory()) throw new CliError(`refusing to write the site to ${out}: it is a file`);
  const entries = await readdir(realOut);
  if (!entries.length) return 'empty';
  if (entries.includes(SITE_MARKER)) return 'ours';
  throw new CliError(`refusing to replace ${out}: it is not empty and was not written by "arksaw-docs build"; choose another --out or empty it`);
}

export async function buildCommand(ctx: Context, root: string, opts: { out?: string; drafts?: boolean }): Promise<number> {
  await ensureManifest(root);
  const out = path.resolve(ctx.cwd, opts.out ?? '_site');
  const manifest = await loadManifest(root, new Diagnostics());
  const state = await checkOutputFolder(root, out, manifest.docs, manifest.updates);
  const { build, site, errors, warnings } = await compileSite(root, Boolean(opts.drafts), false);
  printDiagnostics(ctx, build.diagnostics);
  if (state === 'ours') await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await writeFile(path.join(out, SITE_MARKER), 'Written by arksaw-docs build. The next build replaces this whole folder.\n');
  for (const [file, entry] of site.files) {
    const dest = path.join(out, file);
    await mkdir(path.dirname(dest), { recursive: true });
    if (entry.kind === 'text') await writeFile(dest, entry.body);
    else await cp(entry.file, dest);
  }
  ctx.err(`wrote ${site.files.size} files to ${path.relative(ctx.cwd, out) || '.'}: ${summary({ errors, warnings })}\n`);
  return errors ? 1 : 0;
}

export interface ServeHandle {
  url: string;
  server: Server;
  rebuild(): Promise<void>;
  close(): Promise<void>;
}

/** The site entry for a request path; null when the path cannot be decoded (a 400). */
export function lookup(site: Site, urlPath: string): SiteEntry | undefined | null {
  let p: string;
  try {
    p = decodeURIComponent(urlPath.split('?')[0]!.split('#')[0]!).replace(/^\/+/, '');
  } catch {
    return null;
  }
  if (p.includes('\0') || p.split('/').includes('..')) return undefined;
  if (p === '' || p.endsWith('/')) p += 'index.html';
  return site.files.get(p) ?? site.files.get(`${p}.html`) ?? site.files.get(`${p}/index.html`);
}

const LOOPBACK_NAMES = ['localhost', '127.0.0.1', '[::1]'];
const ANY_ADDRESS = new Set(['0.0.0.0', '::', '[::]']);

/**
 * Whether a request's Host header names this preview server. A page on another site can make a
 * browser send requests here under its own name (DNS rebinding) and then read the answers, so
 * only these are served: localhost, 127.0.0.1 and [::1] with the port the server listens on, and
 * the address given with --host. A server listening on every address (0.0.0.0 or ::) is reached
 * by whichever address the machine has, so it also takes any IP address, never a name: a
 * rebinding request always carries the attacker's host name.
 */
export function hostAllowed(header: string | undefined, bound: { host: string; port: number }): boolean {
  const m = /^(\[[0-9a-f:.]+\]|[^:[\]/@\s]+)(?::(\d{1,5}))?$/.exec((header ?? '').toLowerCase());
  if (!m) return false;
  const name = m[1]!;
  if (Number(m[2] ?? 80) !== bound.port) return false;
  const configured = bound.host.toLowerCase();
  if (LOOPBACK_NAMES.includes(name) || name === (configured.includes(':') && !configured.startsWith('[') ? `[${configured}]` : configured)) return true;
  return ANY_ADDRESS.has(configured) && isIP(name.replace(/^\[|\]$/g, '')) !== 0;
}

async function sendFile(res: ServerResponse, entry: Extract<SiteEntry, { kind: 'file' }>, range: string | undefined): Promise<void> {
  const { size } = await stat(entry.file);
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : size - Number(m[2]);
    let end = m[1] && m[2] ? Number(m[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(end, size - 1);
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': entry.type,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    });
    createReadStream(entry.file, { start, end }).on('error', () => res.destroy()).pipe(res);
    return;
  }
  res.writeHead(200, { 'Content-Type': entry.type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
  createReadStream(entry.file).on('error', () => res.destroy()).pipe(res);
}

export async function startServe(
  ctx: Context,
  root: string,
  opts: { port?: number; host?: string; drafts?: boolean; watch?: boolean },
): Promise<ServeHandle> {
  await ensureManifest(root);
  let site: Site = { files: new Map() };
  const clients = new Set<ServerResponse>();
  let building: Promise<void> | null = null;
  let again = false;

  const rebuild = async (): Promise<void> => {
    if (building) {
      again = true;
      return building;
    }
    building = (async () => {
      do {
        again = false;
        const started = Date.now();
        try {
          const result = await compileSite(root, Boolean(opts.drafts), true);
          site = result.site;
          printDiagnostics(ctx, result.build.diagnostics);
          ctx.err(`${new Date().toLocaleTimeString()} built ${result.build.pages.length} pages in ${Date.now() - started} ms: ${summary(result)}\n`);
          for (const c of clients) c.write('data: reload\n\n');
        } catch (err) {
          ctx.err(`build failed: ${err instanceof Error ? err.message : String(err)}\n`);
        }
      } while (again);
    })();
    try {
      await building;
    } finally {
      building = null;
    }
  };
  await rebuild();

  let bound = { host: opts.host ?? '127.0.0.1', port: opts.port ?? 8000 };
  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    if (!hostAllowed(req.headers.host, bound)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Forbidden: open the preview at the address "arksaw-docs serve" printed\n');
      return;
    }
    const url = req.url ?? '/';
    if (url === '/__reload') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    const entry = lookup(site, url);
    if (entry === null) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Bad request\n');
      return;
    }
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found\n');
      return;
    }
    if (entry.kind === 'text') {
      res.writeHead(200, { 'Content-Type': entry.type, 'Cache-Control': 'no-store' }).end(entry.body);
      return;
    }
    // A project file is served only while it really is in the project (it may have become a
    // symbolic link since the build).
    const inProject = entry.rel === undefined ? Promise.resolve(true) : new ProjectBounds(root).escape(entry.rel).then((link) => !link);
    const range = req.headers.range;
    void inProject
      .then((ok) => {
        if (ok) return sendFile(res, entry, range);
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found\n');
      })
      .catch(() => {
        if (!res.headersSent) res.writeHead(404).end();
        else res.destroy();
      });
  };
  // Nothing a request does may take the preview down.
  const server = createServer((req, res) => {
    try {
      handle(req, res);
    } catch (err) {
      ctx.err(`request failed: ${err instanceof Error ? err.message : String(err)}\n`);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Internal error\n');
      else res.destroy();
    }
  });
  server.on('clientError', (_err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    else socket.destroy();
  });
  const host = bound.host;
  const wanted = opts.port ?? 8000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      // Whatever already listens there keeps answering, so a browser on this address shows another
      // project's preview. Say so, rather than leave a stack trace to be read as a start.
      if (err.code === 'EADDRINUSE') {
        reject(new CliError(`port ${wanted} on ${host} is already in use, so nothing was started: whatever answers there is not this project. Pass another port, e.g. "arksaw-docs serve --port ${wanted + 1}"`));
      } else reject(err);
    });
    server.listen(wanted, host, () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : bound.port;
  bound = { host, port };
  const url = `http://${host.includes(':') ? `[${host}]` : host}:${port}/`;

  const watchers: FSWatcher[] = [];
  if (opts.watch !== false) {
    let timer: NodeJS.Timeout | null = null;
    const trigger = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void rebuild(), 150);
    };
    const watchPath = (p: string, recursive: boolean) => {
      try {
        watchers.push(watch(p, { recursive }, trigger));
      } catch {
        /* folder missing: nothing to watch */
      }
    };
    const build = await compileProject(root).catch(() => null);
    watchPath(path.join(root, MANIFEST_FILE), false);
    for (const folder of [build?.manifest.docs ?? 'docs', build?.manifest.updates ?? 'updates']) {
      watchPath(path.join(root, folder), true);
    }
  }

  return {
    url,
    server,
    rebuild,
    close: async () => {
      for (const w of watchers) w.close();
      for (const c of clients) c.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export async function serveCommand(ctx: Context, root: string, opts: { port?: number; host?: string; drafts?: boolean }): Promise<number> {
  const handle = await startServe(ctx, root, opts);
  ctx.err(`serving ${handle.url} (Ctrl+C to stop)\n`);
  await new Promise<void>((resolve) => {
    const stop = () => {
      void handle.close().then(resolve);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  return 0;
}

/** For tests: list a built folder. */
export async function listFiles(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(dir, child)));
    else out.push(child);
  }
  return out.sort();
}
