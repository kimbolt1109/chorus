import type { Council } from "@chorus/core";
import { useCallback, useEffect, useState } from "react";

import { Link } from "@/features/routing/Link";
import { relativeAge } from "@/features/shell/activityTime";
import { useConnectionState } from "@/features/sync/useConnectionState";
import { useRpc } from "@/features/sync/useRpc";
import { Icon } from "@/ui/icons/Icon";

import { councilTitle, FORMAT_LABELS, isSettled, statusChip, voiceCount } from "./councilView";
import { Chip } from "./parts";
import { NewCouncilSheet } from "./NewCouncilSheet";
import "./Council.css";

const LIST_POLL_MS = 3000;

/** `/council`: every council, newest first, and the way to ask a new one. */
export function CouncilList() {
  const { client } = useRpc();
  const connection = useConnectionState();
  const [councils, setCouncils] = useState<Council[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(
    () => new URLSearchParams(location.search).get("sheet") === "new",
  );
  const working = councils?.some((council) => !isSettled(council.status)) ?? false;

  const load = useCallback(async () => {
    try {
      const loaded = await client.call("councils.list", {});
      setCouncils(
        [...loaded.councils].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
      );
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not read the councils.");
    }
  }, [client]);

  useEffect(() => {
    if (connection === "open") void load();
  }, [connection, load]);

  useEffect(() => {
    if (connection !== "open" || !working) return;
    const timer = setInterval(() => void load(), LIST_POLL_MS);
    return () => clearInterval(timer);
  }, [connection, working, load]);

  const now = Date.now();

  return (
    <div className="council-room">
      <div className="council-room__scroll">
        <div className="council-room__inner">
          <header className="council-head">
            <div className="council-head__row">
              <h1 className="council-title">Councils</h1>
              <span className="council-spacer" />
              <button
                className="council-btn council-btn--primary council-btn--mini"
                onClick={() => setSheetOpen(true)}
              >
                New council
              </button>
            </div>
            <p className="council-question">
              Several models answer the same question alone, check each other, and one chair
              decides.
            </p>
          </header>

          {error !== null && councils === null && <p className="council-muted">{error}</p>}
          {councils === null && error === null && (
            <p className="council-muted" aria-busy="true">
              Loading the councils…
            </p>
          )}
          {councils?.length === 0 && (
            <section className="council-card council-empty">
              <h2 className="council-section__head">No councils yet</h2>
              <p className="council-muted">Ask a question and see where the models agree.</p>
              <button
                className="council-btn council-btn--primary"
                onClick={() => setSheetOpen(true)}
              >
                New council
              </button>
            </section>
          )}
          {councils !== null && councils.length > 0 && (
            <section className="council-card" aria-label="Councils">
              {councils.map((council) => {
                const status = statusChip(council.status);
                const age = relativeAge(council.createdAt, now);
                return (
                  <Link
                    key={council.id}
                    className="council-item council-item--link"
                    href={`/council/${encodeURIComponent(council.id)}`}
                  >
                    <span className="council-glyph council-glyph--group" aria-hidden="true">
                      <Icon name="team2" size="sm" />
                    </span>
                    <span className="council-item__body">
                      <span className="council-item__title">{councilTitle(council.question)}</span>
                      <span className="council-item__sub">
                        {FORMAT_LABELS[council.format]} · {voiceCount(council)} voices
                        {age === undefined ? "" : ` · ${age} ago`}
                      </span>
                    </span>
                    <Chip tone={status.tone}>{status.text}</Chip>
                  </Link>
                );
              })}
            </section>
          )}
        </div>
      </div>
      {sheetOpen && <NewCouncilSheet onClose={() => setSheetOpen(false)} />}
    </div>
  );
}
