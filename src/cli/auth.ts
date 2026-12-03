// `login` (device flow, CONTRACT.md section 6) and `logout`.

import { cleanLine } from '../client/safe';
import { describeError, loadCredentials, readError, request, saveCredential } from './api';
import { CliError, type Context } from './context';

interface DeviceStart {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

export async function loginCommand(ctx: Context, site: string): Promise<number> {
  const res = await request(ctx, site, 'POST', '/cli/device', { json: {} });
  if (!res.ok) throw new CliError(`could not start the login: ${describeError(await readError(res))}`);
  const start = (await res.json()) as DeviceStart;
  if (!start.device_code || !start.user_code) throw new CliError('the site returned an invalid device login response');

  // The code and the address come from the site: printed as one clean line each.
  const page = start.verification_uri_complete || start.verification_uri;
  ctx.err(`To log in, open this page and approve the code ${cleanLine(String(start.user_code))}:\n\n  ${cleanLine(String(page ?? ''))}\n\nWaiting for approval...\n`);
  let interval = Math.max(1, Number(start.interval) || 5) * 1000;
  const deadline = Date.now() + Math.max(1, Number(start.expires_in) || 600) * 1000;

  while (Date.now() < deadline) {
    await ctx.sleep(interval);
    const poll = await request(ctx, site, 'POST', '/cli/token', { json: { device_code: start.device_code } });
    if (poll.ok) {
      const token = (await poll.json()) as { access_token?: string; token_type?: string; expires_in?: number };
      if (!token.access_token) throw new CliError('the site returned no access token');
      const expiresIn = Number(token.expires_in) || 24 * 3600;
      await saveCredential(site, {
        access_token: token.access_token,
        token_type: token.token_type ?? 'Bearer',
        expires_at: new Date(Date.now() + expiresIn * 1000).toISOString(),
      });
      ctx.err(`Logged in to ${site}. The token expires in ${Math.round(expiresIn / 3600)} hours.\n`);
      return 0;
    }
    const e = await readError(poll);
    if (e.error === 'authorization_pending') continue;
    if (e.error === 'slow_down') {
      interval += 5000;
      continue;
    }
    if (e.error === 'access_denied') throw new CliError('the login was denied');
    if (e.error === 'expired_token') throw new CliError('the login code expired; run "arksaw-docs login" again');
    throw new CliError(`login failed: ${describeError(e)}`);
  }
  throw new CliError('the login code expired; run "arksaw-docs login" again');
}

export async function logoutCommand(ctx: Context, site: string): Promise<number> {
  const all = await loadCredentials();
  if (!all[site]) {
    ctx.err(`not logged in to ${site}\n`);
    return 0;
  }
  await saveCredential(site, null);
  ctx.err(`logged out of ${site}\n`);
  return 0;
}
