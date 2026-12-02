// contentCss: styles for everything inside an element with class "ak-content". It reads only the
// custom properties the host defines for light and dark (CONTRACT.md section 4); every other
// colour is mixed from them, so content follows the host's theme.

export const contentCss = String.raw`
.ak-content {
  --ak-c-rule: var(--ak-border);
  --ak-c-soft: color-mix(in srgb, var(--ak-fg) 4%, var(--ak-bg));
  --ak-c-note: var(--ak-accent);
  --ak-c-note-bg: color-mix(in srgb, var(--ak-accent) 9%, var(--ak-bg));
  --ak-c-warn: color-mix(in srgb, #d0751c 80%, var(--ak-fg));
  --ak-c-warn-bg: color-mix(in srgb, #d0751c 10%, var(--ak-bg));
  color: var(--ak-fg);
  font-family: var(--ak-font-body);
  line-height: 1.65;
  overflow-wrap: break-word;
}
.ak-content > :first-child { margin-top: 0; }
.ak-content h1 { font-size: 2.1rem; line-height: 1.2; letter-spacing: -0.01em; margin: 0 0 0.4em; }
.ak-content h2, .ak-content h3, .ak-content h4 { line-height: 1.3; position: relative; }
.ak-content h2 { font-size: 1.5rem; margin: 2.2em 0 0.6em; padding-bottom: 0.3em; border-bottom: 1px solid var(--ak-c-rule); }
.ak-content h3 { font-size: 1.18rem; margin: 1.8em 0 0.5em; }
.ak-content h4 { font-size: 1rem; margin: 1.5em 0 0.4em; }
@media (max-width: 600px) { .ak-content h1 { font-size: 1.75rem; } .ak-content h2 { font-size: 1.3rem; } }
.ak-content p, .ak-content ul, .ak-content ol, .ak-content pre, .ak-content blockquote, .ak-content .ak-table-wrap { margin: 0 0 1em; }
.ak-content ul, .ak-content ol { padding-left: 1.5em; }
.ak-content li { margin: 0.25em 0; }
.ak-content li > ul, .ak-content li > ol { margin: 0.25em 0; }
.ak-content hr { border: 0; border-top: 1px solid var(--ak-c-rule); margin: 2em 0; }
.ak-content a { color: var(--ak-accent); text-underline-offset: 0.15em; }
.ak-content img { max-width: 100%; height: auto; }

.ak-content .ak-anchor { margin-left: 0.35em; color: var(--ak-muted); text-decoration: none; font-weight: 400; opacity: 0; transition: opacity 0.1s; }
.ak-content h2:hover .ak-anchor, .ak-content h3:hover .ak-anchor, .ak-content h4:hover .ak-anchor, .ak-content .ak-anchor:focus { opacity: 1; }
.ak-content .ak-anchor:hover { color: var(--ak-accent); }

.ak-content code { font-family: var(--ak-font-mono); background: var(--ak-code-bg); padding: 0.1em 0.35em; border-radius: 4px; font-size: 0.86em; }
.ak-content :not(pre) > code { overflow-wrap: anywhere; }
.ak-content pre { background: var(--ak-code-bg); padding: 12px 14px; border-radius: 8px; overflow-x: auto; font-size: 0.88rem; line-height: 1.5; }
.ak-content pre code { background: none; padding: 0; font-size: inherit; }

.ak-content .ak-table-wrap { overflow-x: auto; }
.ak-content table { border-collapse: collapse; width: 100%; font-size: 0.9rem; line-height: 1.5; }
.ak-content th, .ak-content td { padding: 7px 10px; text-align: left; vertical-align: top; border-bottom: 1px solid var(--ak-c-rule); }
.ak-content th { background: var(--ak-c-soft); font-weight: 600; border-bottom: 2px solid var(--ak-c-rule); }
.ak-content tbody tr:nth-child(even) { background: color-mix(in srgb, var(--ak-fg) 2.5%, var(--ak-bg)); }

.ak-content blockquote { padding: 10px 16px; border-left: 3px solid var(--ak-c-rule); color: var(--ak-muted); background: var(--ak-c-soft); border-radius: 0 8px 8px 0; margin-left: 0; margin-right: 0; }
.ak-content blockquote > :last-child { margin-bottom: 0; }
.ak-content blockquote.ak-callout { color: var(--ak-fg); }
.ak-content .ak-callout-note { border-left-color: var(--ak-c-note); background: var(--ak-c-note-bg); }
.ak-content .ak-callout-warning { border-left-color: var(--ak-c-warn); background: var(--ak-c-warn-bg); }
.ak-content .ak-callout-note > p:first-child > strong:first-child { color: var(--ak-c-note); }
.ak-content .ak-callout-warning > p:first-child > strong:first-child { color: var(--ak-c-warn); }

.ak-content li.ak-task { list-style: none; margin-left: -1.3em; }
.ak-content li.ak-task input { margin: 0 0.5em 0 0; vertical-align: -0.1em; }

.ak-content .ak-figure { margin: 1.6em 0; }
.ak-content .ak-figure figcaption, .ak-content .ak-gallery > figcaption { color: var(--ak-muted); font-size: 0.88rem; margin-top: 0.6em; text-align: center; }
.ak-content .ak-photo img { display: block; max-width: 100%; height: auto; margin: 0 auto; border-radius: 6px; }
.ak-content .ak-video video { display: block; width: 100%; height: auto; border-radius: 6px; background: #000; }
.ak-content .ak-diagram { overflow-x: auto; overflow-y: hidden; contain: paint; position: relative; }
.ak-content .ak-diagram > svg, .ak-content .ak-diagram-inline > svg {
  display: block; position: static !important; overflow: hidden !important; margin: 0 !important; padding: 0 !important;
  transform: none !important; translate: none !important; rotate: none !important; scale: none !important;
  offset-path: none !important; z-index: auto !important;
}
.ak-content .ak-diagram > svg { width: 100%; height: auto; min-width: 640px; }
.ak-content .ak-diagram-inline { display: inline-block; max-width: 100%; overflow: hidden; vertical-align: middle; contain: paint; }
.ak-content .ak-diagram-inline > svg { max-width: 100%; height: auto; }
.ak-content .ak-gallery { margin: 1.6em 0; }
.ak-content .ak-gallery-items { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 14rem), 1fr)); gap: 12px; align-items: start; }
.ak-content .ak-gallery-items > .ak-figure { margin: 0; }
.ak-content .ak-gallery-items > img { display: block; width: 100%; height: auto; border-radius: 6px; }
.ak-content .ak-missing {
  display: inline-flex; align-items: center; justify-content: center; min-height: 6rem; width: 100%; padding: 1em;
  border: 2px dashed var(--ak-c-rule); border-radius: 6px; color: var(--ak-muted); background: var(--ak-c-soft);
  font-size: 0.9rem; text-align: center; box-sizing: border-box;
}

.ak-content .ak-mermaid .ak-mermaid-diagram { overflow: auto; contain: paint; isolation: isolate; position: relative; }
.ak-content .ak-mermaid .ak-mermaid-diagram > svg { display: block; max-width: 100%; height: auto; margin: 0 auto; }
.ak-content .ak-mermaid .ak-mermaid-source { white-space: pre; }
.ak-content .ak-mermaid-error { margin: 0 0 0.5em; font-size: 0.88rem; color: var(--ak-c-warn); }

.ak-content .ak-openapi { margin: 1.6em 0; }
.ak-content .ak-openapi-caption { color: var(--ak-muted); font-size: 0.88rem; }
.ak-content .ak-api-info { padding: 12px 16px; border: 1px solid var(--ak-c-rule); border-radius: 8px; background: var(--ak-c-soft); margin: 0 0 1.5em; }
.ak-content .ak-api-info > :last-child { margin-bottom: 0; }
.ak-content .ak-api-title { font-size: 1.1rem; }
.ak-content .ak-api-badge, .ak-content .ak-api-flag {
  display: inline-block; font-size: 0.75rem; font-weight: 600; line-height: 1.4; padding: 0 0.5em;
  border: 1px solid var(--ak-c-rule); border-radius: 999px; color: var(--ak-muted); vertical-align: 0.1em;
}
.ak-content .ak-api-deprecated { color: var(--ak-c-warn); border-color: currentColor; }
.ak-content .ak-api-label { font-weight: 600; font-size: 0.9rem; margin: 0.8em 0 0.3em; }
.ak-content .ak-api-servers, .ak-content .ak-api-security { margin-top: 0; }
.ak-content .ak-api-op { margin: 0 0 2.4em; }
.ak-content .ak-api-op > h3 { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.2em 0.5em; }
.ak-content .ak-api-method {
  --ak-c-method: var(--ak-muted);
  display: inline-block; min-width: 4.2em; text-align: center; font-family: var(--ak-font-mono); font-size: 0.78rem; font-weight: 700;
  letter-spacing: 0.03em; padding: 0.15em 0.5em; border-radius: 4px; color: var(--ak-c-method);
  background: color-mix(in srgb, var(--ak-c-method) 14%, var(--ak-bg)); border: 1px solid color-mix(in srgb, var(--ak-c-method) 40%, var(--ak-bg));
}
.ak-content .ak-api-method-get { --ak-c-method: color-mix(in srgb, #0969da 75%, var(--ak-fg)); }
.ak-content .ak-api-method-post { --ak-c-method: color-mix(in srgb, #1a7f37 75%, var(--ak-fg)); }
.ak-content .ak-api-method-put, .ak-content .ak-api-method-patch { --ak-c-method: color-mix(in srgb, #9a6700 75%, var(--ak-fg)); }
.ak-content .ak-api-method-delete { --ak-c-method: color-mix(in srgb, #cf222e 75%, var(--ak-fg)); }
.ak-content .ak-api-path { font-size: 0.95em; background: none; padding: 0; overflow-wrap: anywhere; }
.ak-content .ak-api-summary { font-weight: 400; color: var(--ak-muted); }
.ak-content .ak-api-flags, .ak-content .ak-api-auth { font-size: 0.88rem; color: var(--ak-muted); }
.ak-content h4.ak-api-section { font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--ak-muted); margin: 1.4em 0 0.5em; }
.ak-content .ak-api-table caption { text-align: left; font-weight: 600; font-size: 0.85rem; padding: 0 0 0.3em; }
.ak-content .ak-api-table td > p { margin: 0 0 0.4em; }
.ak-content .ak-api-table td > :last-child { margin-bottom: 0; }
.ak-content .ak-api-required { font-size: 0.75rem; font-weight: 600; color: var(--ak-c-warn); }
.ak-content .ak-api-type { font-family: var(--ak-font-mono); font-size: 0.85em; color: var(--ak-muted); }
.ak-content .ak-api-meta { font-size: 0.85rem; color: var(--ak-muted); }
.ak-content .ak-api-response { margin: 0 0 1em; padding: 0 0 0 12px; border-left: 3px solid var(--ak-c-rule); }
.ak-content .ak-api-response-head { margin: 0 0 0.4em; }
.ak-content .ak-api-status { font-family: var(--ak-font-mono); font-weight: 700; margin-right: 0.3em; }
.ak-content .ak-api-status-2xx { color: color-mix(in srgb, #1a7f37 75%, var(--ak-fg)); }
.ak-content .ak-api-status-4xx, .ak-content .ak-api-status-5xx { color: color-mix(in srgb, #cf222e 75%, var(--ak-fg)); }
.ak-content .ak-api-media { margin: 0.5em 0 1em; }
.ak-content .ak-api-media-type { margin: 0 0 0.3em; font-size: 0.85rem; }
.ak-content .ak-api-schema-type { margin: 0 0 0.3em; }
.ak-content .ak-api-props { list-style: none; padding-left: 0; margin: 0.3em 0 0.6em; }
.ak-content .ak-api-props .ak-api-props, .ak-content .ak-api-props .ak-api-combo, .ak-content .ak-api-props .ak-api-items { padding-left: 14px; border-left: 1px dashed var(--ak-c-rule); margin-left: 4px; }
.ak-content .ak-api-props > li { margin: 0 0 0.5em; }
.ak-content .ak-api-props > li > p, .ak-content .ak-api-props .ak-api-desc > p { margin: 0.1em 0 0.3em; font-size: 0.92rem; }
.ak-content .ak-api-name { font-weight: 600; }
.ak-content .ak-api-combo > ol { padding-left: 1.4em; }
.ak-content .ak-api-md-heading { font-weight: 600; }
.ak-content .ak-api-example { font-size: 0.82rem; max-height: 28rem; }
.ak-content .ak-api-schema { margin: 0 0 1.8em; }
.ak-content .ak-api-schema-title { font-size: 0.85rem; font-style: italic; color: var(--ak-muted); }
.ak-content .ak-api-callback { margin: 0 0 1em; padding-left: 12px; border-left: 3px solid var(--ak-c-rule); }
.ak-content .ak-api-callback-title { font-weight: 600; }
.ak-content .ak-api-example:focus-visible { outline: 2px solid var(--ak-accent); outline-offset: 2px; }
.ak-content .ak-visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

.ak-content .ak-section-contents { padding-left: 1.2em; }
.ak-content .ak-section-contents .ak-section-contents { margin: 0.3em 0 0.5em; }

.ak-content .ak-hl-comment, .ak-content .ak-hl-quote { color: var(--ak-muted); font-style: italic; }
.ak-content .ak-hl-keyword, .ak-content .ak-hl-selector-tag, .ak-content .ak-hl-doctag, .ak-content .ak-hl-meta .ak-hl-keyword { color: color-mix(in srgb, #8250df 75%, var(--ak-fg)); }
.ak-content .ak-hl-string, .ak-content .ak-hl-regexp, .ak-content .ak-hl-addition, .ak-content .ak-hl-meta .ak-hl-string { color: color-mix(in srgb, #1a7f37 75%, var(--ak-fg)); }
.ak-content .ak-hl-number, .ak-content .ak-hl-literal, .ak-content .ak-hl-built_in, .ak-content .ak-hl-type, .ak-content .ak-hl-symbol, .ak-content .ak-hl-bullet { color: color-mix(in srgb, #0550ae 75%, var(--ak-fg)); }
.ak-content .ak-hl-title, .ak-content .ak-hl-section, .ak-content .ak-hl-name, .ak-content .ak-hl-selector-id, .ak-content .ak-hl-selector-class { color: color-mix(in srgb, #b35900 75%, var(--ak-fg)); }
.ak-content .ak-hl-attr, .ak-content .ak-hl-attribute, .ak-content .ak-hl-variable, .ak-content .ak-hl-template-variable, .ak-content .ak-hl-params, .ak-content .ak-hl-property { color: color-mix(in srgb, #0a5c8f 70%, var(--ak-fg)); }
.ak-content .ak-hl-meta { color: var(--ak-muted); }
.ak-content .ak-hl-deletion { color: color-mix(in srgb, #cf222e 75%, var(--ak-fg)); }
.ak-content .ak-hl-emphasis { font-style: italic; }
.ak-content .ak-hl-strong { font-weight: 700; }

@media print {
  .ak-content .ak-anchor { display: none; }
  .ak-content h2, .ak-content h3 { break-after: avoid; }
  .ak-content pre, .ak-content table, .ak-content figure { break-inside: avoid; }
  .ak-content pre { white-space: pre-wrap; }
}
`.trim();
