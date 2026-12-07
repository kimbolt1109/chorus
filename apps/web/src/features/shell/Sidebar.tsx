import { useId, useState, type ReactNode, type Ref } from "react";
import type { ShellSnapshot } from "@chorus/core";

import { Link } from "@/features/routing/Link";
import type { Route } from "@/features/routing/routes";
import { useAutomation } from "@/features/sync/useAutomation";
import { platformModifier } from "@/lib/keyboard";
import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Kbd } from "@/ui/controls/Kbd";
import { Badge } from "@/ui/display/Badge";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";

import { ProjectActions } from "./ProjectActions";
import { TeamRunLink } from "./TeamRunLink";
import { ThreadState } from "./ThreadState";
import { UsageMeters } from "./UsageMeters";
import "./Sidebar.css";

interface SidebarProps {
  visible: boolean;
  shell: ShellSnapshot | null;
  route: Route;
  now: number;
  theme: "light" | "dark";
  toggleTheme(): void;
  close(): void;
  onNavigate(): void;
  openPalette(): void;
  newThread(): void;
  newThreadShortcut: string;
  addProject(): void;
  newTeamRun(): void;
  collapseRef: Ref<HTMLButtonElement>;
  connectionNotice?: ReactNode;
}

export function Sidebar({
  visible,
  shell,
  route,
  now,
  theme,
  toggleTheme,
  close,
  onNavigate,
  openPalette,
  newThread,
  newThreadShortcut,
  addProject,
  newTeamRun,
  collapseRef,
  connectionNotice,
}: SidebarProps) {
  const [expanded, setExpanded] = useState(() => new Map<string, boolean>());
  const id = useId();
  const automation = useAutomation();
  const openQuestions =
    automation.data?.questions.filter((question) => question.status === "open").length ?? 0;
  if (!visible) return <div id="chorus-sidebar" hidden />;
  const profiles = new Map(shell?.providers.map((entry) => [entry.profile.id, entry]));
  const modifier = platformModifier();
  const currentProjectId =
    route.name === "thread"
      ? shell?.threads.find((thread) => thread.id === route.threadId)?.projectId
      : route.name === "team"
        ? shell?.teamRuns.find((run) => run.id === route.runId)?.projectId
        : undefined;

  return (
    <aside
      id="chorus-sidebar"
      className="sidebar"
      aria-label="Projects and runs"
      onClick={(event) => {
        if (event.defaultPrevented && event.target instanceof Element && event.target.closest("a"))
          onNavigate();
      }}
    >
      <div className="sidebar__head">
        <Link className="brand" href="/" aria-label="Chorus home">
          <span className="brand__mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          Chorus
        </Link>
        <span className="spacer" />
        <IconButton
          icon="menu"
          label="Collapse sidebar"
          aria-keyshortcuts={modifier + "+B"}
          aria-expanded="true"
          aria-controls="chorus-sidebar"
          ref={collapseRef}
          onClick={close}
        />
      </div>
      {connectionNotice}
      <div className="sidebar__actions">
        <Button
          icon="plus"
          block
          className="sidebar__new"
          aria-keyshortcuts={newThreadShortcut.replace("Mod", modifier)}
          onClick={newThread}
        >
          New thread
          <span className="spacer" />
          <Kbd keys={newThreadShortcut} />
        </Button>
        <button
          className="jump"
          type="button"
          aria-keyshortcuts={modifier + "+K"}
          onClick={openPalette}
        >
          <Icon name="search" />
          <span>Search or jump to</span>
          <Kbd keys="Mod+K" />
        </button>
      </div>
      <nav className="sidebar__scroll" aria-label="Threads and team runs">
        <Link
          className="nav-item nav-item--workflows"
          href="/workflows"
          aria-current={route.name === "workflows" ? "page" : undefined}
        >
          <Icon name="play" />
          <span className="nav-item__main">Workflows</span>
          {openQuestions > 0 && <Badge variant="accent">{openQuestions}</Badge>}
        </Link>
        <div className="side-label">
          <h2>Projects</h2>
          <IconButton icon="plus" label="Add project" onClick={addProject} />
        </div>
        {shell?.projects.map((project, index) => {
          const threads = shell.threads
            .filter((thread) => thread.projectId === project.id && !thread.archived)
            .sort((a, b) => Number(b.pinned) - Number(a.pinned));
          const containsCurrent = currentProjectId !== undefined && currentProjectId === project.id;
          const open = expanded.get(project.id) ?? (index === 0 || containsCurrent);
          const threadListId = id + "-project-" + index;
          const projectNameId = id + "-project-name-" + index;
          return (
            <div key={project.id} className="project-group">
              <div className="project-head">
                <button
                  className="nav-item project-head__toggle"
                  type="button"
                  aria-expanded={open}
                  aria-controls={threadListId}
                  onClick={() =>
                    setExpanded((previous) => new Map(previous).set(project.id, !open))
                  }
                >
                  <Icon name="folder" />
                  <span className="nav-item__main" id={projectNameId}>
                    {project.name}
                  </span>
                  <span className="nav-item__meta">{threads.length}</span>
                  <Icon name={open ? "chevron-down" : "chevron-right"} size="sm" />
                </button>
                <ProjectActions project={project} describedBy={projectNameId} />
              </div>
              <div className="nav-children" id={threadListId} hidden={!open}>
                {threads.map((thread) => {
                  const profile = profiles.get(thread.profileId)?.profile;
                  const title = thread.title || "Untitled thread";
                  return (
                    <Link
                      key={thread.id}
                      href={"/t/" + encodeURIComponent(thread.id)}
                      className="nav-item"
                      aria-current={
                        route.name === "thread" && route.threadId === thread.id ? "page" : undefined
                      }
                    >
                      {profile ? (
                        <ProviderBadge {...badgeForProfile(profile)} markOnly />
                      ) : (
                        <Icon name="thread" />
                      )}
                      <span className="nav-item__main" title={title}>
                        {title}
                      </span>
                      {thread.pinned && <Icon name="pin" size="sm" className="nav-item__pin" />}
                      <ThreadState thread={thread} now={now} />
                    </Link>
                  );
                })}
              </div>
            </div>
          );
        })}
        {shell?.projects.length === 0 && <p className="sidebar__empty">No projects yet</p>}
        <div className="side-label">
          <h2>Team runs</h2>
          <IconButton icon="plus" label="New team run" onClick={newTeamRun} />
        </div>
        {shell?.teamRuns.map((run) => (
          <TeamRunLink
            key={run.id}
            run={run}
            providers={profiles}
            now={now}
            current={route.name === "team" && route.runId === run.id}
          />
        ))}
        {shell?.teamRuns.length === 0 && <p className="sidebar__empty">No team runs yet</p>}
      </nav>
      <UsageMeters providers={shell?.providers ?? []} now={now} />
      <div className="sidebar__foot">
        <Link
          className="nav-item"
          href="/settings"
          aria-current={route.name === "settings" ? "page" : undefined}
          aria-keyshortcuts={modifier + "+,"}
        >
          <Icon name="sliders" />
          <span className="nav-item__main">Settings</span>
          <Kbd keys="Mod+," />
        </Link>
        <IconButton
          icon={theme === "dark" ? "moon" : "sun"}
          label={"Switch to " + (theme === "dark" ? "light" : "dark") + " theme"}
          onClick={toggleTheme}
        />
      </div>
    </aside>
  );
}
