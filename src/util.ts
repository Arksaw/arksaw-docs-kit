import { cleanLine } from './client/safe';
import type { Diagnostic } from './types';

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escape text for HTML text and double- or single-quoted attribute values. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);
}

/** Reverse escapeHtml (and the few other entities markdown-it emits in attributes). */
export function unescapeHtml(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39|#x27);/g, (_, name: string) => {
    switch (name) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      default:
        return "'";
    }
  });
}

/**
 * GitHub's heading anchor, as the Python builder computes it: lower case, drop everything but
 * letters, numbers, underscores, hyphens and spaces, then spaces to hyphens.
 */
export function slugify(text: string): string {
  const slug = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\- ]/gu, '')
    .replaceAll(' ', '-');
  return slug || 'section';
}

/** A URL-friendly slug for file names: lower case words joined by hyphens. */
export function fileSlug(text: string): string {
  return (
    text
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'page'
  );
}

/** A folder name as a title, like Python's str.title(): "flight-tests" -> "Flight Tests". */
export function humanize(name: string): string {
  return name
    .replace(/[-_]/g, ' ')
    .replace(/\p{L}+/gu, (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
}

/** Compare like Python's str ordering (by code unit, not locale). */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareTuples(a: readonly (string | number | boolean)[], b: readonly (string | number | boolean)[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x === y) continue;
    if (typeof x === 'string' && typeof y === 'string') return compareStrings(x, y);
    return Number(x) < Number(y) ? -1 : 1;
  }
  return a.length - b.length;
}

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Most diagnostics kept for one file, and for one compile. */
export const MAX_DIAGNOSTICS_PER_FILE = 100;
export const MAX_DIAGNOSTICS = 2000;
/** Most per-file "diagnostics.truncated" summaries; files past this share one. */
export const MAX_TRUNCATED_SUMMARIES = 100;

/**
 * Collects diagnostics for one compile. Untrusted files can produce one diagnostic per item, so
 * the list is capped per file and overall. An error past a cap takes the place of a warning (of
 * the same file when that file is full, of any file when the compile is), so warnings never hide
 * errors. What is dropped is summarised by one "diagnostics.truncated" diagnostic per file, an
 * error when any dropped one was, so the build's ok stays right; past MAX_TRUNCATED_SUMMARIES
 * files, the rest share one summary. Callers pass lines lazily (a function) where finding one
 * costs a lookup.
 */
export class Diagnostics {
  /** Kept diagnostics, in order; null where a warning gave its place to an error. */
  private readonly kept: (Diagnostic | null)[] = [];
  private size = 0;
  private readonly perFile = new Map<string, number>();
  /** Positions in `kept` of warnings, per file and overall, newest last (some may be gone). */
  private readonly warningsIn = new Map<string, number[]>();
  private readonly warnings: number[] = [];
  private readonly dropped = new Map<string, { count: number; error: boolean }>();

  error(code: string, message: string, file: string, line?: number | (() => number | undefined)): void {
    this.add('error', code, message, file, line);
  }

  warn(code: string, message: string, file: string, line?: number | (() => number | undefined)): void {
    this.add('warning', code, message, file, line);
  }

  private drop(file: string, error: boolean): void {
    const d = this.dropped.get(file) ?? { count: 0, error: false };
    d.count++;
    d.error ||= error;
    this.dropped.set(file, d);
  }

  /** Removes the newest kept warning listed in `from`; false when there is none. */
  private evict(from: number[] | undefined): boolean {
    while (from?.length) {
      const i = from.pop()!;
      const d = this.kept[i];
      if (!d) continue;
      this.kept[i] = null;
      this.size--;
      this.perFile.set(d.file, this.perFile.get(d.file)! - 1);
      this.drop(d.file, false);
      return true;
    }
    return false;
  }

  add(severity: Diagnostic['severity'], code: string, message: string, file: string, line?: number | (() => number | undefined)): void {
    const fileFull = (this.perFile.get(file) ?? 0) >= MAX_DIAGNOSTICS_PER_FILE;
    if (fileFull || this.size >= MAX_DIAGNOSTICS) {
      const room = severity === 'error' && this.evict(fileFull ? this.warningsIn.get(file) : this.warnings);
      if (!room) return this.drop(file, severity === 'error');
    }
    this.perFile.set(file, (this.perFile.get(file) ?? 0) + 1);
    const at = typeof line === 'function' ? line() : line;
    const d: Diagnostic = { severity, code, message, file };
    if (at !== undefined && at > 0) d.line = at;
    if (severity === 'warning') {
      const i = this.kept.length;
      this.warnings.push(i);
      const mine = this.warningsIn.get(file);
      if (mine) mine.push(i);
      else this.warningsIn.set(file, [i]);
    }
    this.kept.push(d);
    this.size++;
  }

  /** The kept diagnostics and the summaries of what was dropped. */
  private all(): Diagnostic[] {
    const kept = this.kept.filter((d): d is Diagnostic => d !== null);
    // Files whose dropped problems include errors are summarised first.
    const files = [...this.dropped].sort((a, b) => Number(b[1].error) - Number(a[1].error));
    const own = files.length > MAX_TRUNCATED_SUMMARIES ? files.slice(0, MAX_TRUNCATED_SUMMARIES - 1) : files;
    const summaries: Diagnostic[] = own.map(([file, d]) => ({
      severity: d.error ? 'error' : 'warning',
      code: 'diagnostics.truncated',
      message: `${d.count} more problem${d.count === 1 ? '' : 's'} in this file not listed; fix the ones above and check again`,
      file,
    }));
    const rest = files.slice(own.length);
    if (rest.length) {
      const count = rest.reduce((n, [, d]) => n + d.count, 0);
      summaries.push({
        severity: rest.some(([, d]) => d.error) ? 'error' : 'warning',
        code: 'diagnostics.truncated',
        message: `${count} more problem${count === 1 ? '' : 's'} in ${rest.length} more files not listed; fix the ones above and check again`,
        file: '.',
      });
    }
    return [...kept, ...summaries];
  }

  get hasErrors(): boolean {
    return this.kept.some((d) => d?.severity === 'error') || [...this.dropped.values()].some((d) => d.error);
  }

  sorted(): Diagnostic[] {
    return this.all().sort(
      (a, b) => compareStrings(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || compareStrings(a.code, b.code),
    );
  }
}

/** "file:line: severity code message", the format `arksaw-docs check` prints. */
/**
 * One diagnostic is one line, whatever a file is called and whatever a site answers: control
 * characters (newline included) become spaces and invisible ones go, as in the read commands. A
 * file name with a newline in it could otherwise start a line of its own, and a line that starts
 * with "::" or "##[" is a workflow command to GitHub Actions (a forged annotation, a masked
 * value); a line that would start that way gets "./" in front.
 */
export function formatDiagnostic(d: Diagnostic): string {
  const file = cleanLine(d.file);
  const where = d.line ? `${file}:${d.line}` : file;
  const line = `${where}: ${d.severity} ${cleanLine(d.code)} ${cleanLine(d.message)}`;
  return /^\s*(?:::|##\[)/.test(line) ? `./${line}` : line;
}
