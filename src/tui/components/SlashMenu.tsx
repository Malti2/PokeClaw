import React from "react";
import { Box, Text } from "ink";
import { theme } from "../theme";

export interface SlashCommand {
  name: string;
  description: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: "/help", description: "Show help" },
  { name: "/copy", description: "Copy last Poke reply to clipboard (pbcopy)" },
  { name: "/paste", description: "Paste clipboard (pbpaste) into input" },
  { name: "/git", description: "Show live Git repo, branch & uncommitted changes" },
  { name: "/health", description: "Check M1 RAM, swap, CPU load & free disk (<10 GB warning)" },
  { name: "/ps", description: "List top CPU processes & detect stuck builds" },
  { name: "/sync", description: "Auto-sync MACHINE.md with packages, runtimes & displays" },
  { name: "/menubar", description: "Launch native macOS menubar status item" },
  { name: "/daemon", description: "Show launchd background daemon status" },
  { name: "/mode", description: "Switch permission mode: /mode ask|auto|readonly" },
  { name: "/doctor", description: "Check Poke auth, workspace & macOS permissions" },
  { name: "/memory", description: "List local PokeClaw workspace & memory files" },
  { name: "/tools", description: "List available tools" },
  { name: "/skills", description: "List installed skills" },
  { name: "/config", description: "Show current config (key redacted)" },
  { name: "/tunnel", description: "Tunnel connection status" },
  { name: "/clear", description: "Clear the transcript" },
  { name: "/exit", description: "Quit pokeclaw" },
];

export function filterSlashCommands(input: string): SlashCommand[] {
  const q = input.toLowerCase();
  return SLASH_COMMANDS.filter((c) => c.name.startsWith(q));
}

export function SlashMenu({
  commands,
  selected,
}: {
  commands: SlashCommand[];
  selected: number;
}) {
  if (commands.length === 0) return null;
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.dim} paddingX={1}>
      {commands.map((c, i) => (
        <Text key={c.name} color={i === selected ? theme.brand : theme.dim} bold={i === selected}>
          {i === selected ? "❯ " : "  "}
          {c.name}
          <Text color={theme.faint}> — {c.description}</Text>
        </Text>
      ))}
    </Box>
  );
}
