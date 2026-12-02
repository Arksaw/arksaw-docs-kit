import path from 'node:path';

/** Everything a command touches outside its arguments, so tests can run commands in-process. */
export interface Context {
  cwd: string;
  env: NodeJS.ProcessEnv;
  out: (text: string) => void;
  err: (text: string) => void;
  /** True when stderr is a terminal (progress bars redraw in place). */
  tty: boolean;
  /** True when stdout is a terminal, and its width (read commands colour and wrap only then). */
  outTty?: boolean;
  columns?: number;
  fetch: typeof fetch;
  /** Milliseconds; tests shorten it. */
  sleep: (ms: number) => Promise<void>;
}

export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
  }
}

export function defaultContext(): Context {
  return {
    cwd: process.cwd(),
    env: process.env,
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    tty: Boolean(process.stderr.isTTY),
    outTty: Boolean(process.stdout.isTTY),
    columns: process.stdout.isTTY ? process.stdout.columns : undefined,
    fetch: globalThis.fetch.bind(globalThis),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

export const DEFAULT_SITE = 'https://projects.arksaw.com';

/** Site URL from --site, ARKSAW_SITE, or the default; normalised without a trailing slash. */
export function siteUrl(ctx: Context, option?: string): string {
  const raw = option ?? ctx.env.ARKSAW_SITE ?? DEFAULT_SITE;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CliError(`invalid site URL ${JSON.stringify(raw)}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new CliError(`site URL must be http(s): ${raw}`);
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new CliError(`refusing to send credentials over plain http to ${url.host}; use https`);
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export function projectRoot(ctx: Context, dir?: string): string {
  return path.resolve(ctx.cwd, dir ?? '.');
}
