// Keeping every file the kit reads for a project inside that project. A path is refused when any
// part of it, below the project root, is a symbolic link, or when it really lies outside the
// project's real folder. Without this, `docs: a/_temp` with `a` a link to another folder would
// publish and preview that folder's files.

import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

/** True when `child` is `parent` or below it. Both absolute and already resolved. */
export function insidePath(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

export class ProjectBounds {
  private real: Promise<string> | undefined;
  private readonly links = new Map<string, Promise<string | null>>();

  constructor(private readonly root: string) {}

  /** The project folder with every symbolic link resolved. */
  realRoot(): Promise<string> {
    return (this.real ??= realpath(this.root).catch(() => path.resolve(this.root)));
  }

  /** The first symbolic link on the way from the root to `rel` (itself included), or null. */
  private linkOn(rel: string): Promise<string | null> {
    let found = this.links.get(rel);
    if (!found) {
      found = (async () => {
        const parent = path.posix.dirname(rel);
        const above = parent === '.' ? null : await this.linkOn(parent);
        if (above) return above;
        try {
          return (await lstat(path.join(this.root, rel))).isSymbolicLink() ? rel : null;
        } catch {
          return null; // missing: nothing to follow
        }
      })();
      this.links.set(rel, found);
    }
    return found;
  }

  /**
   * Why the project-relative POSIX path `rel` may not be read: the path of the symbolic link it
   * is, or is reached through; or `rel` itself when it leaves the project some other way. Null
   * when it stays inside (or does not exist).
   */
  async escape(rel: string): Promise<string | null> {
    const norm = path.posix.normalize(rel);
    if (norm === '.') return null;
    if (norm === '..' || norm.startsWith('../') || norm.startsWith('/')) return rel;
    const link = await this.linkOn(norm);
    if (link) return link;
    let real: string;
    try {
      real = await realpath(path.join(this.root, norm));
    } catch {
      return null;
    }
    return insidePath(real, await this.realRoot()) ? null : rel;
  }
}

/** The message of the `bundle.link` error for a docs or updates folder; `link` is from `escape`. */
export function folderLinkMessage(folder: string, link: string): string {
  return link === folder
    ? 'symbolic links cannot be published; replace it with the folder itself'
    : `symbolic links cannot be published, and "${link}", on the way to this folder, is one; use a real folder inside the project`;
}
