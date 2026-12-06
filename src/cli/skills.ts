// Claude Code skills shipped in this package (skills/<name>/SKILL.md) and installed into a
// project at .claude/skills/<name>/SKILL.md.
//
// Provenance lives in the installed file itself, in the Agent Skills `metadata` front matter
// field (a string-to-string map that Claude Code and other clients carry but do not interpret):
//
//   metadata:
//     arksaw-docs-version: "0.4.0"
//     arksaw-docs-sha256: "<sha256 of the file without these three lines>"
//
// The hash covers exactly what the kit wrote, minus those lines, so editing anything else in the
// file shows up as a local modification. A file at a kit skill's path without these lines was not
// installed by the kit and is never removed. No manifest file is written into .claude/skills/.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Context } from './context';

export const SKILL_PREFIX = 'arksaw-docs-';
const VERSION_KEY = 'arksaw-docs-version';
const HASH_KEY = 'arksaw-docs-sha256';

/** The installed package's root (holding package.json and skills/), from dist/ or src/cli/. */
export function packageRoot(): string {
  let dir = __dirname;
  for (;;) {
    const pkg = path.join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        if ((JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string }).name === '@arksaw/docs-kit') return dir;
      } catch {
        /* keep looking */
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('cannot find the @arksaw/docs-kit package root');
    dir = parent;
  }
}

export function kitVersion(): string {
  return (JSON.parse(readFileSync(path.join(packageRoot(), 'package.json'), 'utf8')) as { version: string }).version;
}

export interface ShippedSkill {
  name: string;
  description: string;
  /** One line for `skills list`: the description's first sentence. */
  purpose: string;
  content: string;
  sha256: string;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Split front matter (between the first two "---" lines) from the body. */
export function splitSkill(text: string): { front: string; body: string } | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(text);
  return m ? { front: m[1]!, body: text.slice(m[0].length) } : null;
}

export async function shippedSkills(root = path.join(packageRoot(), 'skills')): Promise<ShippedSkill[]> {
  const out: ShippedSkill[] = [];
  for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (!entry.isDirectory()) continue;
    const content = await readFile(path.join(root, entry.name, 'SKILL.md'), 'utf8');
    const parts = splitSkill(content);
    const front = (parts ? parseYaml(parts.front) : null) as { name?: unknown; description?: unknown } | null;
    if (!front || typeof front.description !== 'string' || front.name !== entry.name) {
      throw new Error(`shipped skill ${entry.name} has invalid front matter`);
    }
    const description = front.description.trim();
    out.push({ name: entry.name, description, purpose: description.split(/(?<=\.)\s/)[0]!, content, sha256: sha256(content) });
  }
  return out;
}

/** The installed text: the shipped file with provenance added at the end of its front matter. */
export function withProvenance(content: string, version: string): string {
  const parts = splitSkill(content);
  if (!parts) throw new Error('skill has no front matter');
  return `---\n${parts.front}\nmetadata:\n  ${VERSION_KEY}: "${version}"\n  ${HASH_KEY}: "${sha256(content)}"\n---\n${parts.body}`;
}

const PROVENANCE = new RegExp(`\\nmetadata:\\n  ${VERSION_KEY}: "([^"\\n]*)"\\n  ${HASH_KEY}: "([0-9a-f]{64})"\\n---\\n`);

/** Provenance of an installed file, and the file as the kit wrote it minus the provenance lines. */
export function readProvenance(installed: string): { version: string; sha256: string; content: string } | null {
  const m = PROVENANCE.exec(installed.replace(/\r\n/g, '\n'));
  if (!m) return null;
  const text = installed.replace(/\r\n/g, '\n');
  const content = `${text.slice(0, m.index)}\n---\n${text.slice(m.index + m[0].length)}`;
  return { version: m[1]!, sha256: m[2]!, content };
}

export type SkillState =
  | { state: 'not-installed' }
  | { state: 'current'; version: string }
  | { state: 'outdated'; version: string }
  | { state: 'modified'; version: string; installed: string }
  | { state: 'foreign'; installed: string };

export function skillFile(projectRoot: string, name: string): string {
  return path.join(projectRoot, '.claude', 'skills', name, 'SKILL.md');
}

async function readIfExists(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** The state of one skill in a project, against the shipped content (null for a retired skill). */
export function stateOf(installed: string | null, shipped: ShippedSkill | null): SkillState {
  if (installed === null) return { state: 'not-installed' };
  const prov = readProvenance(installed);
  if (!prov) return { state: 'foreign', installed };
  if (sha256(prov.content) !== prov.sha256) return { state: 'modified', version: prov.version, installed: prov.content };
  if (shipped && prov.sha256 === shipped.sha256) return { state: 'current', version: prov.version };
  return { state: 'outdated', version: prov.version };
}

/** Kit-installed skills in the project that this kit no longer ships. */
async function retiredSkills(projectRoot: string, shipped: ShippedSkill[]): Promise<string[]> {
  const dir = path.join(projectRoot, '.claude', 'skills');
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && e.name.startsWith(SKILL_PREFIX)).map((e) => e.name);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of names.sort()) {
    if (shipped.some((s) => s.name === name)) continue;
    const text = await readIfExists(path.join(dir, name, 'SKILL.md'));
    if (text && readProvenance(text)) out.push(name);
  }
  return out;
}

/** A short line diff (what the kit would write versus what is there), at most `limit` lines. */
export function shortDiff(from: string, to: string, limit = 12): string[] {
  const a = from.split('\n');
  const b = to.split('\n');
  // Longest common subsequence table; skill files are a few hundred lines at most.
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) return ['  (files too large to compare)'];
  const lcs: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  let total = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      i++;
      j++;
    } else if (j < m && (i >= n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      total++;
      if (out.length < limit) out.push(`  + ${b[j]}`);
      j++;
    } else {
      total++;
      if (out.length < limit) out.push(`  - ${a[i]}`);
      i++;
    }
  }
  if (total > out.length) out.push(`  ... ${total - out.length} more changed lines`);
  return out;
}

function describeModified(ctx: Context, name: string, kitWould: string, installed: string): void {
  ctx.out(`  ${name}: edited by hand since it was installed. Lines marked + are in your copy, - in the kit's:\n`);
  for (const line of shortDiff(kitWould, installed)) ctx.out(`  ${line}\n`);
}

export async function skillsInstallCommand(ctx: Context, projectRoot: string, opts: { force?: boolean }): Promise<number> {
  const version = kitVersion();
  const shipped = await shippedSkills();
  const results: Record<'created' | 'updated' | 'unchanged' | 'skipped', string[]> = { created: [], updated: [], unchanged: [], skipped: [] };
  for (const skill of shipped) {
    const file = skillFile(projectRoot, skill.name);
    const installed = await readIfExists(file);
    const state = stateOf(installed, skill);
    const next = withProvenance(skill.content, version);
    if (installed === next) {
      results.unchanged.push(skill.name);
      continue;
    }
    if ((state.state === 'modified' || state.state === 'foreign') && !opts.force) {
      results.skipped.push(skill.name);
      if (state.state === 'modified') describeModified(ctx, skill.name, skill.content, state.installed);
      else ctx.out(`  ${skill.name}: a SKILL.md the kit did not install is already there\n`);
      continue;
    }
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, next);
    (installed === null ? results.created : results.updated).push(skill.name);
  }
  for (const [what, names] of Object.entries(results)) {
    if (names.length) ctx.out(`${what}: ${names.join(', ')}\n`);
  }
  const retired = await retiredSkills(projectRoot, shipped);
  if (retired.length) ctx.out(`no longer shipped (remove with "arksaw-docs skills remove"): ${retired.join(', ')}\n`);
  if (results.skipped.length) {
    ctx.err(`${results.skipped.length} skill${results.skipped.length === 1 ? ' was' : 's were'} not overwritten; run "arksaw-docs skills install --force" to replace ${results.skipped.length === 1 ? 'it' : 'them'} with the kit's version\n`);
    return 1;
  }
  ctx.err(`skills from docs-kit ${version} are in ${path.relative(ctx.cwd, path.join(projectRoot, '.claude', 'skills')) || '.claude/skills'}; commit them\n`);
  return 0;
}

const LABELS: Record<SkillState['state'], string> = {
  'not-installed': 'not installed',
  current: 'current',
  outdated: 'outdated',
  modified: 'modified locally',
  foreign: 'not from the kit',
};

export async function skillsListCommand(ctx: Context, projectRoot: string): Promise<number> {
  const shipped = await shippedSkills();
  const width = Math.max(...shipped.map((s) => s.name.length));
  for (const skill of shipped) {
    const state = stateOf(await readIfExists(skillFile(projectRoot, skill.name)), skill);
    const from = 'version' in state && state.state !== 'current' ? ` (from ${state.version})` : '';
    ctx.out(`${skill.name.padEnd(width)}  ${`${LABELS[state.state]}${from}`.padEnd(30)}  ${skill.purpose}\n`);
  }
  for (const name of await retiredSkills(projectRoot, shipped)) {
    ctx.out(`${name.padEnd(width)}  ${'no longer shipped'.padEnd(30)}  remove with "arksaw-docs skills remove"\n`);
  }
  return 0;
}

export async function skillsRemoveCommand(ctx: Context, projectRoot: string, opts: { force?: boolean }): Promise<number> {
  const shipped = await shippedSkills();
  const names = [...shipped.map((s) => s.name), ...(await retiredSkills(projectRoot, shipped))];
  const removed: string[] = [];
  const skipped: string[] = [];
  for (const name of names) {
    const file = skillFile(projectRoot, name);
    const installed = await readIfExists(file);
    if (installed === null) continue;
    const state = stateOf(installed, shipped.find((s) => s.name === name) ?? null);
    if (state.state === 'foreign') continue; // never touch what the kit did not install
    if (state.state === 'modified' && !opts.force) {
      skipped.push(name);
      const skill = shipped.find((s) => s.name === name);
      if (skill) describeModified(ctx, name, skill.content, state.installed);
      else ctx.out(`  ${name}: edited by hand since it was installed\n`);
      continue;
    }
    await rm(file);
    await rmdir(path.dirname(file)).catch(() => {}); // only when nothing else is in the folder
    removed.push(name);
  }
  ctx.out(removed.length ? `removed: ${removed.join(', ')}\n` : 'no kit skills to remove\n');
  if (skipped.length) {
    ctx.err(`kept ${skipped.join(', ')}: edited by hand; run "arksaw-docs skills remove --force" to remove anyway\n`);
    return 1;
  }
  return 0;
}

export interface SkillsCurrency {
  /** Installed from an older kit whose shipped content has since changed. */
  outdated: string[];
  /** Shipped by this kit and absent, in a project that has other kit skills. */
  missing: string[];
  /** Installed by a kit, no longer shipped by this one. */
  retired: string[];
}

/**
 * For `check`: how the project's kit skills compare with the ones this kit ships. A project with
 * no kit skill at all has chosen not to use them, so nothing is reported as missing there.
 */
export async function skillsCurrency(projectRoot: string): Promise<SkillsCurrency> {
  const result: SkillsCurrency = { outdated: [], missing: [], retired: [] };
  if (!existsSync(path.join(projectRoot, '.claude', 'skills'))) return result;
  let shipped: ShippedSkill[];
  try {
    shipped = await shippedSkills();
  } catch {
    return result;
  }
  let fromKit = 0;
  for (const skill of shipped) {
    const state = stateOf(await readIfExists(skillFile(projectRoot, skill.name)), skill);
    if (state.state === 'not-installed') result.missing.push(skill.name);
    else if (state.state !== 'foreign') fromKit++;
    if (state.state === 'outdated') result.outdated.push(skill.name);
  }
  result.retired = await retiredSkills(projectRoot, shipped);
  if (!fromKit && !result.retired.length) result.missing = [];
  return result;
}
