import type { Council, ProviderEntry } from "@chorus/core";
import type { ReactNode } from "react";

import { Link } from "@/features/routing/Link";
import { Icon } from "@/ui/icons/Icon";

import {
  councilTitle,
  FORMAT_LABELS,
  modelLabel,
  stagesFor,
  statusChip,
  titleCoversQuestion,
  voiceCount,
} from "./councilView";
import { Chip, UrielMark, Voice } from "./parts";

/** Title, facts and question of one council, with the way back to the list and "New council". */
export function CouncilHead({
  council,
  providers,
  groupName,
  projectName,
  onNew,
}: {
  council: Council;
  providers: readonly ProviderEntry[];
  groupName: string | null;
  projectName: string | null;
  onNew(): void;
}) {
  const status = statusChip(council.status);
  const chair = council.seats.find((seat) => seat.role === "chair");
  const contextLines = (council.context ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const shortLines = contextLines.filter((line) => line.length <= 60).slice(0, 4);
  const hidden = contextLines.length - shortLines.length;

  return (
    <header className="council-head">
      <div className="council-head__row">
        <h1 className="council-title">{councilTitle(council.question)}</h1>
        <span className="council-spacer" />
        <Link className="council-btn council-btn--quiet council-btn--mini" href="/council">
          All councils
        </Link>
        <button className="council-btn council-btn--secondary council-btn--mini" onClick={onNew}>
          New council
        </button>
      </div>
      <div className="council-chips">
        <Chip tone={status.tone}>{status.text}</Chip>
        <Chip>{FORMAT_LABELS[council.format]}</Chip>
        <Chip>{voiceCount(council)} voices</Chip>
        {council.round > 1 && <Chip>Round {council.round}</Chip>}
        {chair !== undefined && (
          <Chip icon={<Voice profileId={chair.model.profileId} providers={providers} size={18} />}>
            Chair {modelLabel(chair.model, providers)}
          </Chip>
        )}
        {groupName !== null && <Chip>Group {groupName}</Chip>}
        {projectName !== null && <Chip mono>{projectName}</Chip>}
      </div>
      {!titleCoversQuestion(council.question) && (
        <p className="council-question">{council.question.trim()}</p>
      )}
      {contextLines.length > 0 && (
        <div className="council-chips" role="group" aria-label="Context">
          {shortLines.map((line, index) => (
            <Chip key={index} mono>
              {line}
            </Chip>
          ))}
          {hidden > 0 && <Chip>{hidden === 1 ? "1 longer note" : `${hidden} longer notes`}</Chip>}
        </div>
      )}
    </header>
  );
}

/** One chip per phase, with a chevron between; Cancel sits at the end while the council works. */
export function CouncilStages({ council, cancel }: { council: Council; cancel: ReactNode }) {
  return (
    <div className="council-stages" role="list" aria-label="Progress">
      {stagesFor(council).map((stage, index) => (
        <span className="council-stage" key={stage.id} role="listitem">
          {index > 0 && (
            <span className="council-stage__sep" aria-hidden="true">
              <Icon name="chevron-right" />
            </span>
          )}
          <span
            className={
              stage.state === "done"
                ? "council-chip council-chip--ok"
                : stage.state === "current"
                  ? "council-chip council-chip--blue"
                  : "council-chip"
            }
            aria-current={stage.state === "current" ? "step" : undefined}
          >
            {stage.state === "done" && <Icon name="check" />}
            {stage.state === "current" && <UrielMark size={16} />}
            {stage.label}
          </span>
        </span>
      ))}
      <span className="council-spacer" />
      {cancel}
    </div>
  );
}
