import type { Workspace } from '@cloudflare/shell';

/**
 * Minimal in-memory stub of @cloudflare/shell's Workspace, satisfying the
 * subset of methods our tools call. Used in every tool test.
 *
 * NOTE: Cast through `unknown as Workspace` when handing to a tool factory —
 * Workspace's full interface is wider than what we implement here.
 */
export class MockWorkspace {
  private files = new Map<string, string>();
  private mtimes = new Map<string, number>();

  async readFile(path: string): Promise<string | null> {
    return this.files.get(path) ?? null;
  }

  async writeFile(path: string, content: string): Promise<void> {
    this.files.set(path, content);
    this.mtimes.set(path, Date.now());
  }

  async exists(path: string): Promise<boolean> {
    const p = path.replace(/\/+$/, '');
    if (this.files.has(p) || this.files.has(path)) return true;
    for (const f of this.files.keys()) if (f.startsWith(p + '/')) return true;
    return false;
  }

  async stat(path: string): Promise<{ size: number; isDirectory: boolean; mtime: number } | null> {
    if (this.files.has(path)) {
      return { size: this.files.get(path)!.length, isDirectory: false, mtime: this.mtimes.get(path) ?? 0 };
    }
    if (await this.exists(path)) return { size: 0, isDirectory: true, mtime: 0 };
    return null;
  }

  async readdir(path: string): Promise<string[]> {
    const prefix = path.endsWith('/') ? path : path + '/';
    const entries = new Set<string>();
    for (const f of this.files.keys()) {
      if (!f.startsWith(prefix)) continue;
      const rest = f.slice(prefix.length);
      const next = rest.split('/')[0];
      if (next) entries.add(next);
    }
    return [...entries].sort();
  }

  async glob(pattern: string): Promise<string[]> {
    // Translate globs to anchored regex. Order matters:
    //   `**/` → optional path prefix (matches zero or more segments)
    //   `**`  → any chars (used when `**` is not followed by `/`)
    //   `*`   → any chars except `/`
    // We tokenise the glob wildcards BEFORE escaping regex metachars so the
    // expanded regex fragments don't get mangled by the escape pass or by
    // subsequent wildcard replacements.
    const DSLASH = '\0D';
    const DSTAR = '\0S';
    const STAR = '\0s';
    const tokenised = pattern
      .replace(/\*\*\//g, DSLASH)
      .replace(/\*\*/g, DSTAR)
      .replace(/\*/g, STAR);
    const escaped = tokenised.replace(/[.+^$()|[\]\\]/g, '\\$&');
    const body = escaped
      .split(DSLASH)
      .join('(?:.*/)?')
      .split(DSTAR)
      .join('.*')
      .split(STAR)
      .join('[^/]*');
    const re = new RegExp('^' + body + '$');
    return [...this.files.keys()].filter((p) => re.test(p)).sort();
  }
}

export function asWorkspace(mock: MockWorkspace): Workspace {
  return mock as unknown as Workspace;
}
