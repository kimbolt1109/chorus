import type { Council } from "@chorus/core";
import { useState } from "react";

import { openFileDraft } from "@/features/panel/fileDraftBus";
import type { PanelTab } from "@/features/panel/Panel";
import { useRpc } from "@/features/sync/useRpc";
import { useToast } from "@/ui/overlays/useToast";

import { adrDraft, type AdrFolder } from "./councilAdr";

/** The most entries one folder search reads; more ADRs than this would hide the highest number. */
const SEARCH_LIMIT = 200;

/**
 * "Save as ADR": drafts the decision as the project's next numbered ADR and opens it unsaved in
 * the right panel's file editor. Nothing is written until the owner saves it there.
 */
export function useDraftAdr(council: Council, onOpenPanel?: (tab?: PanelTab) => void) {
  const { client } = useRpc();
  const toast = useToast();
  const [drafting, setDrafting] = useState(false);

  async function draft() {
    const projectId = council.projectId;
    if (projectId === null || council.decision === null || drafting) return;
    setDrafting(true);
    try {
      const search = (query: AdrFolder) =>
        client.call("files.search", { projectId, query, limit: SEARCH_LIMIT });
      const [adrFolder, decisionsFolder] = await Promise.all([
        search("docs/adr"),
        search("docs/decisions"),
      ]);
      const adr = adrDraft(
        council,
        { "docs/adr": adrFolder, "docs/decisions": decisionsFolder },
        new Date(),
      );
      if (adr === null) return;
      openFileDraft({ projectId, ...adr });
      onOpenPanel?.("files");
    } catch (failure) {
      toast({
        kind: "danger",
        title: "Could not draft the ADR",
        message: failure instanceof Error ? failure.message : "Try again.",
      });
    } finally {
      setDrafting(false);
    }
  }

  return { draft, drafting };
}
