import { bashTool } from "./bash";
import { batchEditTool } from "./batch-edit";
import { editTool } from "./edit";
import { globTool } from "./glob";
import { grepTool } from "./grep";
import { listTool } from "./list";
import { readTool } from "./read";
import {
  createProgressTool,
  createTaskCompleteTool,
  createUpdateProgressTool,
  type ProgressEvent,
  type TaskCompleteEvent,
} from "./progress";
import { createReplyTool } from "./reply";
import { createTodoTools, TodoStore } from "./todo";
import { webfetchTool } from "./webfetch";
import { writeTool } from "./write";
import { screenshotTool } from "./screenshot";
import {
  uiSnapshotTool,
  uiClickTool,
  uiTypeTool,
  uiHotkeyTool,
  uiScrollTool,
  uiDragTool,
  uiWaitTool,
} from "./ui";
import { macAppsTool, macWindowsTool, clipboardTool } from "./macos";
import {
  systemHealthTool,
  processMonitorTool,
  processKillTool,
  notifyTool,
  macWorkspaceArrangeTool,
} from "./system";
import { createMemoryTools } from "./memory";
import { createLoadSkillTool } from "./skill";
import type { Skill } from "../skills/loader";
import type { ToolContext, ToolDefinition, ToolResult } from "./types";

export interface ToolManagerOptions {
  todoStore?: TodoStore;
  /** Called when Poke invokes `reply_to_terminal` with its answer. */
  onReplyToTerminal?: (answer: string) => void;
  /** Called when Poke invokes `progress_update` / `update_progress` with a progress event. */
  onProgress?: (ev: ProgressEvent) => void;
  /** Called when Poke invokes `task_complete` to mark a task as finished. */
  onTaskComplete?: (ev: TaskCompleteEvent) => void;
  /** Tool names to exclude from the registry (user config). */
  disabledTools?: Set<string>;
  /** Loaded skills; enables the `load_skill` tool when non-empty. */
  skills?: Skill[];
  /** PokeClaw local workspace directory; enables memory_read/write/search when set. */
  workspaceDir?: string;
}

/**
 * Single source of truth for the local tool registry.
 * The tunnel advertises these tools to Poke and executes them locally.
 */
export class ToolManager {
  private readonly tools = new Map<string, ToolDefinition>();
  readonly todoStore: TodoStore;

  constructor(opts: ToolManagerOptions = {}) {
    this.todoStore = opts.todoStore ?? new TodoStore();
    const disabled = opts.disabledTools ?? new Set<string>();
    const defs: ToolDefinition[] = [
      readTool,
      writeTool,
      editTool,
      batchEditTool,
      listTool,
      globTool,
      grepTool,
      bashTool,
      webfetchTool,
      screenshotTool,
      uiSnapshotTool,
      uiClickTool,
      uiTypeTool,
      uiHotkeyTool,
      uiScrollTool,
      uiDragTool,
      uiWaitTool,
      macAppsTool,
      macWindowsTool,
      macWorkspaceArrangeTool,
      clipboardTool,
      systemHealthTool,
      processMonitorTool,
      processKillTool,
      notifyTool,
      ...createTodoTools(this.todoStore),
    ];
    if (opts.workspaceDir) {
      defs.push(...createMemoryTools(opts.workspaceDir));
    }
    if (opts.skills && opts.skills.length > 0) {
      defs.push(createLoadSkillTool(opts.skills));
    }
    if (opts.onProgress) {
      defs.push(createUpdateProgressTool(opts.onProgress));
      defs.push(createProgressTool(opts.onProgress));
    }
    if (opts.onTaskComplete) {
      defs.push(createTaskCompleteTool(opts.onTaskComplete));
    }
    if (opts.onReplyToTerminal) {
      defs.push(createReplyTool(opts.onReplyToTerminal));
    }
    for (const d of defs) {
      if (!disabled.has(d.name)) this.tools.set(d.name, d);
    }
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()];
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  async execute(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
    const tool = this.tools.get(name);
    if (!tool) {
      return { output: `Error: unknown tool "${name}".`, isError: true };
    }
    try {
      return await tool.handler(args, ctx);
    } catch (e) {
      return { output: `Error: ${e instanceof Error ? e.message : String(e)}`, isError: true };
    }
  }

  /**
   * Execute a tool in the current working directory and return its output.
   * Used by the Poke tunnel service for incoming tool calls.
   */
  async executeTool(toolName: string, args: unknown): Promise<string> {
    const safeArgs =
      typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
    const result = await this.execute(toolName, safeArgs, { cwd: process.cwd() });
    return result.output;
  }
}
