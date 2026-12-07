import { useEffect, useRef, useState, type CSSProperties, type Ref } from "react";
import type { ShellSnapshot, Thread } from "@chorus/core";

import { Panel, type PanelTab } from "@/features/panel/Panel";
import { useShortcut } from "@/features/palette/useShortcut";
import type { Route } from "@/features/routing/routes";
import { platformModifier } from "@/lib/keyboard";
import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Badge } from "@/ui/display/Badge";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";

import { ConnectionBanner } from "./ConnectionNotice";
import { PANEL_BOUNDS, PaneResizer, SIDEBAR_BOUNDS, usePaneSizes } from "./PaneResizer";
import { PromoteScratchDialog } from "./PromoteScratchDialog";
import { fillsOutlet, RouteContent } from "./RouteContent";
import { Sidebar } from "./Sidebar";
import { ThreadActionsMenu } from "./ThreadActionsMenu";
import { ThreadState } from "./ThreadState";
import { useActivityClock } from "./useActivityClock";
import "./AppShell.css";

interface ShellProps {
  shell: ShellSnapshot | null;
  route: Route;
  compact: boolean;
  sidebarOpen: boolean;
  panelOpen: boolean;
  panelTab: PanelTab;
  theme: "dark" | "light";
  sidebarToggleRef: Ref<HTMLButtonElement>;
  newThreadShortcut: string;
  newThread(): void;
  newScratchThread(): void;
  newThreadInWorktree(thread: Thread): void;
  addProject(): void;
  newTeamRun(): void;
  openPalette(): void;
  toggleSidebar(): void;
  closeSidebar(): void;
  togglePanel(): void;
  onPanelTab(tab: PanelTab): void;
  openPanel(tab?: PanelTab): void;
  toggleTheme(): void;
}

const ROUTE_TITLES: Record<Route["name"], string> = {
  home: "Workspace",
  thread: "Thread",
  team: "Team run",
  workflows: "Workflows",
  settings: "Settings",
  pair: "Pair device",
  components: "Components",
  notFound: "Page not found",
};

export function AppShell({
  shell,
  route,
  compact,
  sidebarOpen,
  panelOpen,
  panelTab,
  theme,
  sidebarToggleRef,
  newThreadShortcut,
  newThread,
  newScratchThread,
  newThreadInWorktree,
  addProject,
  newTeamRun,
  openPalette,
  toggleSidebar,
  closeSidebar,
  togglePanel,
  onPanelTab,
  openPanel,
  toggleTheme,
}: ShellProps) {
  const now = useActivityClock();
  const panelToggle = useRef<HTMLButtonElement>(null);
  const [promoting, setPromoting] = useState(false);
  const { sidebarWidth, setSidebarWidth, panelWidth, setPanelWidth } = usePaneSizes();
  const modifier = platformModifier();
  const panelAllowed = route.name === "home" || route.name === "thread";
  const showPanel = panelOpen && panelAllowed;
  const showConnectionBanner = route.name !== "pair";

  useShortcut("Mod+B", toggleSidebar);
  useShortcut("Mod+Shift+D", togglePanel, { enabled: panelAllowed });

  const selectedThread =
    route.name === "thread" ? shell?.threads.find(({ id }) => id === route.threadId) : undefined;
  const selectedTeam =
    route.name === "team" ? shell?.teamRuns.find(({ id }) => id === route.runId) : undefined;
  const profile = shell?.providers.find(
    (entry) => entry.profile.id === selectedThread?.profileId,
  )?.profile;

  const title = selectedThread?.title || selectedTeam?.goal || ROUTE_TITLES[route.name];
  const projectId = selectedThread
    ? selectedThread.projectId
    : (selectedTeam?.projectId ?? shell?.projects[0]?.id ?? null);

  useEffect(() => {
    switch (route.name) {
      case "home":
        document.title = "Chorus";
        break;
      case "thread":
        document.title = selectedThread?.title ? `${selectedThread.title} — Chorus` : "Chorus";
        break;
      case "team":
        document.title = selectedTeam?.goal ? `${selectedTeam.goal} — Chorus` : "Team run — Chorus";
        break;
      case "settings":
        document.title = "Settings — Chorus";
        break;
      case "workflows":
        document.title = "Workflows — Chorus";
        break;
      case "pair":
        document.title = "Pair device — Chorus";
        break;
      case "components":
        document.title = "Components — Chorus";
        break;
      case "notFound":
        document.title = "Page not found — Chorus";
        break;
    }
  }, [route.name, selectedThread?.title, selectedTeam?.goal]);

  function onNavigate() {
    if (compact) closeSidebar();
  }

  const paneStyle = {
    "--sidebar-w": `${sidebarWidth}px`,
    "--panel-w": `${panelWidth}px`,
  } as CSSProperties;

  return (
    <div
      className="app"
      style={paneStyle}
      data-sidebar={sidebarOpen ? "open" : "closed"}
      data-panel={showPanel ? "open" : "closed"}
    >
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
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
        newScratchThread={newScratchThread}
        newThreadInWorktree={newThreadInWorktree}
        newThreadShortcut={newThreadShortcut}
        addProject={addProject}
        newTeamRun={newTeamRun}
        openPalette={openPalette}
        collapseRef={sidebarToggleRef}
        connectionNotice={showConnectionBanner && compact ? <ConnectionBanner /> : undefined}
      />
      {sidebarOpen && !compact && (
        <PaneResizer
          side="left"
          label="Resize sidebar"
          value={sidebarWidth}
          min={SIDEBAR_BOUNDS.min}
          max={SIDEBAR_BOUNDS.max}
          defaultValue={SIDEBAR_BOUNDS.initial}
          onChange={setSidebarWidth}
        />
      )}
      <main id="main-content" className="main" aria-label="Chorus" tabIndex={-1}>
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
          {selectedThread?.scratch === true && (
            <>
              <Badge>Scratch</Badge>
              <Button variant="ghost" onClick={() => setPromoting(true)}>
                Turn into project
              </Button>
            </>
          )}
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
          {panelAllowed && (
            <IconButton
              ref={panelToggle}
              icon="panel-right"
              label="Right panel"
              aria-pressed={showPanel}
              aria-controls="chorus-panel"
              aria-keyshortcuts={modifier + "+Shift+D"}
              onClick={togglePanel}
            />
          )}
          {selectedThread && (
            <ThreadActionsMenu
              thread={selectedThread}
              onReuseWorktree={() => newThreadInWorktree(selectedThread)}
            />
          )}
        </header>
        {showConnectionBanner && (!compact || !sidebarOpen) && <ConnectionBanner />}
        <div className={fillsOutlet(route) ? "outlet outlet--fill" : "outlet"}>
          <RouteContent
            route={route}
            newThread={newThread}
            newThreadShortcut={newThreadShortcut}
            onOpenPanel={openPanel}
          />
        </div>
      </main>
      {showPanel && !compact && (
        <PaneResizer
          side="right"
          label="Resize right panel"
          value={panelWidth}
          min={PANEL_BOUNDS.min}
          max={PANEL_BOUNDS.max}
          defaultValue={PANEL_BOUNDS.initial}
          onChange={setPanelWidth}
        />
      )}
      <aside className="panel" id="chorus-panel" aria-label="Right panel" hidden={!showPanel}>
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
          open={showPanel}
          tab={panelTab}
          onTab={onPanelTab}
          threadId={selectedThread?.id ?? null}
          projectId={projectId}
          settledRunId={
            selectedThread?.status === "idle" ||
            selectedThread?.status === "error" ||
            selectedThread?.status === "stopped"
              ? selectedThread.lastRunId
              : null
          }
        />
      </aside>
      {promoting && selectedThread !== undefined && (
        <PromoteScratchDialog thread={selectedThread} close={() => setPromoting(false)} />
      )}
    </div>
  );
}
