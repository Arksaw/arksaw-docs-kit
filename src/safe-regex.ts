// Regular expressions that come from project source (_section.yaml patterns, `new` file name
// templates) run in the site's server process, so they must not be able to take super-linear
// time. They are compiled with re2js, a pure-JS port of RE2: matching is linear in the input, and
// syntax that needs backtracking (lookaround, backreferences) is rejected at compile time.

import { RE2JS } from 're2js';

/** Longest pattern accepted from project source. */
export const MAX_PATTERN_LENGTH = 256;
/** Longest value a project pattern is tested against. */
export const MAX_TESTED_LENGTH = 1024;

export interface SafePattern {
  readonly source: string;
  /** Like RegExp.test: true when the pattern matches somewhere in `value`. */
  test(value: string): boolean;
}

export type SafePatternResult = { ok: true; pattern: SafePattern } | { ok: false; error: string };

export function compileSafePattern(source: string): SafePatternResult {
  if (source.length > MAX_PATTERN_LENGTH) {
    return { ok: false, error: `the pattern is longer than ${MAX_PATTERN_LENGTH} characters` };
  }
  let re: RE2JS;
  try {
    re = RE2JS.compile(source);
  } catch (err) {
    const message = err instanceof Error ? err.message.replace(/^error parsing regexp: /, '') : String(err);
    return {
      ok: false,
      error: `${message} (patterns use RE2 syntax: no lookaround or backreferences, repeat counts up to 1000)`,
    };
  }
  return {
    ok: true,
    pattern: {
      source,
      test: (value: string) => {
        if (value.length > MAX_TESTED_LENGTH) throw new ValueTooLongError();
        return re.matcher(value).find();
      },
    },
  };
}

export class ValueTooLongError extends Error {
  constructor() {
    super(`value is longer than ${MAX_TESTED_LENGTH} characters`);
  }
}

/** A pattern matching `literal` exactly (for building patterns from templates). */
export function quoteLiteral(literal: string): string {
  return RE2JS.quote(literal);
}
