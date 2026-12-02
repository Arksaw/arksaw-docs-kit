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

/** Collects diagnostics for one compile. */
export class Diagnostics {
  readonly list: Diagnostic[] = [];

  error(code: string, message: string, file: string, line?: number): void {
    this.add('error', code, message, file, line);
  }

  warn(code: string, message: string, file: string, line?: number): void {
    this.add('warning', code, message, file, line);
  }

  add(severity: Diagnostic['severity'], code: string, message: string, file: string, line?: number): void {
    const d: Diagnostic = { severity, code, message, file };
    if (line !== undefined && line > 0) d.line = line;
    this.list.push(d);
  }

  get hasErrors(): boolean {
    return this.list.some((d) => d.severity === 'error');
  }

  sorted(): Diagnostic[] {
    return [...this.list].sort(
      (a, b) => compareStrings(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || compareStrings(a.code, b.code),
    );
  }
}

/** "file:line: severity code message", the format `arksaw-docs check` prints. */
export function formatDiagnostic(d: Diagnostic): string {
  const where = d.line ? `${d.file}:${d.line}` : d.file;
  return `${where}: ${d.severity} ${d.code} ${d.message}`;
}
