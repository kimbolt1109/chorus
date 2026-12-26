import type { Council } from "@chorus/core";
import { useEffect, useState } from "react";

import { closeFileDraft } from "@/features/panel/fileDraftBus";
import type { PanelTab } from "@/features/panel/Panel";
import { Link } from "@/features/routing/Link";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { EmptyState } from "@/ui/display/EmptyState";
import { useToast } from "@/ui/overlays/useToast";

import { CouncilHead, CouncilStages } from "./CouncilHead";
import { isSettled } from "./councilView";
import { DecisionCard, StatusCard } from "./DecisionCard";
import { Answers, CrossCheck, Verification } from "./Evidence";
import { FollowUp } from "./FollowUp";
import { NewCouncilSheet } from "./NewCouncilSheet";
import { Seats } from "./Seats";
import { useCouncil } from "./useCouncil";
import { useDraftAdr } from "./useDraftAdr";
import { useStartTeamRun } from "./useStartTeamRun";
import { useStartThread } from "./useStartThread";
import "./Council.css";

/** `/council/<id>`: one council, live while it works, with its decision once it has one. */
export function CouncilRoom({
  councilId,
  onOpenPanel,
}: {
  councilId: string;
  /** Opens the right panel; "Save as ADR" shows its draft there. */
  onOpenPanel?(tab?: PanelTab): void;
}) {
  const { council, error, missing, accept } = useCouncil(councilId);

  if (missing) {
    return (
      <EmptyState title="Council not found" icon="circle-x">
        <Link className="council-btn council-btn--secondary" href="/council">
          All councils
        </Link>
      </EmptyState>
    );
  }
  if (council === null) {
    return (
      <div className="council-room council-room--loading" aria-busy="true" aria-live="polite">
        <p className="council-muted">{error ?? "Loading the council…"}</p>
      </div>
    );
  }
  return <Room council={council} accept={accept} onOpenPanel={onOpenPanel} />;
}

function Room({
  council,
  accept,
  onOpenPanel,
}: {
  council: Council;
  accept(next: Council): void;
  onOpenPanel: ((tab?: PanelTab) => void) | undefined;
}) {
  const { client } = useRpc();
  const { data: shell } = useShell();
  const { preferences } = usePreferences();
  const toast = useToast();
  const [sheetOpen, setSheetOpen] = useState(
    () => new URLSearchParams(location.search).get("sheet") === "new",
  );
  const [cancelling, setCancelling] = useState(false);
  const thread = useStartThread(council);
  const teamRun = useStartTeamRun(council);
  const adr = useDraftAdr(council, onOpenPanel);

  // An ADR draft belongs to this room: it goes when the room does.
  useEffect(() => closeFileDraft, []);

  const providers = shell?.providers ?? [];
  const groupName = preferences.groups.find((group) => group.id === council.groupId)?.name ?? null;
  const projectName =
    shell?.projects.find((project) => project.id === council.projectId)?.name ?? null;
  const settled = isSettled(council.status);

  async function cancel() {
    setCancelling(true);
    try {
      accept(await client.call("councils.cancel", { councilId: council.id }));
    } catch (failure) {
      toast({
        kind: "danger",
        title: "Could not cancel the council",
        message: failure instanceof Error ? failure.message : "Try again.",
      });
    } finally {
      setCancelling(false);
    }
  }

  return (
    <div className="council-room">
      <div className="council-room__scroll">
        <div className="council-room__inner">
          <CouncilHead
            council={council}
            providers={providers}
            groupName={groupName}
            projectName={projectName}
            onNew={() => setSheetOpen(true)}
          />
          <CouncilStages
            council={council}
            cancel={
              settled ? null : (
                <button
                  className="council-btn council-btn--secondary council-btn--mini"
                  onClick={() => void cancel()}
                  disabled={cancelling}
                >
                  Cancel
                </button>
              )
            }
          />
          {council.status === "decided" ? (
            <DecisionCard
              council={council}
              providers={providers}
              onStartThread={() => void thread.start()}
              starting={thread.starting}
              onStartTeamRun={() => void teamRun.start()}
              startingTeamRun={teamRun.starting}
              onSaveAdr={() => void adr.draft()}
              draftingAdr={adr.drafting}
            />
          ) : (
            <StatusCard council={council} providers={providers} />
          )}
          <Seats council={council} providers={providers} />
          <Answers council={council} providers={providers} />
          <CrossCheck council={council} providers={providers} />
          <Verification council={council} providers={providers} />
        </div>
      </div>
      {settled && council.decision !== null && (
        <FollowUp council={council} groupName={groupName} onAsked={accept} />
      )}
      {sheetOpen && (
        <NewCouncilSheet initialProjectId={council.projectId} onClose={() => setSheetOpen(false)} />
      )}
    </div>
  );
}
