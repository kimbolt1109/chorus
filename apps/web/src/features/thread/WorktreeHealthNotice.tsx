import type { RpcResult } from "@chorus/core";
import { useEffect, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

/**
 * Warns when the thread's worktree folder or branch disappeared, and offers the two
 * recovery strategies the server implements.
 */
export function WorktreeHealthNotice({
  threadId,
  worktreeKey,
}: {
  threadId: string;
  worktreeKey: string | null;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const [connectionState, setConnectionState] = useState(client.state);
  const [health, setHealth] = useState<RpcResult<"threads.worktreeHealth"> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [recovering, setRecovering] = useState(false);

  useEffect(() => client.onStateChange(setConnectionState), [client]);

  useEffect(() => {
    if (worktreeKey === null || connectionState !== "open") {
      if (worktreeKey === null) setHealth(null);
      return;
    }
    let cancelled = false;
    const load = () => {
      client
        .call("threads.worktreeHealth", { threadId })
        .then((result) => {
          if (!cancelled) setHealth(result);
        })
        .catch(() => {
          if (!cancelled) setHealth(null);
        });
    };
    load();
    window.addEventListener("focus", load);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", load);
    };
  }, [attempt, client, connectionState, threadId, worktreeKey]);

  async function recover(strategy: "recreate" | "detach_to_project") {
    if (recovering) return;
    setRecovering(true);
    try {
      await client.call("threads.recoverWorktree", { threadId, strategy });
      setAttempt((value) => value + 1);
      toast({
        kind: "success",
        title:
          strategy === "recreate"
            ? "Worktree recreated"
            : "Thread switched to the project checkout",
      });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not recover the worktree",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setRecovering(false);
    }
  }

  if (health === null || (health.status !== "missing_dir" && health.status !== "missing_branch")) {
    return null;
  }

  return (
    <div className="thread__health" role="alert">
      <div className="notice notice--warning">
        <Icon name="alert-triangle" />
        <p>
          {health.status === "missing_dir"
            ? "This thread's worktree folder is missing"
            : "This thread's worktree branch is gone"}
          {health.path !== null && (
            <>
              {" "}
              at <span className="mono">{health.path}</span>
            </>
          )}
          . Recreate it, or keep the thread on the project checkout.
        </p>
        <span className="spacer" />
        <Button
          variant="secondary"
          icon="refresh"
          loading={recovering}
          loadingLabel="Recreating…"
          onClick={() => void recover("recreate")}
        >
          Recreate worktree
        </Button>
        <Button variant="ghost" onClick={() => void recover("detach_to_project")}>
          Switch to project checkout
        </Button>
      </div>
    </div>
  );
}
