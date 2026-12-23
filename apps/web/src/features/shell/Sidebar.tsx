import type { ShellSnapshot, TeamRun, Thread } from "@chorus/core";
import { useId, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";

import { Link } from "@/features/routing/Link";
import type { Route } from "@/features/routing/routes";
import { useAutomation } from "@/features/sync/useAutomation";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { bindingForCommand } from "@/lib/keybindings";
import { UrielMark } from "@/ui/display/UrielMark";
import { useToast } from "@/ui/overlays/useToast";

import { needsYouCount } from "./needsYou";
import { ProjectActions } from "./ProjectActions";
import { RailButton, RailLink } from "./RailControls";
import { RailIcon } from "./RailIcon";
import { RailLimits } from "./RailLimits";
import { sectionThreads } from "./sidebarSections";
import { SidebarSection } from "./SidebarSection";
import { SidebarThreads } from "./SidebarThreads";
import { TeamRunLink } from "./TeamRunLink";
import { ThreadRenameDialog } from "./ThreadRenameDialog";
import { useModifierHold } from "./useModifierHold";
import { GroupVoice } from "./Voice";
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
  newThread(): void;
  newScratchThread(): void;
  newThreadInWorktree(thread: Thread): void;
  newThreadShortcut: string;
  usageShortcut: string;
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
  newThread,
  newScratchThread,
  newThreadInWorktree,
  newThreadShortcut,
  usageShortcut,
  addProject,
  newTeamRun,
  collapseRef,
  connectionNotice,
}: SidebarProps) {
  const { client } = useRpc();
  const { preferences } = usePreferences();
  const toast = useToast();
  const [expanded, setExpanded] = useState(() => new Map<string, boolean>());
  const [openSections, setOpenSections] = useState(() => new Map<string, boolean>());
  const [renameTarget, setRenameTarget] = useState<Thread | null>(null);
  const keysShown = useModifierHold();
  const id = useId();
  const automation = useAutomation();
  const openQuestions =
    automation.data?.questions.filter((question) => question.status === "open").length ?? 0;

  const sections = sectionThreads(shell?.threads ?? [], {
    workingSection: preferences.workingSection,
    boringSidebar: preferences.boringSidebar,
  });
  const providers = shell?.providers ?? [];
  const profiles = new Map(providers.map((entry) => [entry.profile.id, entry]));
  const sidebarShortcut = bindingForCommand("sidebar.toggle", preferences.keybindings);
  const settingsShortcut = bindingForCommand("settings.open", preferences.keybindings);
  const snoozedId = id + "-snoozed";
  const settledId = id + "-settled";
  const snoozedOpen = openSections.get("snoozed") ?? true;
  const settledOpen = openSections.get("settled") ?? false;
  const needsCount = needsYouCount(shell);
  const currentProjectId =
    route.name === "thread"
      ? shell?.threads.find((thread) => thread.id === route.threadId)?.projectId
      : route.name === "team"
        ? shell?.teamRuns.find((run) => run.id === route.runId)?.projectId
        : undefined;
  const quickProjectId = currentProjectId ?? shell?.projects[0]?.id;
  const runsByProject = new Map<string, TeamRun[]>();
  for (const run of shell?.teamRuns ?? []) {
    runsByProject.set(run.projectId, [...(runsByProject.get(run.projectId) ?? []), run]);
  }
  const knownProjects = new Set(shell?.projects.map((project) => project.id));
  const strayRuns = (shell?.teamRuns ?? []).filter((run) => !knownProjects.has(run.projectId));

  function toggleSection(key: string, open: boolean) {
    setOpenSections((previous) => new Map(previous).set(key, !open));
  }

  async function updateLifecycle(thread: Thread) {
    try {
      await client.call("threads.update", {
        threadId: thread.id,
        patch: { lifecycle: "active", snoozedUntil: null },
      });
      toast({
        kind: "success",
        title: thread.lifecycle === "snoozed" ? "Thread woken" : "Thread reopened",
      });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not update thread",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  function reorder(threadIds: string[]) {
    void client.call("threads.reorder", { threadIds }).catch((error: unknown) =>
      toast({
        kind: "danger",
        title: "Could not reorder threads",
        message: error instanceof Error ? error.message : "Try again.",
      }),
    );
  }

  function onNavKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return;
    if (event.target.closest("dialog, [role=menu], input, textarea, select") !== null) return;
    const items = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(".nav-item, .side-label--toggle"),
    ].filter((element) => element.closest("[hidden]") === null);
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (items.length === 0) return;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next = index < 0 ? 0 : (index + delta + items.length) % items.length;
      items[next]?.focus();
      return;
    }
    if (event.key !== "F2" && !(event.shiftKey && event.key === "F10")) return;
    const row = items[index]?.closest<HTMLElement>(".nav-item-row");
    const threadId = row?.dataset.threadId;
    const thread =
      threadId === undefined ? undefined : shell?.threads.find((entry) => entry.id === threadId);
    if (event.key === "F2") {
      if (thread === undefined) return;
      event.preventDefault();
      setRenameTarget(thread);
      return;
    }
    const trigger = row?.querySelector<HTMLButtonElement>(".thread-row__actions");
    if (!trigger) return;
    event.preventDefault();
    trigger.click();
  }

  if (!visible) return <div id="chorus-sidebar" hidden />;

  const threadList = (
    list: readonly Thread[],
    variant: "active" | "snoozed" | "settled",
    extra?: Partial<Parameters<typeof SidebarThreads>[0]>,
  ) => (
    <SidebarThreads
      threads={list}
      variant={variant}
      route={route}
      providers={profiles}
      now={now}
      onReorder={reorder}
      onReuseWorktree={newThreadInWorktree}
      {...extra}
    />
  );
  const runLinks = (runs: readonly TeamRun[]) =>
    runs.map((run) => (
      <TeamRunLink
        key={run.id}
        run={run}
        now={now}
        current={route.name === "team" && route.runId === run.id}
      />
    ));

  return (
    <aside
      id="chorus-sidebar"
      className="sidebar"
      aria-label="Projects and runs"
      data-keys-shown={keysShown || undefined}
      tabIndex={-1}
      onClick={(event) => {
        if (event.defaultPrevented && event.target instanceof Element && event.target.closest("a"))
          onNavigate();
      }}
    >
      <div className="sidebar__head">
        <Link className="brand" href="/" aria-label="Uriel home">
          <UrielMark size={28} decorative className="brand__mark" />
          <span className="brand__name">Uriel</span>
        </Link>
        <span className="spacer" />
        <RailButton
          icon="menu"
          label="Collapse sidebar"
          shortcut={sidebarShortcut}
          aria-expanded="true"
          aria-controls="chorus-sidebar"
          ref={collapseRef}
          onClick={close}
        />
      </div>
      {connectionNotice}
      <nav className="sidebar__scroll" aria-label="Threads and team runs" onKeyDown={onNavKeyDown}>
        <Link
          className="nav-item nav-item--today"
          href="/"
          aria-current={route.name === "home" ? "page" : undefined}
        >
          <GroupVoice icon="home" />
          <span className="nav-item__main">Today</span>
          {needsCount > 0 && (
            <span className="rail-count" aria-label={needsCount + " need you"}>
              {needsCount}
            </span>
          )}
        </Link>

        {sections.working.length > 0 && (
          <>
            <div className="side-label">
              <h2>Working</h2>
              <span className="side-label__count num">{sections.working.length}</span>
            </div>
            {threadList(sections.working, "active")}
          </>
        )}

        {sections.pinned.length > 0 && (
          <>
            <div className="side-label">
              <h2>Pinned</h2>
            </div>
            {threadList(sections.pinned, "active")}
          </>
        )}

        {shell?.projects.map((project, index) => {
          const threads = sections.projects.get(project.id) ?? [];
          const runs = runsByProject.get(project.id) ?? [];
          const containsCurrent = currentProjectId !== undefined && currentProjectId === project.id;
          const open = expanded.get(project.id) ?? (index === 0 || containsCurrent);
          const threadListId = id + "-project-" + index;
          const projectNameId = id + "-project-name-" + index;
          return (
            <div key={project.id} className="project-group">
              <div className="side-label project-head">
                <button
                  className="nav-item project-head__toggle"
                  type="button"
                  aria-expanded={open}
                  aria-controls={threadListId}
                  onClick={() =>
                    setExpanded((previous) => new Map(previous).set(project.id, !open))
                  }
                >
                  <span className="nav-item__main" id={projectNameId}>
                    {project.name}
                  </span>
                  <span className="project-head__chevron" data-open={open || undefined}>
                    <RailIcon name="chevron" small />
                  </span>
                </button>
                <ProjectActions project={project} describedBy={projectNameId} />
                {project.id === quickProjectId && (
                  <RailButton
                    small
                    icon="plus"
                    label="New thread"
                    shortcut={newThreadShortcut}
                    onClick={newThread}
                  />
                )}
              </div>
              <div className="nav-children" id={threadListId} hidden={!open}>
                {threadList(threads, "active", {
                  empty: runs.length === 0 ? "No active threads" : undefined,
                })}
                {runLinks(runs)}
              </div>
            </div>
          );
        })}

        {sections.scratch.length > 0 && (
          <>
            <div className="side-label">
              <h2>Scratch</h2>
            </div>
            {threadList(sections.scratch, "active")}
          </>
        )}

        {sections.snoozed.length > 0 && (
          <SidebarSection
            label="Snoozed"
            count={sections.snoozed.length}
            open={snoozedOpen}
            controlsId={snoozedId}
            onToggle={() => toggleSection("snoozed", snoozedOpen)}
          >
            {threadList(sections.snoozed, "snoozed", {
              quickAction: (thread) => ({
                label: "Wake",
                onSelect: () => void updateLifecycle(thread),
              }),
            })}
          </SidebarSection>
        )}

        {sections.settled.length > 0 && (
          <SidebarSection
            label="Settled"
            count={sections.settled.length}
            open={settledOpen}
            controlsId={settledId}
            onToggle={() => toggleSection("settled", settledOpen)}
          >
            {threadList(sections.settled, "settled", {
              quickAction: (thread) => ({
                label: "Reopen",
                onSelect: () => void updateLifecycle(thread),
              }),
            })}
          </SidebarSection>
        )}

        {strayRuns.length > 0 && (
          <>
            <div className="side-label">
              <h2>Team runs</h2>
            </div>
            {runLinks(strayRuns)}
          </>
        )}

        <div className="rail-add">
          <button className="nav-item" type="button" onClick={addProject}>
            <GroupVoice icon="plus" />
            <span className="nav-item__main">Add project</span>
          </button>
          <button className="nav-item" type="button" onClick={newScratchThread}>
            <GroupVoice icon="plus" />
            <span className="nav-item__main">New scratch thread</span>
          </button>
          <button className="nav-item" type="button" onClick={newTeamRun}>
            <GroupVoice icon="plus" />
            <span className="nav-item__main">New team run</span>
          </button>
        </div>
      </nav>
      <RailLimits
        providers={providers}
        cutoffPercent={preferences.teamDefaults?.usageCutoffPercent}
      />
      <div className={preferences.grokBotEnabled ? "rail-foot rail-foot--dense" : "rail-foot"}>
        <RailLink
          href="/workflows"
          icon="flow"
          label="Workflows"
          current={route.name === "workflows"}
          count={openQuestions}
        />
        <RailLink
          href="/council"
          icon="council"
          label="Councils"
          current={route.name === "council" || route.name === "councilRoom"}
        />
        {preferences.grokBotEnabled && (
          <RailLink href="/layers" icon="layers" label="Layers" current={route.name === "layers"} />
        )}
        <RailLink
          href="/playbook"
          icon="playbook"
          label="Playbook"
          current={route.name === "playbook"}
        />
        <RailLink href="/timers" icon="clock" label="Timers" current={route.name === "timers"} />
        <RailLink
          href="/usage"
          icon="usage"
          label="Usage"
          shortcut={usageShortcut}
          current={route.name === "usage"}
        />
        <span className="spacer" />
        <RailButton
          icon={theme === "dark" ? "moon" : "sun"}
          label={"Switch to " + (theme === "dark" ? "light" : "dark") + " theme"}
          onClick={toggleTheme}
        />
        <RailLink
          href="/settings"
          icon="settings"
          label="Settings"
          shortcut={settingsShortcut}
          current={route.name === "settings"}
        />
      </div>

      {renameTarget !== null && (
        <ThreadRenameDialog thread={renameTarget} close={() => setRenameTarget(null)} />
      )}
    </aside>
  );
}
