import { existsSync, mkdirSync, statSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import { CONFIG_DIR } from "../config";
import { resolveRepoRoot } from "../update";

export const MENUBAR_BIN = join(CONFIG_DIR, "bin", "pokeclaw-menubar");

export function menubarSourcePath(): string {
  return join(resolveRepoRoot(), "native", "macos", "pokeclaw-menubar.swift");
}

export function ensureMenubarBinary(): { ok: boolean; binPath?: string; error?: string } {
  if (platform() !== "darwin") {
    return { ok: false, error: "Menubar status item is only supported on macOS." };
  }
  const src = menubarSourcePath();
  if (!existsSync(src)) {
    return { ok: false, error: `Menubar Swift source missing at ${src}` };
  }

  let needsBuild = !existsSync(MENUBAR_BIN);
  if (!needsBuild) {
    try {
      needsBuild = statSync(src).mtimeMs > statSync(MENUBAR_BIN).mtimeMs;
    } catch {
      needsBuild = true;
    }
  }

  if (needsBuild) {
    mkdirSync(join(CONFIG_DIR, "bin"), { recursive: true });
    const proc = Bun.spawnSync(["swiftc", "-O", src, "-o", MENUBAR_BIN], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    });
    if (proc.exitCode !== 0) {
      return {
        ok: false,
        error: new TextDecoder().decode(proc.stderr).trim() || "swiftc failed",
      };
    }
  }

  return { ok: true, binPath: MENUBAR_BIN };
}

export function launchMenubar(foreground = false): { ok: boolean; message: string } {
  const built = ensureMenubarBinary();
  if (!built.ok || !built.binPath) {
    return { ok: false, message: built.error ?? "Failed to build menubar app." };
  }
  if (foreground) {
    const child = Bun.spawnSync([built.binPath], { stdio: ["inherit", "inherit", "inherit"] });
    return { ok: child.exitCode === 0, message: "Menubar exited." };
  }
  const child = Bun.spawn([built.binPath], {
    stdout: "ignore",
    stderr: "ignore",
    stdin: "ignore",
  });
  child.unref();
  return { ok: true, message: `PokeClaw Menubar launched (PID ${child.pid}). Look for 🌴 in your menu bar.` };
}
