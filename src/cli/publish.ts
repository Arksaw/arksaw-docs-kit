// `arksaw-docs publish`: check, pack, authenticate, upload, poll the build.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cleanLine } from '../client/safe';
import type { Diagnostic } from '../types';
import { formatDiagnostic } from '../util';
import { describeError, NetworkError, publishToken, readError, request } from './api';
import { packBundle } from './bundle';
import { printDiagnostics, runCheck, summary } from './check';
import { CliError, type Context } from './context';

const run = promisify(execFile);

async function git(root: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run('git', args, { cwd: root });
    return stdout.trim();
  } catch {
    return null;
  }
}

export interface PublishOptions {
  token?: string;
  commit?: string;
  pollInterval?: number;
  timeout?: number;
}

interface BuildStatus {
  buildId: string;
  status: 'queued' | 'compiling' | 'processing_media' | 'live' | 'failed';
  commit?: string;
  diagnostics?: Diagnostic[];
  url?: string | null;
}

export async function publishCommand(ctx: Context, root: string, site: string, opts: PublishOptions): Promise<number> {
  // 1. Check first; never publish a project with errors.
  const check = await runCheck(root);
  printDiagnostics(ctx, check.diagnostics);
  if (check.errors) {
    ctx.err(`not publishing: ${summary(check)}\n`);
    return 1;
  }

  // 2. Which commit this is.
  const commit = opts.commit ?? ctx.env.GITHUB_SHA ?? (await git(root, ['rev-parse', 'HEAD']));
  if (!commit || !/^[0-9a-f]{40}$/.test(commit)) {
    throw new CliError('cannot tell which commit this is; run inside a git repository or pass --commit <sha>');
  }
  const ref = ctx.env.GITHUB_REF ?? (await git(root, ['symbolic-ref', '-q', 'HEAD'])) ?? undefined;
  if (!ctx.env.GITHUB_SHA) {
    const dirty = await git(root, ['status', '--porcelain', '--', 'arksaw.yaml', check.build.manifest.docs, check.build.manifest.updates]);
    if (dirty) ctx.err('warning: the docs have uncommitted changes; the bundle is the working tree, labelled with HEAD\n');
  }

  // 3. Pack, then authenticate (an OIDC token is short-lived, so get it just before uploading).
  const bundle = await packBundle(root, check.plan);
  const { token, source } = await publishToken(ctx, site, opts.token);
  ctx.err(`publishing ${check.build.manifest.project.slug} at ${commit.slice(0, 12)} to ${site} (${(bundle.length / 1024).toFixed(0)} KB, ${check.plan.files.length} files, token from ${source})\n`);

  const headers: Record<string, string> = { 'Content-Type': 'application/gzip', 'X-Arksaw-Commit': commit };
  if (ref) headers['X-Arksaw-Ref'] = ref;
  const res = await request(ctx, site, 'POST', '/publish', { token, body: bundle, headers });
  if (res.status !== 202) {
    const e = await readError(res);
    const hint =
      e.status === 401 && source === 'login'
        ? ' (run "arksaw-docs login")'
        : e.error === 'not_registered'
          ? ' (the site has no registration for this repository)'
          : e.error === 'wrong_branch'
            ? ' (publish from the registered branch)'
            : e.error === 'untrusted_event'
              ? ' (publish only from push or workflow_dispatch runs, never pull_request_target, issue_comment or workflow_run)'
              : e.error === 'busy'
                ? ' (another publish for this project is running; run again when it has finished)'
                : '';
    throw new CliError(`publish rejected: ${describeError(e)}${hint}`);
  }
  const accepted = (await res.json().catch(() => null)) as { buildId?: unknown; statusUrl?: unknown } | null;
  if (!accepted || typeof accepted.buildId !== 'string' || !accepted.buildId || (accepted.statusUrl !== undefined && typeof accepted.statusUrl !== 'string')) {
    throw new CliError('the site accepted the bundle but returned an unexpected response');
  }
  // From here on the build id and the status URL are printed: what the site sent, made safe.
  const buildId = cleanLine(accepted.buildId);
  ctx.err(`build ${buildId} accepted\n`);

  // 4. Poll until live or failed. Network errors, 5xx and 429 are retried with backoff until
  // the deadline; an expired GitHub OIDC token is replaced once.
  const interval = opts.pollInterval ?? 2000;
  const deadline = Date.now() + (opts.timeout ?? 30 * 60 * 1000);
  let last = '';
  let failures = 0;
  let refreshed = false;
  let pollToken = token;
  const statusUrl = new URL((accepted.statusUrl as string | undefined) || `/api/v1/builds/${encodeURIComponent(accepted.buildId)}`, `${site}/`).toString();
  const giveUp = () => new CliError(`gave up waiting for build ${buildId}; it may still finish (${cleanLine(statusUrl)})`);
  for (;;) {
    let poll: Response | null = null;
    try {
      poll = await request(ctx, site, 'GET', statusUrl, { token: pollToken });
    } catch (err) {
      if (!(err instanceof NetworkError)) throw err;
    }
    if (poll && poll.status === 401 && source === 'github-oidc' && !refreshed) {
      refreshed = true;
      pollToken = (await publishToken(ctx, site, opts.token)).token;
      continue;
    }
    if (!poll || poll.status >= 500 || poll.status === 429) {
      failures++;
      const why = poll ? `${poll.status}` : 'no connection';
      if (Date.now() > deadline) throw giveUp();
      const wait = Math.min(30_000, interval * 2 ** Math.min(failures, 5));
      ctx.err(`  status check failed (${why}); retrying in ${Math.round(wait / 1000)} s\n`);
      await ctx.sleep(wait);
      continue;
    }
    if (!poll.ok) throw new CliError(`cannot read the build status: ${describeError(await readError(poll))}`);
    failures = 0;
    refreshed = false;
    const status = parseBuildStatus(await poll.json().catch(() => null));
    if (!status) throw new CliError(`the site returned an unexpected build status response from ${cleanLine(statusUrl)}`);
    if (status.status !== last && status.status !== 'live') {
      ctx.err(`  ${status.status.replace('_', ' ')}\n`);
      last = status.status;
    }
    if (status.status === 'live' || status.status === 'failed') {
      for (const d of status.diagnostics) ctx.out(`${formatDiagnostic(d)}\n`);
      if (status.status === 'failed') {
        ctx.err(`build ${status.buildId} failed; the live docs are unchanged\n`);
        return 1;
      }
      ctx.err(`live${status.url ? `: ${status.url}` : ''}\n`);
      return 0;
    }
    if (Date.now() > deadline) throw giveUp();
    await ctx.sleep(interval);
  }
}

const STATUSES = new Set(['queued', 'compiling', 'processing_media', 'live', 'failed']);

/**
 * Validate a build status response; null when it is not one. Malformed diagnostics are dropped.
 * The build id and URL are made safe to print here; diagnostics by formatDiagnostic.
 */
export function parseBuildStatus(body: unknown): (Required<Pick<BuildStatus, 'buildId' | 'status'>> & { diagnostics: Diagnostic[]; url?: string }) | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (typeof b.status !== 'string' || !STATUSES.has(b.status)) return null;
  const diagnostics = Array.isArray(b.diagnostics)
    ? (b.diagnostics as unknown[]).filter((d): d is Diagnostic => {
        if (!d || typeof d !== 'object') return false;
        const x = d as Record<string, unknown>;
        return (x.severity === 'error' || x.severity === 'warning') && typeof x.code === 'string' && typeof x.message === 'string' && typeof x.file === 'string' && (x.line === undefined || typeof x.line === 'number');
      })
    : [];
  return {
    buildId: typeof b.buildId === 'string' ? cleanLine(b.buildId) : '',
    status: b.status as BuildStatus['status'],
    diagnostics,
    ...(typeof b.url === 'string' ? { url: cleanLine(b.url) } : {}),
  };
}
