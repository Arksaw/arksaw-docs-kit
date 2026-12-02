// HTTP calls to the site's API (CONTRACT.md section 6) and the stored CLI credentials.

import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { CliError, type Context } from './context';

export const API = '/api/v1';

export interface ApiError {
  status: number;
  error: string;
  message: string;
}

export async function readError(res: Response): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  const b = (body ?? {}) as { error?: unknown; message?: unknown };
  return {
    status: res.status,
    error: typeof b.error === 'string' ? b.error : `http_${res.status}`,
    message: typeof b.message === 'string' ? b.message : res.statusText || 'request failed',
  };
}

export function describeError(e: ApiError): string {
  return `${e.status} ${e.error}: ${e.message}`;
}

export async function request(
  ctx: Context,
  site: string,
  method: string,
  pathOrUrl: string,
  opts: { token?: string; json?: unknown; body?: Uint8Array; headers?: Record<string, string> } = {},
): Promise<Response> {
  const url = /^https?:\/\//.test(pathOrUrl) ? pathOrUrl : `${site}${pathOrUrl.startsWith('/api/') ? '' : API}${pathOrUrl}`;
  if (!url.startsWith(`${site}/`)) throw new CliError(`refusing to send the token to ${new URL(url).origin}, which is not ${site}`);
  const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'arksaw-docs', ...opts.headers };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  } else if (opts.body) {
    body = opts.body as unknown as BodyInit;
  }
  try {
    return await ctx.fetch(url, { method, headers, body });
  } catch (err) {
    const cause = err instanceof Error && 'cause' in err && err.cause instanceof Error ? `: ${err.cause.message}` : '';
    throw new NetworkError(`cannot reach ${site}${cause}`);
  }
}

export class NetworkError extends CliError {}

// ---------------------------------------------------------------- credentials

export interface StoredToken {
  access_token: string;
  token_type: string;
  /** ISO time. */
  expires_at: string;
}

export function configDir(): string {
  return path.join(homedir(), '.config', 'arksaw');
}

export function credentialsFile(): string {
  return path.join(configDir(), 'credentials.json');
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** Write a private JSON file atomically, mode 0600, in a 0700 folder. */
export async function writePrivateJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, file);
}

export async function loadCredentials(): Promise<Record<string, StoredToken>> {
  const data = await readJson<Record<string, StoredToken>>(credentialsFile());
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

export async function saveCredential(site: string, token: StoredToken | null): Promise<void> {
  const all = await loadCredentials();
  if (token) all[site] = token;
  else delete all[site];
  await writePrivateJson(credentialsFile(), all);
}

export async function storedToken(site: string): Promise<{ token: string } | { expired: true } | null> {
  const entry = (await loadCredentials())[site];
  if (!entry?.access_token) return null;
  if (entry.expires_at && Date.parse(entry.expires_at) <= Date.now()) return { expired: true };
  return { token: entry.access_token };
}

// ---------------------------------------------------------------- token sources

export type TokenSource = 'option' | 'env' | 'github-oidc' | 'login';

async function githubOidcToken(ctx: Context, audience: string): Promise<string> {
  const url = ctx.env.ACTIONS_ID_TOKEN_REQUEST_URL!;
  const bearer = ctx.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN!;
  const target = new URL(url);
  target.searchParams.set('audience', audience);
  let res: Response;
  try {
    res = await ctx.fetch(target, { headers: { Authorization: `Bearer ${bearer}`, Accept: 'application/json' } });
  } catch (err) {
    throw new CliError(`cannot request a GitHub OIDC token: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) throw new CliError(`GitHub refused the OIDC token request (${res.status}); the job needs "permissions: id-token: write"`);
  const body = (await res.json().catch(() => null)) as { value?: unknown } | null;
  if (!body || typeof body.value !== 'string') throw new CliError('GitHub returned no OIDC token');
  return body.value;
}

/**
 * The publish token: --token or ARKSAW_TOKEN; inside GitHub Actions, a GitHub OIDC token with the
 * site URL as audience; otherwise the stored CLI login.
 */
export async function publishToken(ctx: Context, site: string, option?: string): Promise<{ token: string; source: TokenSource }> {
  if (option) return { token: option, source: 'option' };
  if (ctx.env.ARKSAW_TOKEN) return { token: ctx.env.ARKSAW_TOKEN, source: 'env' };
  if (ctx.env.GITHUB_ACTIONS === 'true') {
    if (ctx.env.ACTIONS_ID_TOKEN_REQUEST_URL && ctx.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
      return { token: await githubOidcToken(ctx, site), source: 'github-oidc' };
    }
    throw new CliError('running in GitHub Actions without an OIDC token: give the job "permissions: id-token: write" (and contents: read)');
  }
  return { token: await loginToken(site), source: 'login' };
}

/** A CLI token: --token or ARKSAW_TOKEN, else the stored login. */
export async function cliToken(ctx: Context, site: string, option?: string): Promise<string> {
  if (option) return option;
  if (ctx.env.ARKSAW_TOKEN) return ctx.env.ARKSAW_TOKEN;
  return loginToken(site);
}

async function loginToken(site: string): Promise<string> {
  const stored = await storedToken(site);
  if (!stored) throw new CliError(`not logged in to ${site}; run "arksaw-docs login"`);
  if ('expired' in stored) throw new CliError(`your login to ${site} has expired; run "arksaw-docs login"`);
  return stored.token;
}
