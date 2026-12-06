import { useRef, useState, type Ref } from "react";
import type { ShellSnapshot } from "@chorus/core";

import { Panel, type PanelTab } from "@/features/panel/Panel";
import { useShortcut } from "@/features/palette/useShortcut";
import type { Route } from "@/features/routing/routes";
import { platformModifier } from "@/lib/keyboard";
import { IconButton } from "@/ui/controls/IconButton";
import { Badge } from "@/ui/display/Badge";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";

import { ConnectionBanner } from "./ConnectionNotice";
import { fillsOutlet, RouteContent } from "./RouteContent";
import { Sidebar } from "./Sidebar";
import { ThreadState } from "./ThreadState";
import { useActivityClock } from "./useActivityClock";
import "./AppShell.css";

interface ShellProps {
  shell: ShellSnapshot | null;
  route: Route;
  compact: boolean;
  sidebarOpen: boolean;
  panelOpen: boolean;
  theme: "dark" | "light";
  sidebarToggleRef: Ref<HTMLButtonElement>;
  newThreadShortcut: string;
  newThread(): void;
  addProject(): void;
  newTeamRun(): void;
  openPalette(): void;
  toggleSidebar(): void;
  closeSidebar(): void;
  togglePanel(): void;
  toggleTheme(): void;
}

export function AppShell({
  shell,
  route,
  compact,
  sidebarOpen,
  panelOpen,
  theme,
  sidebarToggleRef,
  newThreadShortcut,
  newThread,
  addProject,
  newTeamRun,
  openPalette,
  toggleSidebar,
  closeSidebar,
  togglePanel,
  toggleTheme,
}: ShellProps) {
  const now = useActivityClock();
  const panelToggle = useRef<HTMLButtonElement>(null);
  const [panelTab, setPanelTab] = useState<PanelTab>("diff");
  const modifier = platformModifier();
  useShortcut("Mod+B", toggleSidebar);
  useShortcut("Mod+Shift+D", togglePanel);

  const selectedThread =
    route.name === "thread" ? shell?.threads.find(({ id }) => id === route.threadId) : undefined;
  const selectedTeam =
    route.name === "team" ? shell?.teamRuns.find(({ id }) => id === route.runId) : undefined;
  const profile = shell?.providers.find(
    (entry) => entry.profile.id === selectedThread?.profileId,
  )?.profile;
  const titles = {
    home: "Workspace",
    thread: "Thread",
    team: "Team run",
    settings: "Settings",
    components: "Components",
    notFound: "Page not found",
  };
  const title = selectedThread?.title || selectedTeam?.goal || titles[route.name];

  function onNavigate() {
    if (compact) closeSidebar();
  }

  return (
    <div
      className="app"
      data-sidebar={sidebarOpen ? "open" : "closed"}
      data-panel={panelOpen ? "open" : "closed"}
    >
      <Sidebar
        visible={sidebarOpen}
        shell={shell}
        route={route}
        now={now}
        theme={theme}
        toggleTheme={toggleTheme}
        close={closeSidebar}
        onNavigate={onNavigate}
        newThread={newThread}
        newThreadShortcut={newThreadShortcut}
        addProject={addProject}
        newTeamRun={newTeamRun}
        openPalette={openPalette}
        collapseRef={sidebarToggleRef}
        connectionNotice={compact ? <ConnectionBanner /> : undefined}
      />
      <main className="main" aria-label="Chorus" tabIndex={-1}>
        <header className="topbar">
          {!sidebarOpen && (
            <IconButton
              ref={sidebarToggleRef}
              icon="menu"
              label="Expand sidebar"
              aria-expanded="false"
              aria-controls="chorus-sidebar"
              aria-keyshortcuts={modifier + "+B"}
              onClick={toggleSidebar}
            />
          )}
          {profile && <ProviderBadge {...badgeForProfile(profile)} markOnly />}
          <h1 className="topbar__title truncate">{title}</h1>
          {selectedThread?.worktree && (
            <span className="topbar__branch">
              <Badge mono>{selectedThread.worktree.branch}</Badge>
            </span>
          )}
          <span className="spacer" />
          {selectedThread && (
            <span className="topbar__state">
              <ThreadState thread={selectedThread} now={now} verbose />
            </span>
          )}
          <IconButton
            ref={panelToggle}
            icon="panel-right"
            label="Right panel"
            aria-pressed={panelOpen}
            aria-controls="chorus-panel"
            aria-keyshortcuts={modifier + "+Shift+D"}
            onClick={togglePanel}
          />
        </header>
        {(!compact || !sidebarOpen) && <ConnectionBanner />}
        <div className={fillsOutlet(route) ? "outlet outlet--fill" : "outlet"}>
          <RouteContent route={route} newThread={newThread} newThreadShortcut={newThreadShortcut} />
        </div>
      </main>
      <aside className="panel" id="chorus-panel" aria-label="Right panel" hidden={!panelOpen}>
        <div className="panel__head">
          <span className="faint">Panel</span>
          <span className="spacer" />
          <IconButton
            icon="x"
            label="Close right panel"
            onClick={() => {
              togglePanel();
              panelToggle.current?.focus();
            }}
          />
        </div>
        <Panel
          tab={panelTab}
          onTab={setPanelTab}
          threadId={selectedThread?.id ?? null}
          projectId={selectedThread?.projectId ?? shell?.projects[0]?.id ?? null}
        />
      </aside>
    </div>
  );
}
