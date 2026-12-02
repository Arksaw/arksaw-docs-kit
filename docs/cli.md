---
nav_order: 2
summary: Every arksaw-docs command and option, how publish authenticates, and how media push resumes.
---

# CLI reference

```
arksaw-docs [--dir <path>] [--site <url>] <command>
```

| Global option | Meaning |
| --- | --- |
| `-d, --dir <path>` | The project folder, holding `arksaw.yaml`. Default: the current folder. |
| `--site <url>` | The site. Default: `$ARKSAW_SITE`, else `https://projects.arksaw.com`. Plain `http` is refused except for `localhost`. |
| `-v, --version` | Print the version. |

Exit codes: `0` success, `1` failure (errors found, or the command failed), `2` a usage mistake.

## init

```sh
arksaw-docs init [--slug <slug>] [--name <name>] [--description <text>] [--started <date>] [--section guides] [--branch <branch>]
```

Starts docs in a project that has none. It writes:

- `arksaw.yaml`, with the slug and name taken from the folder name, a one-line description and today's date unless the options say otherwise;
- `docs/index.md`, and a starter section `docs/<section>/` with `_section.yaml`, an `index.md` holding `::toc`, and a first page;
- `updates/` (with an empty `.gitkeep` so git keeps it);
- `.github/workflows/docs.yml`, the [docs workflow](github-action.md#using-it) pinned to this kit's version, publishing from `--branch` (default: the remote's default branch, else `main`);
- `/_site/` in `.gitignore`, appended if it is not there.

It refuses to overwrite anything: if any of these files exists, or `docs/` is not empty, it writes nothing. The result passes `check` with no diagnostics. It does not install the skills; it prints the command.

## skills

```sh
arksaw-docs skills install [--force]
arksaw-docs skills list
arksaw-docs skills remove [--force]
```

Manage the kit's [Claude Code skills](skills.md) in the project, at `.claude/skills/arksaw-docs-<name>/SKILL.md`. The project is the folder holding `arksaw.yaml` (or `--dir`), or the current folder when there is none yet.

- `install` creates or updates every skill and prints what was created, updated, unchanged or skipped. A skill edited by hand since it was installed is not overwritten: `install` shows how it differs from the kit's version and exits 1; `--force` replaces it. Running it again changes nothing.
- `list` shows each skill, its state (not installed, current, outdated, modified locally, or not from the kit) and its purpose.
- `remove` deletes the kit's skills, keeping hand-edited ones unless `--force`. It never touches a file the kit did not install.

`check` prints a `notice:` line on standard error when installed skills are older than the kit, naming the command to update them. It is not a diagnostic and does not change the exit code.

## check

```sh
arksaw-docs check [--drafts]
```

Compiles the docs and updates exactly as the site will, and checks the publish bundle's limits. Prints one line per problem on standard output, then a summary on standard error:

```
docs/research/x.md:42: error link.broken link ../specs/old.md points to no page
docs/hardware/quad.md:7: warning media.alt image images/quad/top.jpg has no alt text
```

The format is `file:line: severity code message`; the line is left out when a problem concerns a whole file. Exits 1 when there is any error. Warnings alone pass. `--drafts` includes pages with `draft: true`.

## serve

```sh
arksaw-docs serve [--port 8000] [--host 127.0.0.1] [--drafts]
```

Serves a local preview with live reload: every page in a simple site with a sidebar, previous and next links, an on-page contents list and a light/dark toggle. It rebuilds when anything in the docs or updates folders or `arksaw.yaml` changes, and reloads open pages. A page with problems shows them in a box at its top. Images and videos play from your files; a video stored on the site whose original is not on this machine shows a placeholder.

## build

```sh
arksaw-docs build [--out _site] [--drafts]
```

Writes the same static site to a folder (default `_site`). Links are relative, so the folder can be opened from disk or served by anything. Exits 1 if there are errors, after writing the site.

The output folder may not be, hold or sit inside the docs or updates folder, be the manifest, or hold the project. An existing folder is replaced only if a previous `build` wrote it (it holds a `.arksaw-docs-site` marker file) or it is empty; anything else is refused, so a mistyped `--out` cannot delete your files.

## new

```sh
arksaw-docs new <section> "<title>"
```

Creates a page in the section folder (`flight-tests`, `apps/marionette`, or `.` for the top level) from the section's [schema](format/section-schemas.md#scaffolding-a-page), and prints its path. Without a schema, the page is `<slug>.md` with just a title.

## migrate

```sh
arksaw-docs migrate [--docs <folder>] [--dry-run]
```

Converts docs written for Marionette's Python builder, in place:

| Before | After |
| --- | --- |
| `<!-- nav_order: N -->` | front matter `nav_order: N` |
| `<!-- summary: ... -->` | front matter `summary: ...` |
| a `<!-- toc -->` line | `::toc` |
| `<video ... src="x.mp4"></video>`, with an italic paragraph after it | `::video{src="x.mp4" caption="..."}` |
| any other HTML comment (the old builder hid them) | removed |
| a `_section.yaml` only the old flat reader understood | the same keys as valid YAML |

Code blocks are never changed. Other raw HTML is listed as needing a manual fix, since it now shows as text. Running it twice changes nothing the second time. It reads the folders from `arksaw.yaml` when there is one, else `docs`.

## login and logout

```sh
arksaw-docs login
arksaw-docs logout
```

`login` starts a device login: it prints a link and a code, you approve the code on the site while signed in as an admin, and the CLI stores the token in `~/.config/arksaw/credentials.json` (mode 0600), keyed by site URL. Tokens last 24 hours. `logout` forgets the token for the site.

## publish

```sh
arksaw-docs publish [--token <token>] [--commit <sha>]
```

1. Runs `check`, and refuses to publish if there is any error.
2. Packs `arksaw.yaml`, the docs folder and the updates folder into a gzipped tar, leaving out dotfiles and any media original that has a `.ref` pointer.
3. Gets a token, in this order: `--token`, then `$ARKSAW_TOKEN`; inside GitHub Actions, a GitHub OIDC token requested with the site URL as its audience (the job needs `permissions: id-token: write`); otherwise the stored login.
4. Uploads the bundle with the commit (`--commit`, `$GITHUB_SHA`, else `git rev-parse HEAD`) and the ref (`$GITHUB_REF`, else the current branch).
5. Polls the build until it is live or failed, printing each stage and any diagnostics the site reports. A status check that fails with a network error, a 5xx or a 429 is retried with backoff until the 30-minute limit; an expired GitHub OIDC token is replaced once. Exits 1 if the build fails; the live docs are then unchanged.

Publishing from a laptop with uncommitted changes to the docs prints a warning: the bundle is the working tree, labelled with the HEAD commit.

## media push

```sh
arksaw-docs media push <file> [--token <token>]
```

Uploads an image or video to the site and writes the [pointer](format/media.md#pointer-files) beside it. Needs a CLI login (or `--token`/`$ARKSAW_TOKEN`), not a GitHub token.

- It hashes the file first; if the site already has a file with that hash, nothing is uploaded.
- It uploads in chunks of at most 8 MB, with a progress bar. A dropped connection, a 5xx or an offset conflict is retried a few times with backoff. If the upload still stops, run the same command again: it resumes from where the site's copy ends. The upload's state lives in `~/.config/arksaw/uploads.json` until it completes.
- While the site verifies a finished upload it may answer "in progress"; the command waits and asks again. It writes the pointer only when the site returns a valid asset id.
- It writes `<file>.ref`, and adds the original to the repository's `.gitignore` unless git already ignores it. If the original was already committed, it tells you to `git rm --cached` it.

## Reading published docs

```sh
arksaw-docs search <query> [--project <slug>] [--limit <n>]
arksaw-docs projects [--tag <tag>]
arksaw-docs project <slug>
arksaw-docs docs ls <slug> [--long]
arksaw-docs docs read <slug> [<path>]
arksaw-docs updates <slug> [--limit <n>] [--cursor <cursor>]
arksaw-docs updates read <slug> <update>
arksaw-docs media ls <slug> [--orphaned]
arksaw-docs media history <slug> <kind>/<asset-slug>
arksaw-docs api <path>
```

These read what the site publishes, for every project, from any folder: no `arksaw.yaml` is needed. Public projects need no login. A private project is visible only with a token, and is otherwise reported as not found. The token is `$ARKSAW_TOKEN` when set and the site is the selected one (`$ARKSAW_SITE`, else the default), else the stored login for that exact site when there is one and it has not expired. Neither is ever sent to a different `--site`; to send `$ARKSAW_TOKEN` to another site, set `$ARKSAW_SITE` to it.

Every command takes `--json`, which prints the API response instead of text, `--site <url>`, and `--help`. The text output is plain and stable, for people and for language models: no colour unless standard output is a terminal (and `NO_COLOR` is unset), no wrapping unless it is a terminal, and every listing names the command that goes one level deeper.

What the site returns was written by each project's authors, so the output never passes it through raw:

- Control characters (C0, DEL, C1) and bidi controls are replaced with a space in listings and error messages, and removed from page and update sources and Mermaid sources, which keep newlines and tabs. Hidden characters that can smuggle text (Unicode tag characters, zero-width space, joiners, word joiner, BOM) are removed everywhere, and soft hyphens and variation selectors from listings and messages. This applies to terminals and pipes alike. `docs read --raw` and `updates read --raw` print the source byte for byte, and are refused when standard output is a terminal.
- `--json` escapes C0, C1, line separators, bidi controls and those hidden characters as `\uXXXX`; the parsed data is unchanged.
- Every value from the site in a suggested command, and every path `docs ls` lists, reads back as exactly itself in sh, bash, zsh, fish and PowerShell: bare when it is only letters, digits and `._/:=+-`, else in single quotes. A value that no quoting keeps literal in all of them (one with `'`, `\` or a typographic single quote) is not put in a command: the command shows `<path>` (or the like) and the value follows on its own line, labelled; `docs ls` shows it as `[literally: …]`. A suggested command puts `--` before its arguments when one starts with `-`. Windows `cmd.exe` is not covered.

- `search` prints one block per result: number, title, project and path, the snippet with the match in `**…**`, and the command that reads it. Several words need no quotes.
- `docs ls` prints the page tree, one `<path>  <title>` line per page. `/` is the docs home; a path ending in `/` is a section with its own page; `--long` adds each summary. Pages outside the navigation are listed after it.
- `docs read` prints the page's Markdown source exactly as written, front matter included. The path may be written as `format/media`, `/format/media/`, `format/media.md` or `format/media#heading`; a page URL on the site works in place of the slug and path.
- `updates` lists dated updates newest first and prints the command for the next page when there are more; `updates read` prints one update's Markdown.
- `media ls` lists media items as `<kind>/<asset-slug>` with their version count and where they are shown, orphaned items included (`--orphaned` for those only); `media history` prints each version with its commit, usages and file.
- `api` prints the JSON of any read endpoint, for example `arksaw-docs api /tags`. The path must resolve below the site's `/api/v1/`; a URL, `..`, or an encoded or double-encoded dot segment or slash is a usage error.

A failed request prints the site's message on standard error, with the command to list what does exist after a `not found` and a note when the site is busy (`503`), and exits 1. An invalid or refused `--site` exits 2. `docs read` accepts a page URL in place of the slug and path only when it is on the selected site. A page or update whose source the site did not keep (it went live before sources were stored) is an error that says so. A `401` means the token sent is invalid or expired: the message says whether it came from `$ARKSAW_TOKEN` or the stored login, and that `logout` reads public projects without it while `login` renews it.

The same commands run in the site's browser terminal, from [`@arksaw/docs-kit/client`](library.md#read-client).

## Environment

| Variable | Used by |
| --- | --- |
| `ARKSAW_SITE` | The site URL, when `--site` is not given. |
| `ARKSAW_TOKEN` | A token for `publish` and `media push`, when `--token` is not given, and for the read commands. |
| `NO_COLOR` | The read commands print no colour, even to a terminal. |
| `GITHUB_ACTIONS`, `ACTIONS_ID_TOKEN_REQUEST_URL`, `ACTIONS_ID_TOKEN_REQUEST_TOKEN` | `publish` inside GitHub Actions, for the OIDC token. |
| `GITHUB_SHA`, `GITHUB_REF` | `publish`: the commit and ref to label the build with. |
