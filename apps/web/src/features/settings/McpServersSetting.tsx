import type { McpServerMode, McpServerView, Preferences } from "@chorus/core";
import { useEffect, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Select } from "@/ui/controls/Select";
import { Switch } from "@/ui/controls/Switch";
import { Icon } from "@/ui/icons/Icon";

import "./McpServersSetting.css";

const MODES: readonly { value: McpServerMode; label: string }[] = [
  { value: "private", label: "When used, one per session" },
  { value: "shared", label: "When used, one for all sessions" },
  { value: "direct", label: "With every session" },
];

function placeOf({ scope, project }: McpServerView): string {
  if (scope === "plugin") return "From a plugin";
  return project === null ? "In your user settings" : `In ${project}`;
}

/** When Claude Code's MCP servers start: a switch for all of them, and a choice for each. */
export function McpServersSetting({
  preferences,
  busy,
  onSave,
}: {
  preferences: Preferences;
  busy: boolean;
  onSave(changes: Partial<Preferences>, failure: string): Promise<boolean>;
}) {
  const { startMcpWhenUsed, mcpServerModes } = preferences;
  return (
    <div className="pref pref--single">
      <Switch
        label="Start MCP servers only when they are used"
        description="Claude Code sees all tools of your MCP servers, and Uriel starts a server at its first call. This saves memory in every session that does not use it. Changes count for new sessions."
        checked={startMcpWhenUsed}
        disabled={busy}
        onChange={(on) =>
          void onSave({ startMcpWhenUsed: on }, "Could not save when MCP servers start")
        }
      />
      {startMcpWhenUsed && (
        <McpServerList
          modes={mcpServerModes}
          busy={busy}
          onChoose={(id, mode) =>
            void onSave(
              { mcpServerModes: { ...mcpServerModes, [id]: mode } },
              "Could not save how the MCP server starts",
            )
          }
        />
      )}
    </div>
  );
}

function McpServerList({
  modes,
  busy,
  onChoose,
}: {
  modes: Preferences["mcpServerModes"];
  busy: boolean;
  onChoose(id: string, mode: McpServerMode): void;
}) {
  const { client } = useRpc();
  const [connectionState, setConnectionState] = useState(client.state);
  const [servers, setServers] = useState<McpServerView[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => client.onStateChange(setConnectionState), [client]);

  useEffect(() => {
    if (connectionState !== "open") return;
    let cancelled = false;
    client
      .call("mcpServers.list", {})
      .then((loaded) => {
        if (cancelled) return;
        setServers(loaded.servers);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(reason instanceof Error ? reason.message : "Could not read the MCP servers.");
      });
    return () => {
      cancelled = true;
    };
  }, [client, connectionState, modes]);

  if (error !== null) {
    return (
      <div className="notice notice--danger" role="alert">
        <Icon name="alert-circle" />
        <p>{error}</p>
      </div>
    );
  }
  if (servers === null) return null;
  if (servers.length === 0) {
    return (
      <p className="faint">
        An MCP server appears here after a Claude Code session has started it.
      </p>
    );
  }
  return (
    <ul className="mcp-servers">
      {servers.map((server) => (
        <li key={server.id}>
          <Select
            label={server.name}
            value={server.mode}
            disabled={busy || server.directReason !== null}
            onChange={(event) => onChoose(server.id, event.target.value as McpServerMode)}
          >
            {MODES.filter(({ value }) => value !== "shared" || server.canShare).map((mode) => (
              <option key={mode.value} value={mode.value}>
                {mode.label}
              </option>
            ))}
          </Select>
          <p className="faint">
            {placeOf(server)}.
            {server.directReason !== null &&
              ` Claude Code has to start it itself. ${server.directReason}`}
          </p>
        </li>
      ))}
    </ul>
  );
}
