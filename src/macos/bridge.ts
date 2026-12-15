import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const SWIFT_SOURCE_PATH = join(PROJECT_ROOT, "native", "macos", "pokeclaw-mac.swift");
export const CACHE_DIR = join(homedir(), ".cache", "pokeclaw");

export type MacHelperResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; needsAccessibility?: boolean };

export interface MacPermissions {
  accessibility: boolean;
  screenRecording: boolean;
  screens: Array<{
    index: number;
    primary: boolean;
    x: number;
    y: number;
    w: number;
    h: number;
    scale: number;
  }>;
}

export interface MacAppInfo {
  name: string;
  bundleId: string;
  pid: number;
  active: boolean;
  hidden: boolean;
}

export interface MacWindowInfo {
  id: number;
  app: string;
  pid: number;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MacScreenshotInfo {
  ok: boolean;
  path: string;
  bytes: number;
  width: number;
  height: number;
  logicalWidth: number;
  logicalHeight: number;
  originX: number;
  originY: number;
  format: "png" | "jpeg";
  annotatedCount: number;
  annotatedIds?: string[];
}

let compileInFlight: Promise<string> | null = null;
let cachedBinaryPath: string | null = null;

function sourceHash(): string {
  const src = readFileSync(SWIFT_SOURCE_PATH, "utf-8");
  return createHash("sha256").update(src).digest("hex").slice(0, 12);
}

/**
 * Compile `native/macos/pokeclaw-mac.swift` once and cache it in ~/.cache/pokeclaw/.
 * Recompiles automatically when the Swift source changes.
 */
export async function ensureMacHelper(): Promise<string> {
  if (process.platform !== "darwin") {
    throw new Error(`macOS native helper is only available on macOS (this machine: ${process.platform}).`);
  }
  if (!existsSync(SWIFT_SOURCE_PATH)) {
    throw new Error(`Swift helper source not found at ${SWIFT_SOURCE_PATH}`);
  }
  const hash = sourceHash();
  const binPath = join(CACHE_DIR, `pokeclaw-mac-${hash}`);
  if (cachedBinaryPath === binPath && existsSync(binPath)) {
    return binPath;
  }
  if (existsSync(binPath)) {
    cachedBinaryPath = binPath;
    return binPath;
  }
  if (!compileInFlight) {
    compileInFlight = (async () => {
      if (!existsSync(CACHE_DIR)) {
        mkdirSync(CACHE_DIR, { recursive: true });
      }
      // Remove stale versions of the binary.
      try {
        for (const f of readdirSync(CACHE_DIR)) {
          if (f.startsWith("pokeclaw-mac-") && f !== `pokeclaw-mac-${hash}`) {
            unlinkSync(join(CACHE_DIR, f));
          }
        }
      } catch {
        // best effort cleanup
      }

      const proc = Bun.spawn(["swiftc", "-O", SWIFT_SOURCE_PATH, "-o", binPath], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const stderr = proc.stderr && typeof proc.stderr !== "number"
        ? await new Response(proc.stderr).text().catch(() => "")
        : "";
      const code = await proc.exited;
      if (code !== 0) {
        throw new Error(
          `Failed to compile macOS helper with swiftc (exit ${code}): ${stderr.trim() || "Install Xcode Command Line Tools: xcode-select --install"}`,
        );
      }
      cachedBinaryPath = binPath;
      return binPath;
    })().finally(() => {
      compileInFlight = null;
    });
  }
  return compileInFlight;
}

/** Run a subcommand of `pokeclaw-mac` and parse its JSON response. */
export async function runMacHelper<T = Record<string, unknown>>(
  args: string[],
  timeoutMs = 30_000,
): Promise<MacHelperResult<T>> {
  let binPath: string;
  try {
    binPath = await ensureMacHelper();
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([binPath, ...args], { stdout: "pipe", stderr: "pipe" });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  const killer = setTimeout(() => {
    try {
      if (proc.exitCode === null) proc.kill();
    } catch {
      // already exited
    }
  }, timeoutMs);

  try {
    const [stdout, stderr] = await Promise.all([
      proc.stdout && typeof proc.stdout !== "number"
        ? new Response(proc.stdout).text().catch(() => "")
        : Promise.resolve(""),
      proc.stderr && typeof proc.stderr !== "number"
        ? new Response(proc.stderr).text().catch(() => "")
        : Promise.resolve(""),
    ]);
    const code = await proc.exited;
    const trimmed = stdout.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (code !== 0 || (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "error" in parsed)) {
          return {
            ok: false,
            error: String(parsed.error ?? (stderr.trim() || `pokeclaw-mac exited with ${code}`)),
            needsAccessibility: Boolean(parsed.needsAccessibility),
          };
        }
        return { ok: true, data: parsed as unknown as T };
      } catch {
        // Fall through to raw error
      }
    }
    if (code !== 0) {
      return {
        ok: false,
        error: `pokeclaw-mac failed (exit ${code}): ${stderr.trim() || trimmed || "no output"}`,
      };
    }
    return { ok: false, error: "pokeclaw-mac returned empty output." };
  } finally {
    clearTimeout(killer);
  }
}
