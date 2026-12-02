// `arksaw-docs publish`: check, pack, authenticate, upload, poll the build.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Diagnostic } from '../types';
import { formatDiagnostic } from '../util';
import { describeError, publishToken, readError, request } from './api';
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
            : '';
    throw new CliError(`publish rejected: ${describeError(e)}${hint}`);
  }
  const accepted = (await res.json()) as { buildId: string; statusUrl: string };
  ctx.err(`build ${accepted.buildId} accepted\n`);

  // 4. Poll until live or failed.
  const interval = opts.pollInterval ?? 2000;
  const deadline = Date.now() + (opts.timeout ?? 30 * 60 * 1000);
  let last = '';
  const statusUrl = new URL(accepted.statusUrl || `/api/v1/builds/${accepted.buildId}`, `${site}/`).toString();
  for (;;) {
    const poll = await request(ctx, site, 'GET', statusUrl, { token });
    if (!poll.ok) throw new CliError(`cannot read the build status: ${describeError(await readError(poll))}`);
    const status = (await poll.json()) as BuildStatus;
    if (status.status !== last && status.status !== 'live') {
      ctx.err(`  ${status.status.replace('_', ' ')}\n`);
      last = status.status;
    }
    if (status.status === 'live' || status.status === 'failed') {
      const diags = status.diagnostics ?? [];
      for (const d of diags) ctx.out(`${formatDiagnostic(d)}\n`);
      if (status.status === 'failed') {
        ctx.err(`build ${status.buildId} failed; the live docs are unchanged\n`);
        return 1;
      }
      ctx.err(`live${status.url ? `: ${status.url}` : ''}\n`);
      return 0;
    }
    if (Date.now() > deadline) throw new CliError(`gave up waiting for build ${accepted.buildId}; it may still finish (${statusUrl})`);
    await ctx.sleep(interval);
  }
}
