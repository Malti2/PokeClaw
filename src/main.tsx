#!/usr/bin/env bun
import { Command } from "commander";
import { render } from "ink";
import React, { useState } from "react";
import { DEFAULT_REPLY_TIMEOUT_MS } from "./agent/session";
import { createAgentStack } from "./agent/bootstrap";
import { PokeClient } from "./poke/client";
import { App } from "./tui/App";
import { OnboardingScreen } from "./tui/Onboarding";
import { runSetup } from "./setup";
import { checkAndUpdate, maybeAutoUpdateOnStartup } from "./update";
import { formatDoctorReport, runDoctorChecks } from "./doctor";
import { listWorkspaceFiles } from "./workspace/workspace";
import {
  getConfigValue,
  loadConfig,
  permissionModeOf,
  redactConfig,
  setConfigValue,
} from "./config";

const program = new Command();

program
  .name("pokeclaw")
  .version("0.2.0")
  .description("OpenClaw-style macOS & terminal agent powered by Poke")
  .option("-p, --print <query>", "Non-interactive: send one query, print the answer, exit");

program
  .command("tunnel")
  .description("Start the Poke tunnel standalone (exposes local tools & macOS computer use to Poke)")
  .argument("[token]", "Login token override (falls back to Poke login / device flow)")
  .action(async (token: string | undefined) => {
    const ts = () => new Date().toISOString().slice(11, 19);
    const { tunnel } = createAgentStack({ logger: (msg) => console.log(`[${ts()}] ${msg}`) });
    const mode = permissionModeOf(loadConfig());
    tunnel.setPermissionHandler(async ({ tool }) => {
      if (mode === "readonly") {
        console.error(`[tunnel] denying ${tool.name} (readonly mode)`);
        return "deny";
      }
      console.error(`[tunnel] auto-allowing ${tool.name} (non-interactive mode)`);
      return "allow";
    });
    try {
      await tunnel.connect(token);
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      await tunnel.stop().catch(() => {});
      process.exit(1);
    }
    console.log(`Tunnel connected (${tunnel.listTools().length} tools). Press Ctrl+C to stop.`);
    await new Promise(() => {});
  });

program
  .command("doctor")
  .description("Check Poke auth, local workspace, skills, and macOS Computer Use permissions")
  .action(async () => {
    const checks = await runDoctorChecks();
    console.log(formatDoctorReport(checks));
    const hasFail = checks.some((c) => c.status === "fail");
    process.exit(hasFail ? 1 : 0);
  });

program
  .command("status")
  .description("Show PokeClaw config, workspace, tools, and skills summary")
  .action(() => {
    const cfg = loadConfig();
    const stack = createAgentStack();
    const files = listWorkspaceFiles(stack.workspaceDir);
    console.log("PokeClaw Status");
    console.log(`  Permission mode: ${permissionModeOf(cfg)}`);
    console.log(`  Tools enabled:   ${stack.tunnel.listTools().length}`);
    console.log(`  Skills loaded:   ${stack.skills.length}${stack.skills.length ? ` (${stack.skills.map((s) => s.name).join(", ")})` : ""}`);
    console.log(`  Workspace:       ${stack.workspaceDir} (${files.join(", ") || "empty"})`);
    console.log(`  Poke API key:    ${new PokeClient(cfg).hasApiKey() ? "configured" : "missing"}`);
  });

program
  .command("setup")
  .description("Check dependencies and install what's missing (per OS)")
  .action(async () => {
    const ok = await runSetup();
    process.exit(ok ? 0 : 1);
  });

program
  .command("update")
  .description("Pull the latest PokeClaw Desktop version from GitHub and refresh dependencies")
  .action(() => {
    const res = checkAndUpdate({ force: true });
    console.log(res.message);
    process.exit(res.checked || res.updated ? 0 : 1);
  });

const configCmd = program.command("config").description("Manage pokeclaw configuration");

configCmd
  .command("set <key> <value>")
  .description("Set a config value (keys: apiKey, baseUrl, permissionMode, tools, skillsDirs, disabledSkills, workspaceDir)")
  .action((key: string, value: string) => {
    try {
      setConfigValue(key, value);
      console.log(`Set ${key}.`);
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    }
  });

configCmd
  .command("get <key>")
  .description("Get a config value")
  .action((key: string) => {
    try {
      const v = getConfigValue(key);
      console.log(v ?? "");
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    }
  });

configCmd
  .command("list")
  .description("List config values (apiKey is redacted)")
  .action(() => {
    const cfg = redactConfig(loadConfig());
    for (const [k, v] of Object.entries(cfg)) {
      console.log(`${k}=${v}`);
    }
  });

/**
 * Single Ink root: the onboarding is a fullscreen screen inside the same
 * render() call, so there is no unmount/remount cycle around the key prompt.
 */
function Root() {
  const [onboarded, setOnboarded] = useState(() => new PokeClient().hasApiKey());
  if (!onboarded) {
    return <OnboardingScreen onComplete={() => setOnboarded(true)} />;
  }
  return <App />;
}

program.action(async () => {
  const opts = program.opts<{ print?: string }>();

  if (opts.print) {
    await runPrint(opts.print);
    return;
  }

  if (!new PokeClient().hasApiKey() && !(process.stdin.isTTY && process.stdout.isTTY)) {
    console.error("No Poke API key found.");
    console.error("");
    console.error("Get a V2 API key at https://poke.com/kitchen/api-keys, then run:");
    console.error("  pokeclaw config set apiKey <your-key>");
    console.error("or export POKE_API_KEY=<your-key>");
    process.exit(1);
  }
  const updated = maybeAutoUpdateOnStartup();
  if (updated) {
    console.error(`${updated.message} Restarting…`);
    const child = Bun.spawnSync([process.execPath, ...process.argv.slice(1)], {
      stdio: ["inherit", "inherit", "inherit"],
      env: { ...process.env, POKECLAW_NO_AUTO_UPDATE: "1" },
    });
    process.exit(child.exitCode ?? 0);
  }

  render(<Root />);
});

async function runPrint(query: string): Promise<void> {
  // Tunnel internals go to stderr so stdout carries only the answer.
  const { tunnel, session } = createAgentStack({
    logger: (msg) => console.error(`[tunnel] ${msg}`),
  });
  const mode = permissionModeOf(loadConfig());
  tunnel.setPermissionHandler(async ({ tool }) => {
    if (mode === "readonly") {
      console.error(`[print] denying ${tool.name} (readonly mode)`);
      return "deny";
    }
    console.error(`[print] auto-allowing ${tool.name} (non-interactive --print)`);
    return "allow";
  });
  tunnel.onToolEvent((ev) => {
    if (ev.type === "tool-start") {
      console.error(`[tool] ${ev.name} …`);
    } else {
      console.error(`[tool] ${ev.name} ${ev.isError ? "✗" : "✓"} (${((ev.ms ?? 0) / 1000).toFixed(1)}s)`);
    }
  });

  const controller = new AbortController();
  process.on("SIGINT", () => controller.abort());
  try {
    const answer = await session.ask(query, {
      signal: controller.signal,
      timeoutMs: DEFAULT_REPLY_TIMEOUT_MS,
    });
    console.log(answer);
  } catch (e) {
    console.error(`Error: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  } finally {
    await tunnel.stop();
  }
}

program.parseAsync(process.argv);
