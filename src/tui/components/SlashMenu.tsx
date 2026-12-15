import React from "react";
import { Box, Text } from "ink";
import { theme } from "../theme";

export interface SlashCommand {
  name: string;
  description: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: "/help", description: "Show help" },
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
