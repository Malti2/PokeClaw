import { existsSync } from "node:fs";
import { isLoggedIn } from "poke";
import {
  DEFAULT_SKILLS_DIR,
  loadConfig,
  workspaceDirOf,
} from "./config";
import { PokeClient } from "./poke/client";
import { ensureMacHelper, runMacHelper, type MacPermissions } from "./macos/bridge";
import { ensureWorkspace, listWorkspaceFiles } from "./workspace/workspace";
import { loadSkills } from "./skills/loader";

export interface DoctorCheck {
  id: string;
  label: string;
  status: "ok" | "warn" | "fail";
  detail: string;
  fix?: string;
}

export async function runDoctorChecks(): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const cfg = loadConfig();

  // 1. Bun runtime
  const bunVer = typeof process.versions.bun === "string" ? process.versions.bun : null;
  checks.push({
    id: "bun",
    label: "Bun runtime",
    status: bunVer ? "ok" : "fail",
    detail: bunVer ? `v${bunVer}` : "not running under Bun",
  });

  // 2. Poke V2 API key
  const hasKey = new PokeClient(cfg).hasApiKey();
  checks.push({
    id: "poke-key",
    label: "Poke V2 API key",
    status: hasKey ? "ok" : "fail",
    detail: hasKey ? "configured" : "missing",
    fix: hasKey ? undefined : "Run `pokeclaw config set apiKey <key>` (get one at https://poke.com/kitchen/api-keys)",
  });

  // 3. Poke tunnel login
  const loggedIn = isLoggedIn();
  checks.push({
    id: "poke-login",
    label: "Poke tunnel auth",
    status: loggedIn ? "ok" : "warn",
    detail: loggedIn ? "logged in" : "not logged in yet (will prompt on first query)",
  });

  // 4. PokeClaw workspace
  const wsDir = workspaceDirOf(cfg);
  ensureWorkspace(wsDir);
  const wsFiles = listWorkspaceFiles(wsDir);
  checks.push({
    id: "workspace",
    label: "PokeClaw workspace",
    status: existsSync(wsDir) ? "ok" : "warn",
    detail: `${wsDir} (${wsFiles.length} markdown files: ${wsFiles.join(", ")})`,
  });

  // 5. Skills
  const skills = loadSkills([DEFAULT_SKILLS_DIR, ...(cfg.skillsDirs ?? [])]);
  checks.push({
    id: "skills",
    label: "Skills",
    status: "ok",
    detail: `${skills.length} user skill(s) in ${DEFAULT_SKILLS_DIR}`,
  });

  // 6. macOS native Computer Use checks
  if (process.platform === "darwin") {
    let helperOk = false;
    try {
      const bin = await ensureMacHelper();
      helperOk = existsSync(bin);
      checks.push({
        id: "mac-helper",
        label: "macOS native helper (pokeclaw-mac)",
        status: helperOk ? "ok" : "fail",
        detail: helperOk ? `compiled (${bin})` : "binary missing",
      });
    } catch (e) {
      checks.push({
        id: "mac-helper",
        label: "macOS native helper (pokeclaw-mac)",
        status: "fail",
        detail: e instanceof Error ? e.message : String(e),
        fix: "Install Xcode Command Line Tools: xcode-select --install",
      });
    }

    if (helperOk) {
      const perms = await runMacHelper<MacPermissions>(["permissions"]);
      if (perms.ok) {
        checks.push({
          id: "mac-ax",
          label: "macOS Accessibility permission",
          status: perms.data.accessibility ? "ok" : "warn",
          detail: perms.data.accessibility
            ? "granted (ui_snapshot, ui_click, ui_type, ui_hotkey, mac_windows ready)"
            : "NOT granted — UI automation will fail until enabled",
          fix: perms.data.accessibility
            ? undefined
            : "System Settings → Privacy & Security → Accessibility → enable your terminal app",
        });
        checks.push({
          id: "mac-screen",
          label: "macOS Screen Recording permission",
          status: perms.data.screenRecording ? "ok" : "warn",
          detail: perms.data.screenRecording
            ? "granted (screenshot & Set-of-Mark overlays ready)"
            : "NOT granted — screenshots may capture only wallpaper",
          fix: perms.data.screenRecording
            ? undefined
            : "System Settings → Privacy & Security → Screen & System Audio Recording → enable your terminal app",
        });
        const dispSummary = perms.data.screens
          .map((s) => `#${s.index} ${s.w}x${s.h}@${s.scale}x${s.primary ? " (primary)" : ""}`)
          .join(", ");
        checks.push({
          id: "mac-displays",
          label: "macOS Displays",
          status: "ok",
          detail: dispSummary || "none detected",
        });
      }
    }
  }

  return checks;
}

export function formatDoctorReport(checks: DoctorCheck[]): string {
  const lines = ["PokeClaw Doctor:"];
  for (const c of checks) {
    const icon = c.status === "ok" ? "✓" : c.status === "warn" ? "!" : "✗";
    lines.push(`  ${icon} ${c.label}: ${c.detail}`);
    if (c.fix) lines.push(`      → ${c.fix}`);
  }
  return lines.join("\n");
}
