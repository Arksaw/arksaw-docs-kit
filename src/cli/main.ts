import { Command, CommanderError, InvalidArgumentError, Option } from 'commander';
import { loginCommand, logoutCommand } from './auth';
import { checkCommand } from './check';
import { CliError, defaultContext, projectRoot, siteUrl, type Context } from './context';
import { mediaPushCommand } from './media';
import { migrateCommand } from './migrate';
import { newCommand } from './new';
import { buildCommand, serveCommand } from './preview';
import { publishCommand } from './publish';

declare const __VERSION__: string | undefined;

function int(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError('expected a whole number');
  return n;
}

/** Run the CLI with `argv` (without "node" and the script). Returns the exit code. */
export async function runCli(argv: string[], ctx: Context = defaultContext()): Promise<number> {
  let code = 0;
  const program = new Command('arksaw-docs');
  program
    .description('Check, preview, scaffold and publish Arksaw project docs.')
    .version(typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0-dev', '-v, --version')
    .option('-d, --dir <path>', 'project folder holding arksaw.yaml', '.')
    .option('--site <url>', 'site URL (default: $ARKSAW_SITE or https://projects.arksaw.com)')
    .exitOverride()
    .configureOutput({ writeOut: (s) => ctx.out(s), writeErr: (s) => ctx.err(s) })
    .showHelpAfterError();

  const root = () => projectRoot(ctx, program.opts<{ dir: string }>().dir);
  const site = () => siteUrl(ctx, program.opts<{ site?: string }>().site);

  program
    .command('check')
    .description('compile the docs and report every problem; exits 1 on any error')
    .option('--drafts', 'include draft pages')
    .action(async (o: { drafts?: boolean }) => {
      code = await checkCommand(ctx, root(), o);
    });

  program
    .command('serve')
    .description('preview the docs locally with live reload')
    .option('-p, --port <port>', 'port', int, 8000)
    .option('--host <host>', 'address to listen on', '127.0.0.1')
    .option('--drafts', 'include draft pages')
    .action(async (o: { port: number; host: string; drafts?: boolean }) => {
      code = await serveCommand(ctx, root(), o);
    });

  program
    .command('build')
    .description('write the preview site to a folder')
    .option('-o, --out <folder>', 'output folder', '_site')
    .option('--drafts', 'include draft pages')
    .action(async (o: { out: string; drafts?: boolean }) => {
      code = await buildCommand(ctx, root(), o);
    });

  program
    .command('new')
    .description("scaffold a page from its section's schema")
    .argument('<section>', 'section folder inside the docs folder, e.g. flight-tests ("." for the top level)')
    .argument('<title>', 'page title')
    .action(async (section: string, title: string) => {
      code = await newCommand(ctx, root(), section, title);
    });

  program
    .command('migrate')
    .description("convert docs written for Marionette's Python builder, in place")
    .option('--docs <folder>', 'docs folder (default: from arksaw.yaml, else docs)')
    .option('-n, --dry-run', 'report what would change without writing')
    .action(async (o: { docs?: string; dryRun?: boolean }) => {
      code = await migrateCommand(ctx, root(), o);
    });

  program
    .command('login')
    .description('log in to the site from this machine (device login)')
    .action(async () => {
      code = await loginCommand(ctx, site());
    });

  program
    .command('logout')
    .description('forget the stored login for the site')
    .action(async () => {
      code = await logoutCommand(ctx, site());
    });

  program
    .command('publish')
    .description('check, then upload the docs to the site and wait for the build')
    .option('--token <token>', 'API token (default: $ARKSAW_TOKEN, GitHub OIDC in Actions, else the stored login)')
    .option('--commit <sha>', 'commit to label the build with (default: $GITHUB_SHA or git HEAD)')
    .addOption(new Option('--poll-interval <ms>', 'status poll interval').argParser(int).hideHelp())
    .addOption(new Option('--timeout <ms>', 'give up waiting after this long').argParser(int).hideHelp())
    .action(async (o: { token?: string; commit?: string; pollInterval?: number; timeout?: number }) => {
      code = await publishCommand(ctx, root(), site(), o);
    });

  const media = program.command('media').description('large media stored on the site');
  media
    .command('push')
    .description('upload a media file, write its .ref pointer and git-ignore the original')
    .argument('<file>', 'image or video file')
    .option('--token <token>', 'CLI token (default: $ARKSAW_TOKEN, else the stored login)')
    .action(async (file: string, o: { token?: string }) => {
      code = await mediaPushCommand(ctx, root(), site(), file, o);
    });

  try {
    await program.parseAsync(argv, { from: 'user' });
  } catch (err) {
    if (err instanceof CommanderError) {
      return err.exitCode === 0 || err.code === 'commander.helpDisplayed' || err.code === 'commander.version' ? 0 : 2;
    }
    if (err instanceof CliError) {
      ctx.err(`error: ${err.message}\n`);
      return err.exitCode;
    }
    ctx.err(`error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    return 1;
  }
  return code;
}
