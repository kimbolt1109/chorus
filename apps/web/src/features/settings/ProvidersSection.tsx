import { useState, type ReactNode } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { BackendsPanel } from "./BackendsPanel";
import { formatImportResult } from "./backendsModel";
import type { BackendsState } from "./useBackends";
import { SettingsSection } from "./SettingsSection";

export const PROVIDERS_DESCRIPTION =
  "Each coding tool runs on its own account or on a saved backend. Use everywhere writes the backend's token into that tool's own settings file, so the tool uses it from any terminal.";

/** The Providers and backends section: each tool, its saved backends, and the provider profiles. */
export function ProvidersSection({
  backends,
  sectionRef,
  onAddAcp,
  children,
}: {
  backends: BackendsState;
  sectionRef?(element: HTMLElement | null): void;
  onAddAcp(): void;
  children: ReactNode;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const [importing, setImporting] = useState(false);

  async function importSwitchboard() {
    setImporting(true);
    try {
      const result = await client.call("backends.importSwitchboard", {});
      toast({ kind: "success", title: formatImportResult(result.imported, result.skipped) });
      await backends.reload();
    } catch (failure) {
      toast({
        kind: "danger",
        title: "Could not import from Switchboard",
        message: failure instanceof Error ? failure.message : "Try again.",
      });
    } finally {
      setImporting(false);
    }
  }

  return (
    <SettingsSection
      id="providers"
      title="Providers and backends"
      description={PROVIDERS_DESCRIPTION}
      sectionRef={sectionRef}
      action={
        <>
          <button
            type="button"
            className="set-btn set-btn--secondary set-btn--mini"
            title="Reads ~/.switchboard/state.json. Tokens go straight into Uriel's encrypted store and are never shown."
            disabled={importing}
            onClick={() => void importSwitchboard()}
          >
            <Icon name="upload" size="sm" />
            Import from Switchboard
          </button>
          <Button icon="plus" size="mini" onClick={onAddAcp}>
            Add ACP provider
          </Button>
        </>
      }
    >
      <BackendsPanel
        overviews={backends.overviews}
        error={backends.error}
        reload={backends.reload}
      />
      {children}
    </SettingsSection>
  );
}
