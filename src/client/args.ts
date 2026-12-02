// A small argument parser for the read commands. The browser terminal cannot use commander, so
// the client owns parsing: `--name value`, `--name=value`, `-x value`, flags, `--` and `-h`.

export interface OptionSpec {
  /** Long name without dashes, e.g. "project". */
  name: string;
  short?: string;
  /** Placeholder for a value, e.g. "slug"; absent for a flag. */
  value?: string;
  /** Parse the value as a whole number in this range. */
  int?: { min: number; max: number };
  description: string;
}

export interface ArgumentSpec {
  name: string;
  required: boolean;
  /** Takes every remaining positional argument (the last argument only). */
  variadic?: boolean;
  description: string;
}

export interface CommandSpec {
  /** The words that name the command, e.g. "docs ls". */
  name: string;
  summary: string;
  /** One line, e.g. "docs ls <slug> [--long]". */
  usage: string;
  arguments: ArgumentSpec[];
  options: OptionSpec[];
  /** Extra help text. */
  details?: string;
}

export class UsageError extends Error {}

export interface Parsed {
  args: Record<string, string | undefined>;
  options: Record<string, string | number | boolean | undefined>;
  help: boolean;
}

export function parseArgs(spec: CommandSpec, argv: string[]): Parsed {
  const positionals: string[] = [];
  const options: Parsed['options'] = {};
  let help = false;
  const byName = new Map(spec.options.map((o) => [o.name, o]));
  const byShort = new Map(spec.options.filter((o) => o.short).map((o) => [o.short!, o]));

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a === '-h' || a === '--help') {
      help = true;
      continue;
    }
    if (!a.startsWith('-') || a === '-' || /^-\d/.test(a)) {
      positionals.push(a);
      continue;
    }
    let name: string;
    let inline: string | undefined;
    let opt: OptionSpec | undefined;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      name = eq < 0 ? a.slice(2) : a.slice(2, eq);
      inline = eq < 0 ? undefined : a.slice(eq + 1);
      opt = byName.get(name);
    } else {
      name = a.slice(1);
      opt = byShort.get(name);
    }
    if (!opt) throw new UsageError(`unknown option ${a.split('=')[0]}`);
    if (!opt.value) {
      if (inline !== undefined) throw new UsageError(`--${opt.name} takes no value`);
      options[opt.name] = true;
      continue;
    }
    const value = inline ?? argv[++i];
    if (value === undefined) throw new UsageError(`--${opt.name} needs a value (<${opt.value}>)`);
    if (opt.int) {
      const n = Number(value);
      if (!/^\d+$/.test(value) || n < opt.int.min || n > opt.int.max) {
        throw new UsageError(`--${opt.name} must be a whole number from ${opt.int.min} to ${opt.int.max}`);
      }
      options[opt.name] = n;
    } else {
      options[opt.name] = value;
    }
  }

  const args: Parsed['args'] = {};
  if (help) return { args, options, help };
  let k = 0;
  for (const arg of spec.arguments) {
    if (arg.variadic) {
      const rest = positionals.slice(k);
      k = positionals.length;
      if (rest.length) args[arg.name] = rest.join(' ');
    } else if (k < positionals.length) {
      args[arg.name] = positionals[k++];
    }
    if (arg.required && args[arg.name] === undefined) throw new UsageError(`missing <${arg.name}>`);
  }
  if (k < positionals.length) throw new UsageError(`unexpected argument ${JSON.stringify(positionals[k])}`);
  return { args, options, help };
}

export function commandHelp(spec: CommandSpec, program: string): string {
  const pre = program ? `${program} ` : '';
  const lines = [`usage: ${pre}${spec.usage}`, '', spec.summary];
  if (spec.details) lines.push('', spec.details);
  if (spec.arguments.length) {
    lines.push('', 'arguments:');
    const w = Math.max(...spec.arguments.map((a) => a.name.length + 2));
    for (const a of spec.arguments) lines.push(`  ${`<${a.name}>`.padEnd(w)}  ${a.description}`);
  }
  const opts = spec.options.map((o) => [`${o.short ? `-${o.short}, ` : ''}--${o.name}${o.value ? ` <${o.value}>` : ''}`, o.description] as const);
  opts.push(['-h, --help', 'show this help']);
  const w = Math.max(...opts.map(([f]) => f.length));
  lines.push('', 'options:', ...opts.map(([f, d]) => `  ${f.padEnd(w)}  ${d}`));
  return `${lines.join('\n')}\n`;
}
