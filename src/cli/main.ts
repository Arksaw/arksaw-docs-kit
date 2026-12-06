import { Command, CommanderError, InvalidArgumentError, Option } from 'commander';
import { loginCommand, logoutCommand } from './auth';
import { checkCommand } from './check';
import { initCommand } from './init';
import { skillsInstallCommand, skillsListCommand, skillsRemoveCommand } from './skills';
import { CliError, defaultContext, projectRoot, siteUrl, type Context } from './context';
import { mediaPushCommand } from './media';
import { migrateCommand } from './migrate';
import { newCommand } from './new';
import { buildCommand, serveCommand } from './preview';
import { publishCommand } from './publish';
import { readArgv, readCommand } from './read';
import { readCommands } from '../client';
import { cleanOutput } from '../client/safe';

declare const __VERSION__: string | undefined;

function int(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError('expected a whole number');
  return n;
}

/**
 * The last filter before the terminal for every command that is not a read command (those have
 * their own): whatever a command prints (a site's answer, a file name, an error from below), no
 * escape sequence or other control character reaches the terminal. Newline and tab pass; so does
 * the carriage return that starts a redrawn progress line on a terminal.
 */
function guarded(ctx: Context): Context {
  const err = (t: string) => (ctx.tty && t.startsWith('\r') ? `\r${cleanOutput(t.slice(1), false)}` : cleanOutput(t, false));
  return { ...ctx, out: (t) => ctx.out(cleanOutput(t, false)), err: (t) => ctx.err(err(t)) };
}

/** Run the CLI with `argv` (without "node" and the script). Returns the exit code. */
export async function runCli(argv: string[], io: Context = defaultContext()): Promise<number> {
  const read = readArgv(argv);
  if (read) {
    try {
      return await readCommand(io, read);
    } catch (err) {
      io.err(cleanOutput(`error: ${err instanceof Error ? err.message : String(err)}\n`, false));
      return err instanceof CliError ? err.exitCode : 1;
    }
  }
  const ctx = guarded(io);
  let code = 0;
  const program = new Command('arksaw-docs');
  program
    .description('Check, preview, scaffold and publish Arksaw project docs.')
    .version(typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0-dev', '-v, --version')
    .option('-d, --dir <path>', 'project folder holding arksaw.yaml', '.')
    .option('--site <url>', 'site URL (default: $ARKSAW_SITE or https://projects.arksaw.com)')
    .exitOverride()
    .configureOutput({ writeOut: (s) => ctx.out(s), writeErr: (s) => ctx.err(s) })
    .showHelpAfterError()
    .addHelpText(
      'after',
      `\nRead commands (published docs across projects; public projects need no login):\n${readCommands
        .map((c) => `  ${c.usage.replace(/ \[--json\]$/, '')}`)
        .join('\n')}\nEach takes --json and --site <url>; "arksaw-docs <command> --help" explains one.\n`,
    );

  const root = () => projectRoot(ctx, program.opts<{ dir: string }>().dir);
  const site = () => siteUrl(ctx, program.opts<{ site?: string }>().site);

  program
    .command('check')
    .description('compile the docs and report every problem; exits 1 on any error, or when the installed skills do not match this kit')
    .option('--drafts', 'include draft pages')
    .option('--no-skills', 'do not fail when the project\'s Claude Code skills are older than this kit, missing or retired')
    .action(async (o: { drafts?: boolean; skills?: boolean }) => {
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

  const media = program
    .command('media')
    .description('large media stored on the site')
    .addHelpText('after', '\nRead commands: media ls <slug> [--orphaned], media history <slug> <kind>/<asset-slug>\n');
  media
    .command('push')
    .description('upload a media file, write its .ref pointer and git-ignore the original')
    .argument('<file>', 'image or video file')
    .option('--token <token>', 'CLI token (default: $ARKSAW_TOKEN, else the stored login)')
    .action(async (file: string, o: { token?: string }) => {
      code = await mediaPushCommand(ctx, root(), site(), file, o);
    });

  program
    .command('init')
    .description('start docs in a project that has none: arksaw.yaml, docs/, updates/, the workflow')
    .option('--slug <slug>', 'project slug (default: from the folder name)')
    .option('--name <name>', 'project name (default: from the folder name)')
    .option('--description <text>', 'one line about the project')
    .option('--started <date>', 'ISO start date (default: today)')
    .option('--section <folder>', 'the starter section folder', 'guides')
    .option('--branch <branch>', 'the branch that publishes (default: the remote default branch, else main)')
    .action(async (o: { slug?: string; name?: string; description?: string; started?: string; section?: string; branch?: string }) => {
      code = await initCommand(ctx, root(), o);
    });

  const skills = program.command('skills').description('Claude Code skills for working on these docs');
  skills
    .command('install')
    .description('install or update the kit skills in .claude/skills/')
    .option('--force', 'replace skills that were edited by hand')
    .action(async (o: { force?: boolean }) => {
      code = await skillsInstallCommand(ctx, root(), o);
    });
  skills
    .command('list')
    .description('list the kit skills and their state in this project')
    .action(async () => {
      code = await skillsListCommand(ctx, root());
    });
  skills
    .command('remove')
    .description('remove the kit skills (never skills the kit did not install)')
    .option('--force', 'also remove skills that were edited by hand')
    .action(async (o: { force?: boolean }) => {
      code = await skillsRemoveCommand(ctx, root(), o);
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
