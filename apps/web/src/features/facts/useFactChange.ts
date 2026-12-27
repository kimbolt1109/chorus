import type { ProjectFactChange, ProjectFactProposal } from "@chorus/core";
import { useEffect, useState } from "react";

import { useConnectionState } from "@/features/sync/useConnectionState";
import { useRpc } from "@/features/sync/useRpc";

/** Long enough that a word typed quickly is asked about once. */
const TYPING_PAUSE_MS = 250;
/** The second click of a double click must not confirm a change that has only just appeared. */
const HOLD_MS = 1_000;

interface Answer {
  readonly change: ProjectFactChange;
  readonly proposal: ProjectFactProposal | null;
  readonly problem: string | null;
}

/** Why the last try to write this change failed. */
interface Failure {
  readonly change: ProjectFactChange;
  readonly message: string;
}

/**
 * Asks the server what a change would write, and writes exactly that. `change` must keep its
 * identity while it stays the same: `proposal` is null whenever it belongs to another one. After a
 * failed write and when the connection is back it asks again, so that the owner can go on.
 */
export function useFactChange(projectId: string, change: ProjectFactChange) {
  const { client } = useRpc();
  const isOnline = useConnectionState() === "open";
  const [answer, setAnswer] = useState<Answer | null>(null);
  /** Kept in place while the next one is worked out. */
  const [lastProposal, setLastProposal] = useState<ProjectFactProposal | null>(null);
  const [isWriting, setIsWriting] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [failedWrites, setFailedWrites] = useState(0);
  /** The proposal that replaced one the owner had confirmed. */
  const [replaced, setReplaced] = useState<ProjectFactProposal | null>(null);
  const [isHeld, setIsHeld] = useState(false);

  useEffect(() => {
    let isCurrent = true;
    const ask = async (): Promise<void> => {
      let proposal: ProjectFactProposal | null = null;
      let problem: string | null = null;
      try {
        proposal = await client.call("projectFacts.propose", { projectId, change });
      } catch (error) {
        problem = messageOf(error);
      }
      if (!isCurrent) return;
      setAnswer({ change, proposal, problem });
      if (proposal !== null) setLastProposal(proposal);
    };
    const timer = setTimeout(() => void ask(), TYPING_PAUSE_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [client, projectId, change, isOnline, failedWrites]);

  useEffect(() => {
    if (!isHeld) return;
    const timer = setTimeout(() => setIsHeld(false), HOLD_MS);
    return () => clearTimeout(timer);
  }, [isHeld]);

  const current = answer?.change === change ? answer : null;
  const proposal = current?.proposal ?? null;

  /** The file that was written, or null when nothing was. */
  async function confirm(): Promise<string | null> {
    if (proposal === null || isWriting || isHeld) return null;
    setIsWriting(true);
    setFailure(null);
    try {
      const { revision } = proposal;
      const result = await client.call("projectFacts.apply", { projectId, change, revision });
      if (result.status === "written") return result.file;
      setAnswer({ change, proposal: result.proposal, problem: null });
      setLastProposal(result.proposal);
      setReplaced(result.proposal);
      setIsHeld(true);
    } catch (error) {
      setAnswer(null);
      setFailure({ change, message: messageOf(error) });
      setFailedWrites((count) => count + 1);
      setIsHeld(true);
    } finally {
      setIsWriting(false);
    }
    return null;
  }

  return {
    proposal,
    lastProposal,
    isAsking: current === null,
    problem: current?.problem ?? (failure?.change === change ? failure.message : null),
    hasFileChanged: proposal !== null && proposal === replaced,
    canConfirm: proposal !== null && !isWriting && !isHeld,
    isWriting,
    confirm,
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Try again.";
}
