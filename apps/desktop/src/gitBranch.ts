import * as fs from "node:fs/promises";
import * as path from "node:path";

/**
 * Current branch of a folder, read from the repository's HEAD file; undefined outside a checkout or on a detached HEAD.
 * No git process is started: on Windows starting one blocks the main process (seconds at startup, measured), which froze the window.
 */
export async function readGitBranch(root: string | undefined): Promise<string | undefined> {
  if (!root || !path.isAbsolute(root)) return undefined;
  try {
    let dir = path.resolve(root);
    for (let depth = 0; depth < 64; depth++) {
      const head = await headOf(path.join(dir, ".git"));
      if (head !== undefined) return branchOf(head);
      const parent = path.dirname(dir);
      if (parent === dir) return undefined;
      dir = parent;
    }
  } catch { /* unreadable: no branch */ }
  return undefined;
}

/** Text of HEAD for a `.git` directory, or for the directory a `.git` file (worktree, submodule) points at. */
async function headOf(dotGit: string): Promise<string | undefined> {
  let stat;
  try { stat = await fs.stat(dotGit); } catch { return undefined; }
  let gitDir = dotGit;
  if (stat.isFile()) {
    const pointer = /^gitdir:\s*(.+)$/m.exec((await fs.readFile(dotGit, "utf8")).slice(0, 4096));
    if (!pointer) return undefined;
    gitDir = path.resolve(path.dirname(dotGit), pointer[1].trim());
  }
  try { return (await fs.readFile(path.join(gitDir, "HEAD"), "utf8")).slice(0, 4096); } catch { return undefined; }
}

function branchOf(head: string): string | undefined {
  const ref = /^ref:\s*refs\/heads\/(.+)$/m.exec(head.trim());
  return ref ? ref[1].trim() || undefined : undefined;
}
