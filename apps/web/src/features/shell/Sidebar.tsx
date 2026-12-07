import type { ShellSnapshot, Thread } from "@chorus/core";
import { useId, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";

import { Link } from "@/features/routing/Link";
import type { Route } from "@/features/routing/routes";
import { useAutomation } from "@/features/sync/useAutomation";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { ariaKeyShortcuts, bindingForCommand } from "@/lib/keybindings";
import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Kbd } from "@/ui/controls/Kbd";
import { Badge } from "@/ui/display/Badge";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { ProjectActions } from "./ProjectActions";
import { sectionThreads } from "./sidebarSections";
import { SidebarSection } from "./SidebarSection";
import { SidebarThreads } from "./SidebarThreads";
import { TeamRunLink } from "./TeamRunLink";
import { ThreadRenameDialog } from "./ThreadRenameDialog";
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
  openPalette,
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
  const paletteShortcut = bindingForCommand("palette.open", preferences.keybindings);
  const settingsShortcut = bindingForCommand("settings.open", preferences.keybindings);
  const snoozedId = id + "-snoozed";
  const settledId = id + "-settled";
  const snoozedOpen = openSections.get("snoozed") ?? true;
  const settledOpen = openSections.get("settled") ?? false;
  const currentProjectId =
    route.name === "thread"
      ? shell?.threads.find((thread) => thread.id === route.threadId)?.projectId
      : route.name === "team"
        ? shell?.teamRuns.find((run) => run.id === route.runId)?.projectId
        : undefined;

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

  return (
    <aside
      id="chorus-sidebar"
      className="sidebar"
      aria-label="Projects and runs"
      tabIndex={-1}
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
          aria-keyshortcuts={ariaKeyShortcuts(sidebarShortcut)}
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
          aria-keyshortcuts={ariaKeyShortcuts(newThreadShortcut)}
          onClick={newThread}
        >
          New thread
          <span className="spacer" />
          {newThreadShortcut !== "" && <Kbd keys={newThreadShortcut} />}
        </Button>
        <button
          className="jump"
          type="button"
          aria-keyshortcuts={ariaKeyShortcuts(paletteShortcut)}
          onClick={openPalette}
        >
          <Icon name="search" />
          <span>Search or jump to</span>
          {paletteShortcut !== null && <Kbd keys={paletteShortcut} />}
        </button>
      </div>
      <nav className="sidebar__scroll" aria-label="Threads and team runs" onKeyDown={onNavKeyDown}>
        <Link
          className="nav-item nav-item--workflows"
          href="/workflows"
          aria-current={route.name === "workflows" ? "page" : undefined}
        >
          <Icon name="play" />
          <span className="nav-item__main">Workflows</span>
          {openQuestions > 0 && <Badge variant="accent">{openQuestions}</Badge>}
        </Link>
        <Link
          className="nav-item"
          href="/usage"
          aria-current={route.name === "usage" ? "page" : undefined}
          aria-keyshortcuts={ariaKeyShortcuts(usageShortcut)}
        >
          <Icon name="clock" />
          <span className="nav-item__main">Usage</span>
          {usageShortcut !== "" && <Kbd keys={usageShortcut} />}
        </Link>

        {sections.working.length > 0 && (
          <>
            <div className="side-label">
              <h2>Working</h2>
              <span className="side-label__count num">{sections.working.length}</span>
            </div>
            <SidebarThreads
              threads={sections.working}
              variant="active"
              route={route}
              providers={profiles}
              now={now}
              onReorder={reorder}
              onReuseWorktree={newThreadInWorktree}
            />
          </>
        )}

        {sections.pinned.length > 0 && (
          <>
            <div className="side-label">
              <h2>Pinned</h2>
            </div>
            <SidebarThreads
              threads={sections.pinned}
              variant="active"
              route={route}
              providers={profiles}
              now={now}
              onReorder={reorder}
              onReuseWorktree={newThreadInWorktree}
            />
          </>
        )}

        <div className="side-label">
          <h2>Scratch</h2>
          <IconButton icon="plus" label="New scratch thread" onClick={newScratchThread} />
        </div>
        <SidebarThreads
          threads={sections.scratch}
          variant="active"
          route={route}
          providers={profiles}
          now={now}
          empty="No scratch threads"
          onReorder={reorder}
          onReuseWorktree={newThreadInWorktree}
        />

        <div className="side-label">
          <h2>Projects</h2>
          <IconButton icon="plus" label="Add project" onClick={addProject} />
        </div>
        {shell?.projects.map((project, index) => {
          const threads = sections.projects.get(project.id) ?? [];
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
                <SidebarThreads
                  threads={threads}
                  variant="active"
                  route={route}
                  providers={profiles}
                  now={now}
                  empty="No active threads"
                  onReorder={reorder}
                  onReuseWorktree={newThreadInWorktree}
                />
              </div>
            </div>
          );
        })}
        {shell?.projects.length === 0 && <p className="sidebar__empty">No projects yet</p>}

        {sections.snoozed.length > 0 && (
          <SidebarSection
            label="Snoozed"
            count={sections.snoozed.length}
            open={snoozedOpen}
            controlsId={snoozedId}
            onToggle={() => toggleSection("snoozed", snoozedOpen)}
          >
            <SidebarThreads
              threads={sections.snoozed}
              variant="snoozed"
              route={route}
              providers={profiles}
              now={now}
              onReorder={reorder}
              onReuseWorktree={newThreadInWorktree}
              quickAction={(thread) => ({
                label: "Wake",
                onSelect: () => void updateLifecycle(thread),
              })}
            />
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
            <SidebarThreads
              threads={sections.settled}
              variant="settled"
              route={route}
              providers={profiles}
              now={now}
              onReorder={reorder}
              onReuseWorktree={newThreadInWorktree}
              quickAction={(thread) => ({
                label: "Reopen",
                onSelect: () => void updateLifecycle(thread),
              })}
            />
          </SidebarSection>
        )}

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
          aria-keyshortcuts={ariaKeyShortcuts(settingsShortcut)}
        >
          <Icon name="sliders" />
          <span className="nav-item__main">Settings</span>
          {settingsShortcut !== null && <Kbd keys={settingsShortcut} />}
        </Link>
        <IconButton
          icon={theme === "dark" ? "moon" : "sun"}
          label={"Switch to " + (theme === "dark" ? "light" : "dark") + " theme"}
          onClick={toggleTheme}
        />
      </div>

      {renameTarget !== null && (
        <ThreadRenameDialog thread={renameTarget} close={() => setRenameTarget(null)} />
      )}
    </aside>
  );
}
