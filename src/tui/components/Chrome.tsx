import React from "react";
import { Box, Text } from "ink";
import { theme } from "../theme";

export function Header({ cwd, gitSummary }: { cwd: string; gitSummary?: string }) {
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Box>
        <Text color={theme.brand} bold>
          🌴 pokeclaw
        </Text>
        <Text color={theme.dim}> via Poke</Text>
        {gitSummary ? (
          <>
            <Text color={theme.faint}> · </Text>
            <Text color={theme.accent}>{gitSummary}</Text>
          </>
        ) : null}
      </Box>
      <Text color={theme.faint}>{cwd}</Text>
    </Box>
  );
}

export function StatusBar({
  connected,
  reconnecting,
  permissionMode,
  toolCount,
  skillCount,
  healthSummary,
  hasResourceWarning,
}: {
  connected: boolean;
  reconnecting?: boolean;
  permissionMode: string;
  toolCount?: number;
  skillCount?: number;
  healthSummary?: string;
  hasResourceWarning?: boolean;
}) {
  const label = connected ? "connected" : reconnecting ? "reconnecting…" : "disconnected";
  return (
    <Box marginTop={1} flexWrap="wrap">
      <Text color={connected ? theme.success : reconnecting ? theme.warning : theme.error}>
        {connected ? "●" : reconnecting ? "◌" : "○"}
      </Text>
      <Text color={theme.dim}> poke {label}</Text>
      <Text color={theme.faint}> · </Text>
      <Text color={theme.dim}>{permissionMode} mode</Text>
      {typeof toolCount === "number" && (
        <>
          <Text color={theme.faint}> · </Text>
          <Text color={theme.dim}>{toolCount} tools</Text>
        </>
      )}
      {typeof skillCount === "number" && skillCount > 0 && (
        <>
          <Text color={theme.faint}> · </Text>
          <Text color={theme.dim}>{skillCount} skills</Text>
        </>
      )}
      {healthSummary && (
        <>
          <Text color={theme.faint}> · </Text>
          <Text color={hasResourceWarning ? theme.warning : theme.dim}>
            {hasResourceWarning ? `⚠ ${healthSummary}` : healthSummary}
          </Text>
        </>
      )}
      <Text color={theme.faint}> · </Text>
      <Text color={theme.faint}>Ctrl+C exit · Esc abort</Text>
    </Box>
  );
}
