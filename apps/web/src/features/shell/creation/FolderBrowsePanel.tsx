import type { FolderBrowseResult, FolderEntry, FolderPlace } from "@chorus/core";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Badge } from "@/ui/display/Badge";
import { Icon } from "@/ui/icons/Icon";

import { breadcrumbs, isAddedFolder } from "./folderPickerModel";

import "./FolderPicker.css";

const BROWSE_LIMIT = 200;

/**
 * Walks the folders of this computer one level at a time: places to start from, a breadcrumb of
 * where you are, and the subfolders to open. "Use this folder" hands the path back.
 */
export function FolderBrowsePanel({
  start,
  projects,
  onUse,
  onBack,
}: {
  /** The folder to open first; null opens the places. */
  start: string | null;
  projects: ReadonlyArray<{ path: string }>;
  onUse(path: string): void;
  onBack(): void;
}) {
  const { client } = useRpc();
  const panelRef = useRef<HTMLDivElement>(null);
  const [location, setLocation] = useState<string | null>(start);
  const [places, setPlaces] = useState<FolderPlace[] | null>(null);
  const [view, setView] = useState<{ path: string; result: FolderBrowseResult } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.call("folders.browse", { path: null }).then(
      (result) => {
        if (!cancelled) setPlaces(result.places);
      },
      (error: unknown) => {
        if (!cancelled) setProblem(messageOf(error));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client]);

  useEffect(() => {
    if (location === null) return;
    let cancelled = false;
    client.call("folders.browse", { path: location, limit: BROWSE_LIMIT }).then(
      (result) => {
        if (cancelled) return;
        setProblem(null);
        setView({ path: location, result });
      },
      (error: unknown) => {
        if (cancelled) return;
        // A path that cannot be opened sends the walk back to the places, with the reason.
        setProblem(messageOf(error));
        setLocation(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, location]);

  // Opening a folder replaces the button that was clicked; keep the keyboard inside the panel.
  useEffect(() => {
    const panel = panelRef.current;
    if (panel === null) return;
    const active = document.activeElement;
    const resting = active === panel || active === panel.querySelector(".folder-list");
    if (panel.contains(active) && !resting) return;
    (panel.querySelector<HTMLElement>(".folder-row") ?? panel).focus();
  }, [view, places, location]);

  const current = location !== null && view?.path === location ? view.result : null;
  const loading = location === null ? places === null : current === null && problem === null;
  const rows: FolderEntry[] = location === null ? (places ?? []) : (current?.entries ?? []);
  const here = current?.path ?? location;
  const added = here !== null && isAddedFolder(here, projects);

  function onListKeyDown(event: KeyboardEvent<HTMLElement>): void {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".folder-row")];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next: number | null = null;
    if (event.key === "ArrowDown") next = Math.min(at + 1, buttons.length - 1);
    else if (event.key === "ArrowUp") next = Math.max(at - 1, 0);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    if (next !== null) {
      event.preventDefault();
      buttons[next]?.focus();
    } else if (event.key === "Backspace" || (event.altKey && event.key === "ArrowLeft")) {
      event.preventDefault();
      setLocation(current?.parent ?? null);
    }
  }

  return (
    <div
      ref={panelRef}
      className="folder-browse"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onBack();
      }}
    >
      <nav aria-label="Current folder">
        <ol className="folder-crumbs">
          <li className="folder-crumbs__item">
            {location === null ? (
              <span className="folder-crumbs__here" aria-current="location">
                Places
              </span>
            ) : (
              <button type="button" className="folder-crumbs__go" onClick={() => setLocation(null)}>
                Places
              </button>
            )}
          </li>
          {here !== null &&
            breadcrumbs(here).map((crumb, position, all) => (
              <li key={crumb.path} className="folder-crumbs__item">
                <Icon name="chevron-right" size="sm" className="folder-crumbs__sep" />
                {position === all.length - 1 ? (
                  <span className="folder-crumbs__here" aria-current="location">
                    {crumb.label}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="folder-crumbs__go"
                    onClick={() => setLocation(crumb.path)}
                  >
                    {crumb.label}
                  </button>
                )}
              </li>
            ))}
        </ol>
      </nav>

      {location !== null && places !== null && places.length > 0 && (
        <div className="folder-browse__places" role="group" aria-label="Places">
          {places.map((place) => (
            <Button
              key={place.path}
              size="chip"
              icon="folder"
              onClick={() => setLocation(place.path)}
            >
              {place.name}
            </Button>
          ))}
        </div>
      )}

      <div className="folder-popover">
        {rows.length > 0 && (
          <div
            className="folder-list"
            role="group"
            aria-label={location === null ? "Places" : "Folders"}
            tabIndex={-1}
            onKeyDown={onListKeyDown}
          >
            {rows.map((row) => (
              <button
                key={row.path}
                type="button"
                className="folder-row"
                onClick={() => setLocation(row.path)}
              >
                <Icon name="folder" className="folder-option__icon" />
                <span className="folder-option__text">
                  <span className="folder-option__name truncate">{row.name}</span>
                  {location === null && (
                    <span className="folder-option__sub truncate">{row.path}</span>
                  )}
                </span>
                {row.isGitRepo && <Badge variant="outline">Git</Badge>}
                {row.isProject && <Badge variant="accent">Already added</Badge>}
                <Icon name="chevron-right" className="folder-row__go" />
              </button>
            ))}
          </div>
        )}
        {loading && (
          <div className="folder-status" role="status">
            Looking…
          </div>
        )}
        {!loading && rows.length === 0 && problem === null && (
          <div className="folder-status" role="status">
            {location === null ? "No places to show." : "No subfolders here."}
          </div>
        )}
        {problem !== null && (
          <div className="folder-status folder-status--bad" role="alert">
            {problem}
          </div>
        )}
        {current?.truncated === true && (
          <div className="folder-status" role="status">
            Showing the first {BROWSE_LIMIT} folders.
          </div>
        )}
      </div>

      <div className="folder-browse__foot">
        <span className="folder-browse__note" role="status">
          {added
            ? "This folder is already a project."
            : location === null
              ? "Open a folder to use it."
              : current?.isGitRepo === true
                ? "A Git repository."
                : ""}
        </span>
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button
          variant="primary"
          icon="check"
          disabled={here === null || added}
          onClick={() => here !== null && onUse(here)}
        >
          Use this folder
        </Button>
      </div>
    </div>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "The folder list failed.";
}
