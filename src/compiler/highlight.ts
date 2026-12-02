// Syntax highlighting at compile time. A private highlight.js instance, so the prefix setting
// never leaks into a host process that uses highlight.js itself.

import core from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import lua from 'highlight.js/lib/languages/lua';
import makefile from 'highlight.js/lib/languages/makefile';
import markdown from 'highlight.js/lib/languages/markdown';
import objectivec from 'highlight.js/lib/languages/objectivec';
import plaintext from 'highlight.js/lib/languages/plaintext';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import shell from 'highlight.js/lib/languages/shell';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import cmake from 'highlight.js/lib/languages/cmake';
import protobuf from 'highlight.js/lib/languages/protobuf';

const hljs = core.newInstance();
const languages = {
  bash, c, cpp, csharp, css, diff, dockerfile, go, ini, java, javascript, json, kotlin, lua,
  makefile, markdown, objectivec, plaintext, python, ruby, rust, shell, sql, swift, typescript, xml,
  yaml, cmake, protobuf,
};
for (const [name, lang] of Object.entries(languages)) hljs.registerLanguage(name, lang);
hljs.registerAliases(['sh', 'zsh', 'console-script'], { languageName: 'bash' });
hljs.registerAliases(['toml'], { languageName: 'ini' });
hljs.registerAliases(['text', 'txt', 'plain'], { languageName: 'plaintext' });
hljs.configure({ classPrefix: 'ak-hl-', ignoreUnescapedHTML: true, throwUnescapedHTML: false });

/**
 * Highlight `code` as `lang`. Returns escaped HTML, or "" when the language is unknown (the
 * caller then escapes the code as plain text). Every class gets the "ak-hl-" prefix, including
 * highlight.js's sub-scope classes such as "function_".
 */
export function highlightCode(code: string, lang: string): string {
  const name = lang.trim().toLowerCase();
  if (!name || !hljs.getLanguage(name)) return '';
  const html = hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
  return html.replace(/class="([^"]*)"/g, (_, classes: string) =>
    `class="${classes
      .split(/\s+/)
      .filter(Boolean)
      .map((cls) => (cls.startsWith('ak-') ? cls : `ak-hl-${cls}`))
      .join(' ')}"`,
  );
}

export function isKnownLanguage(lang: string): boolean {
  return Boolean(hljs.getLanguage(lang.trim().toLowerCase()));
}
