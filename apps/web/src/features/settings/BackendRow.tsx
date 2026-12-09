import type { BackendCliOverview, BackendTestResult, BackendView } from "@chorus/core";
import { useEffect, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import {
  backendHost,
  backendOptionChips,
  formatContextLength,
  formatTestedAge,
  REVEAL_MS,
  testResultText,
} from "./backendsModel";
import { VoiceMark } from "./VoiceMark";

export interface TestOutcome {
  readonly result: BackendTestResult;
  readonly testedAt: number;
}

/**
 * One saved backend: name, edit, clone and delete, its model, host, masked token and options,
 * the last connection test, and the inline delete confirm. The token is only fetched on reveal
 * and is dropped from component state after REVEAL_MS.
 */
export function BackendRow({
  overview,
  backend,
  inUse,
  outcome,
  testing,
  confirming,
  busy,
  onEdit,
  onClone,
  onAskDelete,
  onCancelDelete,
  onConfirmDelete,
  onTest,
  onUseEverywhere,
}: {
  overview: BackendCliOverview;
  backend: BackendView;
  inUse: boolean;
  outcome: TestOutcome | null;
  testing: boolean;
  confirming: boolean;
  busy: boolean;
  onEdit(): void;
  onClone(): void;
  onAskDelete(): void;
  onCancelDelete(): void;
  onConfirmDelete(): void;
  onTest(): void;
  onUseEverywhere(): void;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const context = formatContextLength(backend.maxContextLength);

  useEffect(() => {
    if (revealedToken === null) return;
    const timer = window.setTimeout(() => setRevealedToken(null), REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [revealedToken]);

  async function toggleReveal() {
    if (revealedToken !== null) {
      setRevealedToken(null);
      return;
    }
    setRevealing(true);
    try {
      const { authToken } = await client.call("backends.reveal", { id: backend.id });
      setRevealedToken(authToken);
    } catch (failure) {
      toast({
        kind: "danger",
        title: "Could not show the token",
        message: failure instanceof Error ? failure.message : "Try again.",
      });
    } finally {
      setRevealing(false);
    }
  }

  const tokenText =
    revealedToken ?? (backend.hasAuthToken ? backend.authTokenMasked : "No token saved");

  return (
    <div className="set-backend">
      <VoiceMark sprite="custom" />
      <div className="set-backend__name">
        {backend.name}
        {inUse && <span className="set-chip set-chip--blue">In use everywhere</span>}
      </div>
      <div className="set-backend__tools">
        <button
          type="button"
          className="set-icon-btn"
          aria-label={`Edit ${backend.name}`}
          title="Edit"
          disabled={busy}
          onClick={onEdit}
        >
          <Icon name="pencil" />
        </button>
        <button
          type="button"
          className="set-icon-btn"
          aria-label={`Clone ${backend.name}`}
          title="Clone"
          disabled={busy}
          onClick={onClone}
        >
          <Icon name="copy" />
        </button>
        <button
          type="button"
          className="set-icon-btn"
          aria-label={`Delete ${backend.name}`}
          title="Delete"
          disabled={busy}
          onClick={onAskDelete}
        >
          <Icon name="trash" />
        </button>
      </div>

      <div className="set-backend__meta">
        <span className="set-chip set-chip--mono">{backend.modelName}</span>
        <span className="set-chip set-chip--mono">{backendHost(backend.baseUrl)}</span>
        <span className="set-chip set-chip--mono" data-testid="token">
          {tokenText}
        </span>
        {backend.hasAuthToken && (
          <button
            type="button"
            className="set-icon-btn"
            aria-label={revealedToken === null ? "Reveal the token" : "Hide the token"}
            aria-pressed={revealedToken !== null}
            title={revealedToken === null ? "Reveal the token (this PC only)" : "Hide the token"}
            disabled={revealing}
            onClick={() => void toggleReveal()}
          >
            <EyeGlyph open={revealedToken !== null} />
          </button>
        )}
        {context !== null && <span className="set-chip">{context}</span>}
        {backendOptionChips(backend).map((chip) => (
          <span className="set-chip" key={chip}>
            {chip}
          </span>
        ))}
      </div>

      {confirming ? (
        <div className="set-backend__confirm" role="group" aria-label={`Delete ${backend.name}?`}>
          <span>Delete {backend.name}? Its saved token is removed from Uriel.</span>
          <div className="set-backend__test-actions">
            <button type="button" className="set-btn set-btn--quiet" onClick={onCancelDelete}>
              Cancel
            </button>
            <button
              type="button"
              className="set-btn set-btn--danger"
              disabled={busy}
              onClick={onConfirmDelete}
            >
              Delete
            </button>
          </div>
        </div>
      ) : (
        <div className="set-backend__test">
          <div className="set-backend__test-result">
            {outcome !== null && (
              <>
                <span
                  className={outcome.result.ok ? "set-chip set-chip--ok" : "set-chip set-chip--bad"}
                >
                  <Icon name={outcome.result.ok ? "check" : "circle-x"} size="sm" />
                  {testResultText(outcome.result)}
                </span>
                <span className="set-muted">{formatTestedAge(outcome.testedAt, Date.now())}</span>
              </>
            )}
          </div>
          <div className="set-backend__test-actions">
            <button
              type="button"
              className="set-btn set-btn--quiet"
              aria-busy={testing}
              disabled={testing || busy}
              onClick={onTest}
            >
              Test connection
            </button>
            {!inUse && (
              <button
                type="button"
                className="set-btn set-btn--secondary"
                title={`Writes the token into ${overview.configPath}`}
                disabled={busy}
                onClick={onUseEverywhere}
              >
                Use everywhere
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function EyeGlyph({ open }: { open: boolean }) {
  return (
    <svg
      className="icon icon--sm"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
      {!open && <path d="m4 4 16 16" />}
    </svg>
  );
}
