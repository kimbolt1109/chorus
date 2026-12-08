import type { TurnItem } from "@chorus/core";
import { useContext, useEffect, useRef, useState } from "react";

import { RpcContext } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Badge } from "@/ui/display/Badge";
import { Icon } from "@/ui/icons/Icon";

import { useWorkspaceRoot } from "./useWorkspaceRoot";
import { relativeToRoot } from "./workspacePaths";

type CommandItem = Extract<TurnItem, { type: "command" }>;

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function CommandCard({
  item,
  threadId,
  onStop,
}: {
  item: CommandItem;
  threadId?: string;
  onStop?(): void;
}) {
  const rpc = useContext(RpcContext);
  const workspaceRoot = useWorkspaceRoot();
  // The workspace root is the default directory, so only a different one is worth showing.
  const shownCwd = item.cwd ? relativeToRoot(item.cwd, workspaceRoot) : null;
  const running = item.status === "running";
  const [liveOutput, setLiveOutput] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const outRef = useRef<HTMLPreElement>(null);
  const followRef = useRef(true);

  // Subscribe to live unpersisted output while the command is running.
  useEffect(() => {
    if (!running || !threadId || !rpc) return;
    let active = true;
    const unsubscribe = rpc.client.subscribe(
      { kind: "output", threadId, itemId: item.id },
      {
        snapshot: () => undefined,
        event: () => undefined,
        synced: () => undefined,
        ended: () => undefined,
        output: (mode, text) => {
          if (!active) return;
          setLiveOutput((current) => (mode === "replace" ? text : (current ?? "") + text));
        },
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [rpc, running, threadId, item.id]);

  useEffect(() => {
    if (!running) return;
    setElapsedSeconds(0);
    const timer = window.setInterval(() => {
      setElapsedSeconds((current) => current + 1);
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [running, item.id]);

  const displayedOutput = running
    ? (liveOutput ?? item.outputPreview ?? "")
    : (item.outputPreview ?? liveOutput ?? "");

  useEffect(() => {
    const element = outRef.current;
    if (element === null || !followRef.current) return;
    element.scrollTop = element.scrollHeight;
  }, [displayedOutput]);

  function onOutputScroll() {
    const element = outRef.current;
    if (element === null) return;
    followRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
  }

  return (
    <div
      className="cmdcard"
      data-status={item.status === "failed" ? "error" : running ? "running" : undefined}
    >
      {running && <div className="cmdcard__progress" aria-hidden="true" />}
      <div className="cmdcard__head">
        <Icon name="terminal" />
        <code className="cmdcard__cmd mono truncate">
          <span className="cmdcard__prompt" aria-hidden="true">
            $
          </span>
          {item.command}
        </code>
        {shownCwd !== null && (
          <span className="path mono truncate" title={item.cwd ?? undefined}>
            {shownCwd}
          </span>
        )}
        <span className="spacer" />
        {running && (
          <span className="cmdcard__timer num" aria-label="Elapsed time">
            {formatElapsed(elapsedSeconds)}
          </span>
        )}
        {running && onStop && (
          <Button variant="ghost" onClick={onStop}>
            Stop command
          </Button>
        )}
        {item.exitCode !== undefined && (
          <Badge variant={item.exitCode === 0 ? "success" : "danger"}>exit {item.exitCode}</Badge>
        )}
      </div>
      {(displayedOutput !== "" || running) && (
        <pre
          ref={outRef}
          className="cmdcard__out"
          aria-label="Command output"
          onScroll={onOutputScroll}
        >
          {displayedOutput}
          {running && <span className="caret" aria-hidden="true" />}
        </pre>
      )}
    </div>
  );
}
