// `build` writes the static preview site to a folder; `serve` serves it with live reload.

import { createReadStream, watch, type FSWatcher } from 'node:fs';
import { cp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import { compileProject } from '../compiler/compile';
import { MANIFEST_FILE } from '../compiler/manifest';
import { buildSite, type Site, type SiteEntry } from '../site/build-site';
import { printDiagnostics, ensureManifest, summary } from './check';
import { CliError, type Context } from './context';

async function compileSite(root: string, drafts: boolean, liveReload: boolean) {
  const build = await compileProject(root, { includeDrafts: drafts });
  const site = await buildSite(build, root, { liveReload });
  const errors = build.diagnostics.filter((d) => d.severity === 'error').length;
  return { build, site, errors, warnings: build.diagnostics.length - errors };
}

export async function buildCommand(ctx: Context, root: string, opts: { out?: string; drafts?: boolean }): Promise<number> {
  await ensureManifest(root);
  const out = path.resolve(ctx.cwd, opts.out ?? '_site');
  const rel = path.relative(out, root);
  if (out === root || !rel.startsWith('..') || out === path.parse(out).root) {
    throw new CliError(`refusing to write the site to ${out}: it would contain the project`);
  }
  const { build, site, errors, warnings } = await compileSite(root, Boolean(opts.drafts), false);
  printDiagnostics(ctx, build.diagnostics);
  await rm(out, { recursive: true, force: true });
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

function lookup(site: Site, urlPath: string): SiteEntry | undefined {
  let p = decodeURIComponent(urlPath.split('?')[0]!.split('#')[0]!).replace(/^\/+/, '');
  if (p.includes('\0') || p.split('/').includes('..')) return undefined;
  if (p === '' || p.endsWith('/')) p += 'index.html';
  return site.files.get(p) ?? site.files.get(`${p}.html`) ?? site.files.get(`${p}/index.html`);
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
    createReadStream(entry.file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { 'Content-Type': entry.type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
  createReadStream(entry.file).pipe(res);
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

  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/__reload') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    const entry = lookup(site, url);
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found\n');
      return;
    }
    if (entry.kind === 'text') {
      res.writeHead(200, { 'Content-Type': entry.type, 'Cache-Control': 'no-store' }).end(entry.body);
      return;
    }
    sendFile(res, entry, req.headers.range).catch(() => {
      if (!res.headersSent) res.writeHead(404).end();
    });
  });
  const host = opts.host ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 8000, host, () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : opts.port;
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
