import type { BackendCli, BackendCliOverview, BackendView, DotSpriteId } from "@chorus/core";
import type { ReactNode } from "react";

import { Icon } from "@/ui/icons/Icon";

import { isInUseEverywhere } from "./backendsModel";
import { BackendRow, type TestOutcome } from "./BackendRow";
import { VoiceMark } from "./VoiceMark";

const TOOL_SPRITE: Record<BackendCli, DotSpriteId> = {
  claude: "claude",
  codex: "codex",
  opencode: "opencode",
  qwen: "qwen",
};

export interface ToolCardActions {
  addBackend(cli: BackendCli): void;
  editBackend(backend: BackendView): void;
  cloneBackend(backend: BackendView): void;
  askDelete(backend: BackendView): void;
  cancelDelete(): void;
  confirmDelete(backend: BackendView): void;
  testBackend(backend: BackendView): void;
  useEverywhere(overview: BackendCliOverview, backend: BackendView | null): void;
  signIn(overview: BackendCliOverview): void;
  checkAgain(): void;
}

/**
 * One coding tool: installed and sign-in state, what is active everywhere, the settings file
 * it writes, and its saved backends.
 */
export function ToolCard({
  overview,
  outcomes,
  pendingKey,
  confirmingId,
  actions,
}: {
  overview: BackendCliOverview;
  outcomes: Readonly<Record<string, TestOutcome>>;
  pendingKey: string | null;
  confirmingId: string | null;
  actions: ToolCardActions;
}) {
  const headingId = `set-tool-${overview.cli}-h`;
  const busy = pendingKey !== null;
  const canRestore = overview.everywhere.mode === "custom" || overview.previousSetupSaved === true;
  const accountText = accountLabel(overview);

  return (
    <section className="set-card set-prov" aria-labelledby={headingId}>
      <header className="set-prov__head">
        <VoiceMark sprite={TOOL_SPRITE[overview.cli]} size={32} />
        <div>
          <h3 className="set-tool__name" id={headingId}>
            {overview.displayName}
          </h3>
          <div className="set-tool__sub">
            {overview.installed
              ? overview.version === null
                ? "Installed"
                : `Installed · version ${overview.version}`
              : "Not installed"}
          </div>
        </div>
        <div className="set-prov__status">
          {overview.installed && (
            <span
              className={
                overview.auth.loggedIn ? "set-chip set-chip--ok" : "set-chip set-chip--warn"
              }
            >
              {overview.auth.loggedIn ? "Signed in" : "Not signed in"}
            </span>
          )}
          {canRestore && (
            <button
              type="button"
              className="set-btn set-btn--secondary set-btn--mini"
              disabled={busy}
              onClick={() => actions.useEverywhere(overview, null)}
            >
              Restore previous setup
            </button>
          )}
          {overview.installed && !overview.auth.loggedIn && (
            <button
              type="button"
              className="set-btn set-btn--secondary set-btn--mini"
              disabled={busy}
              onClick={() => actions.signIn(overview)}
            >
              Sign in
            </button>
          )}
          {!overview.installed && (
            <button
              type="button"
              className="set-btn set-btn--secondary set-btn--mini"
              onClick={actions.checkAgain}
            >
              <Icon name="refresh" size="sm" />
              Check again
            </button>
          )}
        </div>
      </header>

      {overview.externalOverride !== null && <Callout>{overview.externalOverride}</Callout>}
      {overview.envConflicts.length > 0 && (
        <Callout role="alert">
          {overview.envConflicts.map((conflict, index) => (
            <span key={conflict.name}>
              {index > 0 && ", "}
              <code>{conflict.name}</code>
            </span>
          ))}{" "}
          {overview.envConflicts.length === 1 ? "is" : "are"} set in your shell. It wins over the
          settings file, so Use everywhere will have no effect until you remove{" "}
          {overview.envConflicts.length === 1 ? "it" : "them"}.
        </Callout>
      )}

      <div>
        {overview.installed && <Fact label="Account">{accountText}</Fact>}
        <Fact label="Active everywhere">{overview.activeSummary}</Fact>
        <Fact label="Settings file">
          <code>{overview.configPath}</code>
        </Fact>
      </div>

      <div className="set-backends-head">
        <span>Saved backends</span>
        <button
          type="button"
          className="set-btn set-btn--quiet set-btn--chip"
          onClick={() => actions.addBackend(overview.cli)}
        >
          Add backend
        </button>
      </div>

      {overview.backends.length === 0 && (
        <p className="set-muted set-backends-empty">No saved backends yet.</p>
      )}
      {overview.backends.map((backend) => (
        <BackendRow
          key={backend.id}
          overview={overview}
          backend={backend}
          inUse={isInUseEverywhere(overview, backend.id)}
          outcome={outcomes[backend.id] ?? null}
          testing={pendingKey === `test:${backend.id}`}
          confirming={confirmingId === backend.id}
          busy={busy}
          onEdit={() => actions.editBackend(backend)}
          onClone={() => actions.cloneBackend(backend)}
          onAskDelete={() => actions.askDelete(backend)}
          onCancelDelete={actions.cancelDelete}
          onConfirmDelete={() => actions.confirmDelete(backend)}
          onTest={() => actions.testBackend(backend)}
          onUseEverywhere={() => actions.useEverywhere(overview, backend)}
        />
      ))}
    </section>
  );
}

function accountLabel(overview: BackendCliOverview): string {
  const parts = [overview.auth.accountLabel, overview.auth.planLabel].filter(
    (part): part is string => part !== null && part !== "",
  );
  if (parts.length > 0) return parts.join(" · ");
  return overview.auth.loggedIn ? "Signed in" : "Not signed in";
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="set-fact">
      <span className="set-fact__k">{label}</span>
      <span>{children}</span>
    </div>
  );
}

function Callout({ children, role }: { children: ReactNode; role?: "alert" }) {
  return (
    <div className="set-callout" role={role}>
      <Icon name="alert-triangle" size="sm" />
      <span>{children}</span>
    </div>
  );
}
