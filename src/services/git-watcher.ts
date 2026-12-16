import { basename } from "node:path";

export interface GitSnapshot {
  isRepo: boolean;
  repoRoot?: string;
  repoName?: string;
  branch?: string;
  ahead: number;
  behind: number;
  staged: number;
  unstaged: number;
  untracked: number;
  dirtyCount: number;
  summary: string;
}

function runGit(args: string[], cwd: string): { ok: boolean; stdout: string } {
  try {
    const proc = Bun.spawnSync(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 2500,
    });
    return {
      ok: proc.exitCode === 0,
      stdout: new TextDecoder().decode(proc.stdout).trim(),
    };
  } catch {
    return { ok: false, stdout: "" };
  }
}

export function getGitSnapshot(cwd: string = process.cwd()): GitSnapshot {
  const rootRes = runGit(["rev-parse", "--show-toplevel"], cwd);
  if (!rootRes.ok || !rootRes.stdout) {
    return {
      isRepo: false,
      ahead: 0,
      behind: 0,
      staged: 0,
      unstaged: 0,
      untracked: 0,
      dirtyCount: 0,
      summary: "",
    };
  }

  const repoRoot = rootRes.stdout;
  const repoName = basename(repoRoot);
  const statusRes = runGit(["status", "--porcelain=v2", "--branch"], cwd);
  if (!statusRes.ok) {
    return {
      isRepo: true,
      repoRoot,
      repoName,
      branch: "unknown",
      ahead: 0,
      behind: 0,
      staged: 0,
      unstaged: 0,
      untracked: 0,
      dirtyCount: 0,
      summary: `${repoName}`,
    };
  }

  let branch = "HEAD";
  let ahead = 0;
  let behind = 0;
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;

  for (const line of statusRes.stdout.split("\n")) {
    if (line.startsWith("# branch.head ")) {
      branch = line.slice("# branch.head ".length).trim();
    } else if (line.startsWith("# branch.ab ")) {
      const m = /\+(\d+)\s+-(\d+)/.exec(line);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
    } else if (line.startsWith("? ")) {
      untracked++;
    } else if (line.startsWith("1 ") || line.startsWith("2 ") || line.startsWith("u ")) {
      const xy = line.slice(2, 4);
      if (xy[0] && xy[0] !== ".") staged++;
      if (xy[1] && xy[1] !== ".") unstaged++;
    }
  }

  const dirtyCount = staged + unstaged + untracked;
  const parts = [`${repoName}:${branch}`];
  if (dirtyCount > 0) parts.push(`${dirtyCount} dirty`);
  if (ahead > 0) parts.push(`↑${ahead}`);
  if (behind > 0) parts.push(`↓${behind}`);

  return {
    isRepo: true,
    repoRoot,
    repoName,
    branch,
    ahead,
    behind,
    staged,
    unstaged,
    untracked,
    dirtyCount,
    summary: parts.join(" "),
  };
}

export function gitContextNote(cwd: string = process.cwd()): string {
  const snap = getGitSnapshot(cwd);
  if (!snap.isRepo) return "";
  const details: string[] = [`repo=${snap.repoName}`, `branch=${snap.branch}`];
  if (snap.dirtyCount > 0) {
    details.push(`changes=${snap.staged} staged, ${snap.unstaged} modified, ${snap.untracked} untracked`);
  } else {
    details.push("clean");
  }
  if (snap.ahead > 0 || snap.behind > 0) {
    details.push(`ahead=${snap.ahead} behind=${snap.behind}`);
  }
  return `[Live git status: ${details.join(" | ")}]`;
}
