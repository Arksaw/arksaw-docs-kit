// The read commands in the binary (CONTRACT.md section 9): `arksaw-docs projects`, `docs ls`,
// `docs read`, `search` and the rest run the browser-safe implementation in src/client with Node's
// fetch, the site from --site / $ARKSAW_SITE, and a token only when one is at hand: never one
// meant for another site.

import { ApiError, createClient, isReadCommand, runReadCommand, type Client, type CommandIo } from '../client';
import { storedToken } from './api';
import { siteUrl, type Context } from './context';

declare const __VERSION__: string | undefined;

type TokenSource = 'env' | 'login' | 'none' | 'expired-login';

/**
 * The read command in `argv` (the binary's arguments), or null when it is not one. Leading global
 * options are taken off; a global --site is passed to the command.
 */
export function readArgv(argv: string[]): string[] | null {
  let i = 0;
  const site: string[] = [];
  while (i < argv.length) {
    const a = argv[i]!;
    if (a === '-d' || a === '--dir') i += 2;
    else if (a.startsWith('--dir=')) i += 1;
    else if (a === '--site' && i + 1 < argv.length) {
      site.push('--site', argv[i + 1]!);
      i += 2;
    } else if (a.startsWith('--site=')) {
      site.push(a);
      i += 1;
    } else break;
  }
  const rest = argv.slice(i);
  // "help" alone stays commander's (it lists the read commands too); "help <read command>" is ours.
  if (rest[0] === 'help') return rest.length > 1 && isReadCommand(rest.slice(1)) ? [...site, ...rest] : null;
  return isReadCommand(rest) ? [...site, ...rest] : null;
}

/**
 * The token for reading `site`: $ARKSAW_TOKEN when `site` is the selected site ($ARKSAW_SITE, else
 * the default), never a different --site; else the stored login for exactly that site; else none.
 */
async function readToken(ctx: Context, site: string, selected: string | null): Promise<{ token?: string; source: TokenSource }> {
  if (ctx.env.ARKSAW_TOKEN && site === selected) return { token: ctx.env.ARKSAW_TOKEN, source: 'env' };
  const stored = await storedToken(site);
  if (!stored) return { source: 'none' };
  if ('expired' in stored) return { source: 'expired-login' };
  return { token: stored.token, source: 'login' };
}

export async function readCommand(ctx: Context, argv: string[]): Promise<number> {
  const program = ctx.env.npm_command === 'exec' ? 'npx arksaw-docs' : 'arksaw-docs';
  const sources = new WeakMap<Client, TokenSource>();
  const userAgent = `arksaw-docs/${typeof __VERSION__ === 'string' ? __VERSION__ : 'dev'}`;
  const nodeFetch: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('User-Agent', userAgent);
    return ctx.fetch(input, { ...init, headers });
  };

  let selected: string | null = null;
  try {
    selected = siteUrl(ctx);
  } catch {
    /* reported when a command needs the default site */
  }
  const connect = async (raw?: string): Promise<Client> => {
    const site = siteUrl(ctx, raw);
    const { token, source } = await readToken(ctx, site, selected);
    const client = createClient({ baseUrl: site, fetch: nodeFetch, ...(token ? { token } : {}) });
    sources.set(client, source);
    return client;
  };

  const explain = (err: ApiError, client: Client): string | undefined => {
    const source = sources.get(client) ?? 'none';
    if (err.status === 401) {
      if (source === 'env') return 'ARKSAW_TOKEN is invalid or expired: unset it to read public projects, or set a current CLI token';
      return `the stored login for ${client.baseUrl} is invalid or expired: run "${program} logout" to read public projects without it, or "${program} login" to renew it`;
    }
    if (err.status === 404 && source === 'expired-login') {
      return `your login to ${client.baseUrl} has expired, so private projects are hidden; run "${program} login" to read them`;
    }
    return undefined;
  };

  // The default site's client; an invalid $ARKSAW_SITE fails only a command that needs it, not --help.
  let client: Client | undefined;
  let failure: unknown;
  try {
    client = await connect();
  } catch (err) {
    failure = err;
  }
  const io: CommandIo = {
    get client(): Client {
      if (!client) throw failure;
      return client;
    },
    stdout: (t) => ctx.out(t),
    stderr: (t) => ctx.err(t),
    columns: ctx.outTty ? ctx.columns : undefined,
    color: Boolean(ctx.outTty) && !('NO_COLOR' in ctx.env) && ctx.env.TERM !== 'dumb',
    terminal: Boolean(ctx.outTty),
    program,
    connect,
    explain,
  };
  return runReadCommand(argv, io);
}
