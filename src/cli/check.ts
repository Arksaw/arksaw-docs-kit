import { access } from 'node:fs/promises';
import path from 'node:path';
import { compileProject } from '../compiler/compile';
import { MANIFEST_FILE } from '../compiler/manifest';
import type { Build, Diagnostic } from '../types';
import { compareStrings, formatDiagnostic } from '../util';
import { planBundle, type BundlePlan } from './bundle';
import { CliError, type Context } from './context';
import { skillsCurrency } from './skills';

export interface CheckResult {
  build: Build;
  plan: BundlePlan;
  diagnostics: Diagnostic[];
  errors: number;
  warnings: number;
}

export async function ensureManifest(root: string): Promise<void> {
  try {
    await access(path.join(root, MANIFEST_FILE));
  } catch {
    throw new CliError(`no ${MANIFEST_FILE} in ${root}; run this in a project folder or pass --dir`);
  }
}

/** Compile and check the bundle limits: everything `check` and `publish` validate. */
export async function runCheck(root: string, includeDrafts = false): Promise<CheckResult> {
  await ensureManifest(root);
  const build = await compileProject(root, { includeDrafts });
  const plan = await planBundle(root, build.manifest, build);
  const diagnostics = [...build.diagnostics, ...plan.diagnostics].sort(
    (a, b) => compareStrings(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || compareStrings(a.code, b.code),
  );
  const errors = diagnostics.filter((d) => d.severity === 'error').length;
  return { build, plan, diagnostics, errors, warnings: diagnostics.length - errors };
}

export function printDiagnostics(ctx: Context, diagnostics: Diagnostic[]): void {
  for (const d of diagnostics) ctx.out(`${formatDiagnostic(d)}\n`);
}

export function summary(result: { errors: number; warnings: number }): string {
  const parts = [`${result.errors} error${result.errors === 1 ? '' : 's'}`, `${result.warnings} warning${result.warnings === 1 ? '' : 's'}`];
  return parts.join(', ');
}

export async function checkCommand(ctx: Context, root: string, opts: { drafts?: boolean }): Promise<number> {
  const result = await runCheck(root, opts.drafts);
  printDiagnostics(ctx, result.diagnostics);
  const pages = result.build.pages.length;
  const updates = result.build.updates.length;
  ctx.err(`checked ${pages} page${pages === 1 ? '' : 's'} and ${updates} update${updates === 1 ? '' : 's'}: ${summary(result)}\n`);
  // Not a content diagnostic: a separate notice on stderr that never changes the exit code.
  const { outdated, missing, retired } = await skillsCurrency(root).catch(() => ({ outdated: [], missing: [], retired: [] }));
  if (outdated.length) {
    ctx.err(`notice: ${outdated.length} Claude Code skill${outdated.length === 1 ? ' is' : 's are'} older than this kit (${outdated.join(', ')}); run "arksaw-docs skills install" to update\n`);
  }
  if (missing.length) {
    ctx.err(`notice: ${missing.length} Claude Code skill${missing.length === 1 ? '' : 's'} this kit ships ${missing.length === 1 ? 'is' : 'are'} not installed (${missing.join(', ')}); run "arksaw-docs skills install" to add ${missing.length === 1 ? 'it' : 'them'}\n`);
  }
  if (retired.length) {
    ctx.err(`notice: ${retired.length} Claude Code skill${retired.length === 1 ? '' : 's'} this kit no longer ships ${retired.length === 1 ? 'is' : 'are'} still installed (${retired.join(', ')}); run "arksaw-docs skills remove" and then "arksaw-docs skills install"\n`);
  }
  return result.errors ? 1 : 0;
}
