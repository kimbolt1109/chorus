import type { BackendCli, BackendCliOverview, BackendView } from "@chorus/core";
import { useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { BackendFormDialog } from "./BackendFormDialog";
import { CLI_ORDER } from "./backendsModel";
import type { TestOutcome } from "./BackendRow";
import { ToolCard, type ToolCardActions } from "./ToolCard";

/**
 * The coding tools and their saved backends. Every action calls one backends RPC, then reloads
 * the overview. Tokens are never held here: a reveal lives in its own row for REVEAL_MS.
 */
export function BackendsPanel({
  overviews,
  error,
  reload,
}: {
  overviews: readonly BackendCliOverview[] | null;
  error: string | null;
  reload(): Promise<void>;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const [editor, setEditor] = useState<{ cli: BackendCli; backend: BackendView | null } | null>(
    null,
  );
  const [outcomes, setOutcomes] = useState<Record<string, TestOutcome>>({});
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  async function perform(key: string, failure: string, action: () => Promise<void>) {
    setPendingKey(key);
    try {
      await action();
    } catch (caught) {
      toast({
        kind: "danger",
        title: failure,
        message: caught instanceof Error ? caught.message : "Try again.",
      });
    } finally {
      setPendingKey(null);
    }
  }

  const actions: ToolCardActions = {
    addBackend: (cli) => setEditor({ cli, backend: null }),
    editBackend: (backend) => setEditor({ cli: backend.cli, backend }),
    cloneBackend: (backend) =>
      void perform(`clone:${backend.id}`, "Could not clone the backend", async () => {
        const copy = await client.call("backends.clone", { id: backend.id });
        await reload();
        toast({ kind: "success", title: `Cloned as ${copy.name}` });
      }),
    askDelete: (backend) => setConfirmingId(backend.id),
    cancelDelete: () => setConfirmingId(null),
    confirmDelete: (backend) =>
      void perform(`delete:${backend.id}`, "Could not delete the backend", async () => {
        await client.call("backends.remove", { id: backend.id });
        setConfirmingId(null);
        setOutcomes((current) => withoutKey(current, backend.id));
        await reload();
        toast({ kind: "success", title: `Deleted ${backend.name}` });
      }),
    testBackend: (backend) =>
      void perform(`test:${backend.id}`, "Could not run the connection test", async () => {
        const result = await client.call("backends.test", { id: backend.id });
        setOutcomes((current) => ({
          ...current,
          [backend.id]: { result, testedAt: Date.now() },
        }));
      }),
    useEverywhere: (overview, backend) =>
      void perform(
        `everywhere:${overview.cli}`,
        "Could not change the tool's settings",
        async () => {
          const after = await client.call("backends.useEverywhere", {
            cli: overview.cli,
            backendId: backend?.id ?? null,
          });
          await reload();
          if (after.previousSetupSaved === true) {
            toast({
              kind: "warning",
              title: `${overview.displayName} keeps the provider in its settings file`,
              message:
                "It was changed after the switch. Restore previous setup again to replace it.",
            });
            return;
          }
          toast({
            kind: "success",
            title:
              backend === null
                ? `${overview.displayName} is back on its previous setup`
                : `${overview.displayName} now uses ${backend.name} everywhere`,
          });
        },
      ),
    signIn: (overview) =>
      void perform(`signin:${overview.cli}`, "Could not start sign-in", async () => {
        const result = await client.call("backends.signIn", { cli: overview.cli });
        toast({ kind: result.launched ? "info" : "warning", title: result.message });
      }),
    checkAgain: () => void reload(),
  };

  if (overviews === null) {
    if (error === null) return <p className="set-muted">Loading the coding tools…</p>;

    return (
      <div className="notice notice--danger" role="alert">
        <Icon name="alert-circle" />
        <div className="set-retry">
          <p>{error}</p>
          <button
            type="button"
            className="set-btn set-btn--secondary"
            onClick={() => void reload()}
          >
            <Icon name="refresh" size="sm" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  const ordered = CLI_ORDER.flatMap((cli) => overviews.filter((overview) => overview.cli === cli));

  return (
    <div className="set-stack">
      {ordered.map((overview) => (
        <ToolCard
          key={overview.cli}
          overview={overview}
          outcomes={outcomes}
          pendingKey={pendingKey}
          confirmingId={confirmingId}
          actions={actions}
        />
      ))}
      {editor !== null && (
        <BackendFormDialog
          cli={editor.cli}
          cliName={
            overviews.find((overview) => overview.cli === editor.cli)?.displayName ?? editor.cli
          }
          backend={editor.backend ?? undefined}
          onClose={() => setEditor(null)}
          onSaved={() => {
            setEditor(null);
            void reload();
          }}
        />
      )}
    </div>
  );
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([entry]) => entry !== key));
}
