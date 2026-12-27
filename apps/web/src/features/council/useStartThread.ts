import type { Council, PermissionMode } from "@chorus/core";
import { useState } from "react";

import { navigate } from "@/features/routing/routes";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { useToast } from "@/ui/overlays/useToast";

import { councilTitle, decisionThreadText } from "./councilView";

/**
 * "Start a thread from this": a thread in the council's project whose first message is the
 * decision, in the tool of the seat that decided, then open it.
 */
export function useStartThread(council: Council) {
  const { client } = useRpc();
  const { data: shell } = useShell();
  const { preferences } = usePreferences();
  const toast = useToast();
  const [starting, setStarting] = useState(false);

  async function start() {
    const text = decisionThreadText(council);
    if (text === null || starting) return;
    const providers = (shell?.providers ?? []).filter((entry) => entry.profile.enabled);
    const decider =
      council.seats.find((seat) => seat.seatId === council.decision?.seatId) ??
      council.seats.find((seat) => seat.role === "chair");
    const provider =
      providers.find((entry) => entry.profile.id === decider?.model.profileId) ??
      providers.find((entry) => entry.status?.installed && entry.status.signedIn !== "no") ??
      providers[0];
    if (provider === undefined) {
      toast({
        kind: "danger",
        title: "Could not start a thread",
        message: "No tool is available. Turn one on in Settings.",
      });
      return;
    }
    const sameTool = decider?.model.profileId === provider.profile.id;
    const modelId = sameTool ? decider.model.model : provider.status?.models[0]?.id;
    if (modelId === undefined) {
      toast({
        kind: "danger",
        title: "Could not start a thread",
        message: `${provider.profile.label} lists no models yet.`,
      });
      return;
    }
    const modes = provider.capabilities.permissionModes;
    const mode: PermissionMode | undefined =
      [preferences.defaultMode, "ask" as const].find((candidate) => modes.includes(candidate)) ??
      modes[0];
    if (mode === undefined) return;

    setStarting(true);
    try {
      const thread = await client.call("threads.create", {
        projectId: council.projectId,
        profileId: provider.profile.id,
        model: {
          model: modelId,
          ...(sameTool && decider.model.effort !== undefined
            ? { effort: decider.model.effort }
            : {}),
        },
        mode,
        title: councilTitle(council.question),
        worktree: null,
      });
      await client.call("threads.send", {
        threadId: thread.id,
        text,
        attachments: [],
        delivery: "queue",
        composed: true,
      });
      navigate(`/t/${encodeURIComponent(thread.id)}`);
    } catch (failure) {
      toast({
        kind: "danger",
        title: "Could not start a thread",
        message: failure instanceof Error ? failure.message : "Try again.",
      });
    } finally {
      setStarting(false);
    }
  }

  return { start, starting };
}
