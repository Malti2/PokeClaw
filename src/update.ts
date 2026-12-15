import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CONFIG_DIR, loadConfig } from "./config";

const CHECK_STAMP_PATH = join(CONFIG_DIR, "last-update-check");
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const FETCH_TIMEOUT_MS = 5000;

export interface UpdateResult {
  ok: boolean;
  checked: boolean;
  updated: boolean;
  fromSha?: string;
  toSha?: string;
  message: string;
}

export function resolveRepoRoot(): string {
  return resolve(dirname(import.meta.path), "..");
}

function runSync(
  cmd: string[],
  cwd: string,
  timeoutMs = 15_000,
): { ok: boolean; stdout: string; stderr: string } {
  try {
    const proc = Bun.spawnSync(cmd, {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      timeout: timeoutMs,
    });
    return {
      ok: proc.exitCode === 0,
      stdout: new TextDecoder().decode(proc.stdout).trim(),
      stderr: new TextDecoder().decode(proc.stderr).trim(),
    };
  } catch (e) {
    return { ok: false, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
  }
}

function shouldThrottleCheck(now = Date.now()): boolean {
  try {
    if (!existsSync(CHECK_STAMP_PATH)) return false;
    const last = Number(readFileSync(CHECK_STAMP_PATH, "utf-8").trim());
    return Number.isFinite(last) && now - last < CHECK_INTERVAL_MS;
  } catch {
    return false;
  }
}

function recordCheckStamp(now = Date.now()): void {
  try {
    mkdirSync(CONFIG_DIR, { recursive: true });
    writeFileSync(CHECK_STAMP_PATH, String(now), "utf-8");
  } catch {
    // Non-fatal.
  }
}

/**
 * Checks `origin/main` and fast-forwards the PokeClaw checkout when clean and behind.
 * Never overwrites dirty working trees (safe for developers editing PokeClaw locally).
 */
export function checkAndUpdate(opts: { force?: boolean; repoDir?: string } = {}): UpdateResult {
  const repoDir = opts.repoDir ?? resolveRepoRoot();
  if (!existsSync(join(repoDir, ".git"))) {
    return { ok: false, checked: false, updated: false, message: "Not a git checkout; skipping auto-update." };
  }

  if (!opts.force && shouldThrottleCheck()) {
    return { ok: true, checked: false, updated: false, message: "Recently checked for updates." };
  }

  const branchRes = runSync(["git", "rev-parse", "--abbrev-ref", "HEAD"], repoDir, 3000);
  if (!branchRes.ok || branchRes.stdout !== "main") {
    return {
      ok: false,
      checked: false,
      updated: false,
      message: `On branch "${branchRes.stdout || "unknown"}" (auto-update only runs on main).`,
    };
  }

  const statusRes = runSync(["git", "status", "--porcelain"], repoDir, 3000);
  if (!statusRes.ok || statusRes.stdout.length > 0) {
    return {
      ok: false,
      checked: false,
      updated: false,
      message: "Working tree has local changes; skipping update to avoid overwriting them.",
    };
  }

  recordCheckStamp();

  const fetchRes = runSync(["git", "fetch", "origin", "main", "--quiet"], repoDir, FETCH_TIMEOUT_MS);
  if (!fetchRes.ok) {
    return {
      ok: false,
      checked: true,
      updated: false,
      message: `Could not reach origin/main${fetchRes.stderr ? `: ${fetchRes.stderr}` : " (offline?)"}.`,
    };
  }

  const behindRes = runSync(["git", "rev-list", "--count", "HEAD..origin/main"], repoDir, 3000);
  const behind = Number(behindRes.stdout);
  if (!behindRes.ok || !Number.isFinite(behind) || behind <= 0) {
    return { ok: true, checked: true, updated: false, message: "PokeClaw is already up to date." };
  }

  const fromFullSha = runSync(["git", "rev-parse", "HEAD"], repoDir, 3000).stdout;
  const fromSha = fromFullSha.slice(0, 7);
  const pullRes = runSync(["git", "pull", "--ff-only", "origin", "main"], repoDir, 20_000);
  if (!pullRes.ok) {
    return {
      ok: false,
      checked: true,
      updated: false,
      fromSha,
      message: `Fast-forward update failed: ${pullRes.stderr || "branch diverged"}.`,
    };
  }

  const toSha = runSync(["git", "rev-parse", "--short", "HEAD"], repoDir, 3000).stdout;

  // Refresh dependencies; if install fails, roll back the clean tree so PokeClaw remains runnable.
  const installRes = runSync(["bun", "install", "--silent"], repoDir, 60_000);
  if (!installRes.ok) {
    if (fromFullSha) {
      runSync(["git", "reset", "--merge", fromFullSha], repoDir, 5000);
    }
    return {
      ok: false,
      checked: true,
      updated: false,
      fromSha,
      message: `Dependency install failed after pulling ${toSha}; rolled back to ${fromSha}: ${installRes.stderr || "bun install failed"}`,
    };
  }
  runSync(["git", "checkout", "--", "bun.lock"], repoDir, 5000);

  return {
    ok: true,
    checked: true,
    updated: true,
    fromSha,
    toSha,
    message: `Updated PokeClaw (${fromSha} → ${toSha}, ${behind} commit${behind === 1 ? "" : "s"}).`,
  };
}

/**
 * Runs a fast, rate-limited auto-update before starting the interactive TUI.
 * Returns the UpdateResult if an update was applied and the caller should re-exec the new code.
 */
export function maybeAutoUpdateOnStartup(): UpdateResult | null {
  if (process.env.POKECLAW_NO_AUTO_UPDATE === "1") return null;
  const cfg = loadConfig();
  if (cfg.autoUpdate === false) return null;
  const res = checkAndUpdate({ force: false });
  return res.updated ? res : null;
}
