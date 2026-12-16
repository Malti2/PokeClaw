import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TunnelService, type TunnelLogger } from "../services/tunnel";
import { AgentSession } from "./session";
import { PokeClient, buildAgentMessage } from "../poke/client";
import { loadConfig, DEFAULT_SKILLS_DIR, workspaceDirOf } from "../config";
import { loadSkills, ensureSkillsDir, skillsCatalogNote, type Skill } from "../skills/loader";
import { ensureWorkspace, workspaceContextNote } from "../workspace/workspace";
import { syncMachineContext } from "../workspace/machine-sync";
import { gitContextNote } from "../services/git-watcher";

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const BUNDLED_SKILLS_DIR = join(PROJECT_ROOT, "examples", "skills");

export interface AgentStack {
  tunnel: TunnelService;
  session: AgentSession;
  skills: Skill[];
  workspaceDir: string;
}

/**
 * Shared wiring for every entry point (TUI, --print, tunnel command):
 * config -> workspace + disabled tools + skills -> TunnelService + AgentSession
 * with the workspace context & skill catalog baked into the agent context note.
 */
export function createAgentStack(opts: { logger?: TunnelLogger } = {}): AgentStack {
  const cfg = loadConfig();
  ensureSkillsDir(DEFAULT_SKILLS_DIR);
  const workspaceDir = workspaceDirOf(cfg);
  ensureWorkspace(workspaceDir);
  // Keep MACHINE.md auto-synced (throttled to every 6h) without touching user notes.
  syncMachineContext(workspaceDir);

  // User skills dir first, then custom skillsDirs, then bundled skills as fallback.
  const dirs = [DEFAULT_SKILLS_DIR, ...(cfg.skillsDirs ?? []), BUNDLED_SKILLS_DIR];
  const disabledSkills = new Set(cfg.disabledSkills ?? []);
  const skills = loadSkills(dirs).filter((s) => !disabledSkills.has(s.name));

  const disabledTools = new Set<string>();
  if (cfg.tools) {
    for (const [name, on] of Object.entries(cfg.tools)) {
      if (!on) disabledTools.add(name);
    }
  }

  const tunnel = new TunnelService({
    logger: opts.logger,
    disabledTools,
    skills,
    workspaceDir,
  });
  const skillsNote = skillsCatalogNote(skills);
  const session = new AgentSession(tunnel, new PokeClient(cfg), {
    noteBuilder: (prompt) => {
      const wsNote = workspaceContextNote(workspaceDir);
      const gitNote = gitContextNote(process.cwd());
      const combinedWs = [wsNote, gitNote].filter(Boolean).join("\n");
      return buildAgentMessage(prompt, {
        workspaceNote: combinedWs || undefined,
        skillsNote: skillsNote || undefined,
      });
    },
  });
  return { tunnel, session, skills, workspaceDir };
}
