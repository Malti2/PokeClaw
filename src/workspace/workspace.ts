import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { hostname, platform, arch, homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export const DEFAULT_POKECLAW_MD = `# PokeClaw Local Playbook

Instructions for operating this Mac through PokeClaw. (Poke keeps its own personality and cloud memory — this file is strictly about how to work on this machine.)

## Replies
- Send answers to PokeClaw prompts with \`reply_to_terminal\` and skip sending a duplicate reply over iMessage or SMS.
- Always reply in the same language the user writes in (even though PokeClaw's UI and tools are in English).
- For multi-step or longer tasks, always report progress with \`update_progress(percent, status)\` and call \`task_complete(summary)\` once the full task is finished.

## macOS Computer Use Workflow
- Prefer file/shell tools (\`read\`, \`edit\`, \`glob\`, \`grep\`, \`bash\`) whenever a task can be done directly without GUI clicks.
- For GUI tasks:
  1. Switch to or launch the target app with \`mac_apps\` (faster and more reliable than Spotlight).
  2. Inspect UI state with \`ui_snapshot\` (use \`interactiveOnly: "true"\` or \`query\` to keep it compact) or \`screenshot\` with \`annotate: "true"\` (Set-of-Mark \`[e1]\` overlays).
  3. Act using element IDs (\`ui_click\`, \`ui_type\`, \`ui_hotkey\`, \`ui_scroll\`, \`ui_drag\`).
  4. Use \`ui_wait\` after opening apps, submitting forms, or navigating pages instead of guessing delays.
  5. Verify the final visual state with \`screenshot\` or \`ui_snapshot\`.

## Local Workspace & Memory
- Record machine-specific facts (repo paths, preferred apps, local services) in \`MACHINE.md\`.
- Record recurring local workflows, app UI quirks, and task handoffs in \`MEMORY.md\` or \`memory/<topic>.md\`.
`;

export function defaultMachineMd(): string {
  return `# This Mac (PokeClaw Machine Context)

Auto-detected on first run — edit freely or let Poke update it via \`memory_write\`.

- Hostname: ${hostname()}
- Platform: ${platform()} (${arch()})
- Home: ${homedir()}

## Local Preferences & Paths
- Repos / Projects: (add paths here)
- Preferred Browser: (e.g. Safari / Chrome / Arc)
- Preferred Editor: (e.g. Cursor / Xcode / VS Code)
- Notes:
`;
}

export const DEFAULT_MEMORY_MD = `# PokeClaw Local Memory

Machine-specific notes, learned macOS app quirks, local project context, and recurring automations for this computer.
`;

/**
 * Initialize the PokeClaw workspace directory and seed default PokeClaw-specific
 * markdown files if they do not exist yet. Never overwrites existing files.
 */
export function ensureWorkspace(workspaceDir: string): void {
  try {
    mkdirSync(join(workspaceDir, "memory"), { recursive: true });
    const seed: Array<[string, string]> = [
      ["POKECLAW.md", DEFAULT_POKECLAW_MD],
      ["MACHINE.md", defaultMachineMd()],
      ["MEMORY.md", DEFAULT_MEMORY_MD],
    ];
    for (const [name, content] of seed) {
      const p = join(workspaceDir, name);
      if (!existsSync(p)) {
        writeFileSync(p, content, "utf-8");
      }
    }
  } catch {
    // best effort
  }
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Resolve a relative workspace path safely:
 * - Works on both POSIX and Windows (uses path.relative instead of "/")
 * - Blocks ".." traversal and symlinks that point outside the workspace
 */
export function resolveWorkspacePath(workspaceDir: string, relPath: string): string | null {
  const clean = relPath.trim().replace(/^[/\\]+/, "");
  if (!clean) return null;
  const root = resolve(workspaceDir);
  const full = resolve(root, clean);
  if (!isInsideRoot(root, full)) return null;

  // Verify realpath containment for the workspace root and the deepest existing ancestor
  // (plus the target itself if it already exists) so symlinks cannot escape the workspace.
  try {
    const realRoot = existsSync(root) ? realpathSync(root) : root;
    if (existsSync(full)) {
      const realFull = realpathSync(full);
      if (!isInsideRoot(realRoot, realFull)) return null;
    } else {
      let cur = dirname(full);
      while (cur && cur !== dirname(cur) && !existsSync(cur)) {
        cur = dirname(cur);
      }
      if (existsSync(cur)) {
        const realAncestor = realpathSync(cur);
        if (!isInsideRoot(realRoot, realAncestor)) return null;
      }
    }
  } catch {
    return null;
  }

  return full;
}

/** List all markdown files in the workspace root and memory/ subdirectory. */
export function listWorkspaceFiles(workspaceDir: string): string[] {
  const out: string[] = [];
  if (!existsSync(workspaceDir)) return out;
  let realRoot: string;
  try {
    realRoot = realpathSync(workspaceDir);
  } catch {
    return out;
  }
  const walk = (dir: string, depth: number) => {
    if (depth > 2 || !existsSync(dir)) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      try {
        const realFull = realpathSync(full);
        if (!isInsideRoot(realRoot, realFull)) continue;
        const st = statSync(realFull);
        if (st.isDirectory()) {
          walk(full, depth + 1);
        } else if (entry.endsWith(".md")) {
          out.push(relative(workspaceDir, full).replace(/\\/g, "/"));
        }
      } catch {
        // skip unreadable or broken symlinks
      }
    }
  };
  walk(workspaceDir, 0);
  return out.sort();
}

function readTrimmed(filePath: string, maxChars: number): string {
  try {
    if (!existsSync(filePath)) return "";
    const raw = readFileSync(filePath, "utf-8").trim();
    if (!raw) return "";
    return raw.length > maxChars ? raw.slice(0, maxChars) + "\n… (truncated; use memory_read for full file)" : raw;
  } catch {
    return "";
  }
}

/**
 * Build a compact, non-intrusive context note about this Mac's PokeClaw workspace.
 * Kept short and polite so it complements Poke (which is already an agent)
 * rather than competing with Poke's identity or cloud memory.
 */
export function workspaceContextNote(workspaceDir: string): string {
  if (!existsSync(workspaceDir)) return "";
  const files = listWorkspaceFiles(workspaceDir);
  if (files.length === 0) return "";

  const parts: string[] = [
    `Local PokeClaw workspace for this machine (${workspaceDir}):`,
    `Available workspace files: ${files.join(", ")}. You can read/update them with memory_read, memory_write, and memory_search.`,
  ];

  const machine = readTrimmed(join(workspaceDir, "MACHINE.md"), 600);
  if (machine) {
    parts.push(`--- MACHINE.md ---\n${machine}`);
  }
  const memory = readTrimmed(join(workspaceDir, "MEMORY.md"), 700);
  if (memory && memory !== DEFAULT_MEMORY_MD.trim()) {
    parts.push(`--- MEMORY.md ---\n${memory}`);
  }
  return parts.join("\n\n");
}
