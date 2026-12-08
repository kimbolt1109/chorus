import type { ShellSnapshot } from "@chorus/core";
import { useId, type ReactNode } from "react";

import { Link } from "@/features/routing/Link";
import { usePreferences } from "@/features/sync/usePreferences";
import { modeHint, modeLabel } from "@/features/thread/permissionModes";
import { ariaKeyShortcuts } from "@/lib/keybindings";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { Icon } from "@/ui/icons/Icon";

import { setupProgress } from "./setupProgress";

import "./GettingStarted.css";

/**
 * The home screen. Until a project and an agent are ready it is a short checklist, so the first
 * run says what Chorus needs and what an agent will do before anything starts (set expectations,
 * then get out of the way); after that it is a single call to action.
 */
export function GettingStarted({
  shell,
  newThread,
  newThreadShortcut,
  addProject,
}: {
  shell: ShellSnapshot | null;
  newThread(): void;
  newThreadShortcut: string;
  addProject(): void;
}) {
  const headingId = useId();
  const { preferences } = usePreferences();
  const progress = setupProgress(shell);
  const hasProject = progress.projectCount > 0;
  const hasAgent = progress.readyAgents.length > 0;
  const mode = preferences.defaultMode;
  const modeLine = `New threads start in ${modeLabel(mode)} mode: ${modeHint(mode)}`;

  const start = (
    <Button
      variant="primary"
      icon="plus"
      aria-keyshortcuts={ariaKeyShortcuts(newThreadShortcut)}
      onClick={newThread}
    >
      New thread
      {newThreadShortcut !== "" && <Kbd keys={newThreadShortcut} />}
    </Button>
  );

  if (shell !== null && hasProject && hasAgent) {
    return (
      <section className="getting-started" aria-labelledby={headingId}>
        <span className="getting-started__icon" aria-hidden="true">
          <Icon name="thread" size="lg" />
        </span>
        <h2 className="getting-started__title" id={headingId}>
          Start a new thread
        </h2>
        <p className="getting-started__lede">
          Pick a project and an agent, then describe a task. {modeLine}
        </p>
        {start}
      </section>
    );
  }

  return (
    <section className="getting-started" aria-labelledby={headingId}>
      <h2 className="getting-started__title" id={headingId}>
        Start a new thread
      </h2>
      <p className="getting-started__lede">
        Chorus runs the coding agents already on this computer. Three steps to the first thread:
      </p>
      <ol className="getting-started__steps">
        <Step
          index={1}
          done={hasProject}
          title="Add a project"
          detail={
            hasProject
              ? `${progress.projectCount} ${progress.projectCount === 1 ? "project" : "projects"} added.`
              : "Pick a Git repository on this computer. Agents work inside it, and every change they make shows up as a diff you can review or revert."
          }
          action={
            hasProject ? null : (
              <Button icon="folder" onClick={addProject}>
                Add project
              </Button>
            )
          }
        />
        <Step
          index={2}
          done={hasAgent}
          title="Connect a coding agent"
          detail={agentDetail(progress.readyAgents, progress.signedOutAgents, shell === null)}
          action={
            hasAgent ? null : (
              <Link className="btn" href="/settings/providers">
                Provider settings
              </Link>
            )
          }
        />
        <Step
          index={3}
          done={false}
          title="Describe a task"
          detail={`${modeLine} No project yet? A scratch thread works in a temporary folder.`}
          action={start}
        />
      </ol>
    </section>
  );
}

function agentDetail(ready: string[], signedOut: string[], loading: boolean): string {
  if (loading) return "Checking which agents are installed…";
  if (ready.length > 0) return `Ready: ${ready.join(", ")}.`;
  if (signedOut.length > 0) {
    const names = signedOut.join(", ");
    return `${names} ${signedOut.length === 1 ? "is" : "are"} installed but signed out. Sign in from a terminal, then refresh it in provider settings.`;
  }
  return "Install Claude Code, Codex, OpenCode or Antigravity and sign in. Chorus finds them on its own.";
}

function Step({
  index,
  done,
  title,
  detail,
  action,
}: {
  index: number;
  done: boolean;
  title: string;
  detail: string;
  action: ReactNode;
}) {
  return (
    <li className="getting-started__step" data-done={done || undefined}>
      <span className="getting-started__marker" aria-hidden="true">
        {done ? <Icon name="check" size="sm" /> : index}
      </span>
      <div className="getting-started__body">
        <h3 className="getting-started__step-title">
          {title}
          {done && <span className="sr-only"> (done)</span>}
        </h3>
        <p className="getting-started__detail">{detail}</p>
      </div>
      {action !== null && <div className="getting-started__action">{action}</div>}
    </li>
  );
}
