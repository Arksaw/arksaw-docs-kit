// A small in-process stand-in for arksaw-site, implementing the endpoints in CONTRACT.md section 6
// closely enough to test the CLI: device login, publish and build status (it really unpacks and
// compiles the bundle with the library), and the resumable media upload.

import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { extract } from 'tar';
import { compileProject } from '../src/index';
import type { Diagnostic } from '../src/types';

export interface FakeBuild {
  buildId: string;
  commit: string;
  ref?: string;
  files: string[];
  diagnostics: Diagnostic[];
  ok: boolean;
  polls: number;
}

export interface FakeUpload {
  uploadId: string;
  filename: string;
  bytes: number;
  sha256: string;
  project: string;
  data: Buffer;
}

export class FakeSite {
  server!: Server;
  url = '';
  /** Valid CLI tokens. */
  cliTokens = new Set<string>();
  /** The OIDC token the fake GitHub endpoint issues, and the audiences it was asked for. */
  oidcToken = 'header.oidc-payload.signature';
  oidcAudiences: string[] = [];
  registeredSlug = 'demo-project';
  builds = new Map<string, FakeBuild>();
  publishes: { auth: string; commit: string; ref?: string }[] = [];
  devices = new Map<string, { polls: number; approve: boolean }>();
  uploads = new Map<string, FakeUpload>();
  assetsBySha = new Map<string, string>();
  chunkSize = 1000;
  /** Destroy the connection on these PATCH call numbers (1-based). */
  failPatches = new Set<number>();
  patchCalls = 0;
  log: string[] = [];
  /** Answer the next N build status polls with 503. */
  statusFailures = 0;
  /** Replace the build status response body. */
  statusBody: unknown = undefined;
  /** Answer every PATCH with 409, reporting the offset the client sent. */
  patchConflictForever = false;
  /** Return this instead of a real asset id. */
  assetIdOverride: string | undefined = undefined;
  /** Answer the next N completes with 409 in_progress. */
  completeInProgress = 0;
  completeCalls = 0;
  statusPolls = 0;

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err: unknown) => {
        if (!res.headersSent) this.json(res, 500, { error: 'internal', message: String(err) });
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', () => resolve()));
    const address = this.server.address();
    this.url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body));
  }

  private async body(req: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
  }

  private bearer(req: IncomingMessage): string {
    return /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.url);
    const p = url.pathname;
    this.log.push(`${req.method} ${p}`);

    // Fake GitHub Actions OIDC token endpoint.
    if (p === '/github-oidc') {
      if (this.bearer(req) !== 'gh-request-token') return this.json(res, 401, { message: 'bad request token' });
      this.oidcAudiences.push(url.searchParams.get('audience') ?? '');
      return this.json(res, 200, { value: this.oidcToken });
    }

    if (req.method === 'POST' && p === '/api/v1/cli/device') {
      const device_code = randomUUID();
      this.devices.set(device_code, { polls: 0, approve: true });
      return this.json(res, 200, {
        device_code,
        user_code: 'ABCD-EFGH',
        verification_uri: `${this.url}/admin/cli`,
        verification_uri_complete: `${this.url}/admin/cli?code=ABCD-EFGH`,
        expires_in: 600,
        interval: 1,
      });
    }
    if (req.method === 'POST' && p === '/api/v1/cli/token') {
      const { device_code } = JSON.parse((await this.body(req)).toString()) as { device_code: string };
      const device = this.devices.get(device_code);
      if (!device) return this.json(res, 400, { error: 'expired_token', message: 'unknown code' });
      device.polls++;
      if (device.polls === 1) return this.json(res, 400, { error: 'authorization_pending', message: 'waiting' });
      if (device.polls === 2) return this.json(res, 400, { error: 'slow_down', message: 'slow down' });
      if (!device.approve) return this.json(res, 400, { error: 'access_denied', message: 'denied' });
      const token = `arksaw_cli_${randomUUID()}`;
      this.cliTokens.add(token);
      return this.json(res, 200, { access_token: token, token_type: 'Bearer', expires_in: 86400 });
    }

    const auth = this.bearer(req);
    const authed = this.cliTokens.has(auth) || auth === this.oidcToken;
    if (!authed) return this.json(res, 401, { error: 'unauthenticated', message: 'no valid token' });

    if (req.method === 'POST' && p === '/api/v1/publish') {
      const commit = String(req.headers['x-arksaw-commit'] ?? '');
      if (req.headers['content-type'] !== 'application/gzip') return this.json(res, 422, { error: 'invalid_bundle', message: 'not gzip' });
      if (!/^[0-9a-f]{40}$/.test(commit)) return this.json(res, 422, { error: 'invalid_bundle', message: 'commit header' });
      const bundle = await this.body(req);
      const dir = await mkdtemp(path.join(tmpdir(), 'fake-site-'));
      try {
        await new Promise<void>((resolve, reject) => {
          Readable.from(bundle).pipe(extract({ cwd: dir, strict: true })).on('finish', resolve).on('error', reject);
        });
        const build = await compileProject(dir);
        if (build.manifest.project.slug !== this.registeredSlug) {
          return this.json(res, 403, { error: 'slug_mismatch', message: `registered as ${this.registeredSlug}` });
        }
        const buildId = randomUUID();
        const ref = req.headers['x-arksaw-ref'] as string | undefined;
        this.publishes.push({ auth, commit, ...(ref ? { ref } : {}) });
        this.builds.set(buildId, {
          buildId,
          commit,
          ...(ref ? { ref } : {}),
          files: await listAll(dir),
          diagnostics: build.diagnostics,
          ok: build.ok,
          polls: 0,
        });
        return this.json(res, 202, { buildId, statusUrl: `/api/v1/builds/${buildId}` });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
    const buildMatch = /^\/api\/v1\/builds\/([^/]+)$/.exec(p);
    if (req.method === 'GET' && buildMatch) {
      this.statusPolls++;
      if (this.statusFailures > 0) {
        this.statusFailures--;
        return this.json(res, 503, { error: 'unavailable', message: 'try later' });
      }
      if (this.statusBody !== undefined) return this.json(res, 200, this.statusBody);
      const b = this.builds.get(buildMatch[1]!);
      if (!b) return this.json(res, 404, { error: 'not_found', message: 'no build' });
      b.polls++;
      const status = b.polls === 1 ? 'compiling' : b.polls === 2 ? 'processing_media' : b.ok ? 'live' : 'failed';
      return this.json(res, 200, {
        buildId: b.buildId,
        status,
        commit: b.commit,
        diagnostics: b.diagnostics,
        url: status === 'live' ? `${this.url}/projects/${this.registeredSlug}/docs` : null,
      });
    }

    // Media uploads: CLI tokens only.
    if (!this.cliTokens.has(auth)) return this.json(res, 403, { error: 'forbidden', message: 'CLI token required' });
    if (req.method === 'POST' && p === '/api/v1/media/uploads') {
      const meta = JSON.parse((await this.body(req)).toString()) as Omit<FakeUpload, 'uploadId' | 'data'>;
      const existing = this.assetsBySha.get(meta.sha256);
      if (existing) return this.json(res, 200, { assetId: existing });
      const uploadId = randomUUID();
      this.uploads.set(uploadId, { ...meta, uploadId, data: Buffer.alloc(0) });
      return this.json(res, 201, { uploadId, chunkSize: this.chunkSize, offset: 0 });
    }
    const up = /^\/api\/v1\/media\/uploads\/([^/]+)(\/complete)?$/.exec(p);
    const upload = up ? this.uploads.get(up[1]!) : undefined;
    if (up && !upload) return this.json(res, 404, { error: 'not_found', message: 'no upload' });
    if (upload && req.method === 'HEAD' && !up![2]) {
      res.writeHead(200, { 'Upload-Offset': String(upload.data.length) }).end();
      return;
    }
    if (upload && req.method === 'PATCH' && !up![2]) {
      this.patchCalls++;
      const data = await this.body(req);
      if (this.failPatches.has(this.patchCalls)) {
        // Keep half the chunk, then drop the connection, as a flaky network would.
        upload.data = Buffer.concat([upload.data, data.subarray(0, Math.floor(data.length / 2))]);
        req.socket.destroy();
        return;
      }
      if (this.patchConflictForever) {
        return this.json(res, 409, { error: 'offset_mismatch', message: 'wrong offset' }, { 'Upload-Offset': String(upload.data.length) });
      }
      if (Number(req.headers['upload-offset']) !== upload.data.length) {
        return this.json(res, 409, { error: 'offset_mismatch', message: 'wrong offset' }, { 'Upload-Offset': String(upload.data.length) });
      }
      if (data.length > 8 * 1024 * 1024) return this.json(res, 413, { error: 'too_large', message: 'chunk too big' });
      upload.data = Buffer.concat([upload.data, data]);
      res.writeHead(204, { 'Upload-Offset': String(upload.data.length) }).end();
      return;
    }
    if (upload && req.method === 'POST' && up![2]) {
      this.completeCalls++;
      if (this.completeInProgress > 0) {
        this.completeInProgress--;
        return this.json(res, 409, { error: 'in_progress', message: 'still verifying' });
      }
      const sha = createHash('sha256').update(upload.data).digest('hex');
      if (upload.data.length !== upload.bytes || sha !== upload.sha256) {
        return this.json(res, 422, { error: 'checksum_mismatch', message: 'size or sha256 differs' });
      }
      const assetId = this.assetIdOverride ?? randomUUID();
      this.assetsBySha.set(sha, assetId);
      return this.json(res, 200, { assetId });
    }
    return this.json(res, 404, { error: 'not_found', message: `${req.method} ${p}` });
  }
}

async function listAll(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listAll(dir, child)));
    else out.push(child);
  }
  return out.sort();
}
