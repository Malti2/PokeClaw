import React from "react";
import { Box, Text } from "ink";
import { theme } from "../theme";
import type { DiffLine } from "../../tools/diff";

export interface PendingPermission {
  toolName: string;
  summary: string;
  detail: string;
  diff?: DiffLine[];
}

/**
 * Permission prompt for a tool call requested by Poke.
 * Shows an interactive colored diff preview before overwriting local files.
 * 1 = Yes, 2 = No, 3 = Yes, don't ask again this session.
 */
export function PermissionPrompt({ pending }: { pending: PendingPermission }) {
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.tool} paddingX={1}>
      <Box>
        <Text color={theme.tool} bold>
          ⚠ Poke wants to run:
        </Text>
        <Text> {pending.summary}</Text>
      </Box>
      <Text color={theme.dim}>{pending.detail}</Text>
      {pending.diff && pending.diff.length > 0 && (
        <Box flexDirection="column" marginY={1}>
          {pending.diff.map((line, i) => (
            <Text
              key={`diff-${i}`}
              color={
                line.kind === "add"
                  ? theme.success
                  : line.kind === "del"
                    ? theme.error
                    : line.kind === "hunk" || line.kind === "header"
                      ? theme.brand
                      : theme.dim
              }
            >
              {line.text}
            </Text>
          ))}
        </Box>
      )}
      <Text>
        <Text color={theme.success} bold>
          1
        </Text>
        <Text color={theme.dim}> Yes · </Text>
        <Text color={theme.error} bold>
          2
        </Text>
        <Text color={theme.dim}> No · </Text>
        <Text color={theme.brand} bold>
          3
        </Text>
        <Text color={theme.dim}> Yes, don't ask again this session</Text>
      </Text>
    </Box>
  );
}
