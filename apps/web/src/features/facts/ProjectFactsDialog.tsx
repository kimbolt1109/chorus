import type { Project, ProjectFact, ProjectFactList } from "@chorus/core";
import { useEffect, useId, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { useWriteAccess } from "@/features/sync/useWriteAccess";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { Spinner } from "@/ui/display/Spinner";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";

import { FactChangeDialog } from "./FactChangeDialog";
import "./Facts.css";

type Loaded = { list: ProjectFactList } | { problem: string };

/** What stands under "Project facts" in the project's instruction files, with a way to remove it. */
export function ProjectFactsDialog({
  project,
  onDismiss,
}: {
  project: Project;
  onDismiss(): void;
}) {
  const { client } = useRpc();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [removing, setRemoving] = useState<ProjectFact | null>(null);
  const mayWrite = useWriteAccess(true, removing);
  /** How many removals were written: after each the list is read again. */
  const [written, setWritten] = useState(0);

  useEffect(() => {
    if (removing !== null) return;
    let isCurrent = true;
    const load = async (): Promise<void> => {
      let next: Loaded;
      try {
        next = { list: await client.call("projectFacts.list", { projectId: project.id }) };
      } catch (error) {
        next = { problem: error instanceof Error ? error.message : "Try again." };
      }
      if (isCurrent) setLoaded(next);
    };
    void load();
    return () => {
      isCurrent = false;
    };
  }, [client, project.id, removing, written]);

  if (removing !== null) {
    return (
      <FactChangeDialog
        projectId={project.id}
        start={{ type: "remove", file: removing.file, source: removing.source }}
        onDone={() => {
          setLoaded(null);
          setRemoving(null);
        }}
        onWritten={() => setWritten((count) => count + 1)}
      />
    );
  }

  return (
    <Dialog
      title="Project facts"
      description={`What agents of ${project.name} read when they start.`}
      onDismiss={onDismiss}
      footer={
        <Button variant="ghost" onClick={onDismiss}>
          Close
          <Kbd keys="Esc" />
        </Button>
      }
    >
      {loaded === null ? (
        <Spinner label="Reading the file" />
      ) : "problem" in loaded ? (
        <p className="fact-change__problem" role="alert">
          <Icon name="alert-circle" size="sm" />
          {loaded.problem}
        </p>
      ) : loaded.list.facts.length === 0 ? (
        <p className="fact-change__note">
          No facts yet. Choose Remember this next to a message you sent, or write /remember in the
          terminal.
        </p>
      ) : (
        [...new Set(loaded.list.facts.map(({ file }) => file))].map((file) => (
          <FactList
            key={file}
            file={file}
            facts={loaded.list.facts.filter((fact) => fact.file === file)}
            onRemove={mayWrite ? setRemoving : null}
          />
        ))
      )}
    </Dialog>
  );
}

function FactList({
  file,
  facts,
  onRemove,
}: {
  file: string;
  facts: readonly ProjectFact[];
  /** Null on a device that may not write. */
  onRemove: ((fact: ProjectFact) => void) | null;
}) {
  const titleId = useId();
  return (
    <section className="fact-group" aria-labelledby={titleId}>
      <p id={titleId} className="fact-change__note">
        In {file}
      </p>
      <ul className="fact-list">
        {facts.map((fact, index) => (
          <li className="fact-list__item" key={`${index}:${fact.source}`}>
            <div className="fact-list__words">
              <span>{fact.text}</span>
              <span className="fact-change__note">
                {fact.addedOn === null ? (
                  "No date"
                ) : (
                  <time dateTime={fact.addedOn}>{dayWords(fact.addedOn)}</time>
                )}
              </span>
              {fact.isOld && (
                <span className="fact-list__old">
                  <Icon name="clock" size="sm" />
                  Check whether this still holds
                </span>
              )}
            </div>
            {onRemove !== null && (
              <Button
                variant="ghost"
                aria-label={`Remove: ${fact.text}`}
                onClick={() => onRemove(fact)}
              >
                Remove
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function dayWords(day: string): string {
  return new Date(`${day}T00:00:00`).toLocaleDateString("en", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
