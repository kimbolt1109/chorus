import { useEffect, useRef, useState, type CSSProperties, type Ref } from "react";
import type { ShellSnapshot, Thread } from "@chorus/core";

import { useFileDraft } from "@/features/panel/fileDraftBus";
import { Panel, type PanelTab } from "@/features/panel/Panel";
import { useCommandShortcut } from "@/features/palette/useCommandShortcut";
import { navigate, type Route } from "@/features/routing/routes";
import { usePreferences } from "@/features/sync/usePreferences";
import { ariaKeyShortcuts, bindingForCommand } from "@/lib/keybindings";
import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Kbd } from "@/ui/controls/Kbd";
import { Badge } from "@/ui/display/Badge";

import { ConnectionBanner } from "./ConnectionNotice";
import { needsYouCount } from "./needsYou";
import { PANEL_BOUNDS, PaneResizer, SIDEBAR_BOUNDS, usePaneSizes } from "./PaneResizer";
import { PromoteScratchDialog } from "./PromoteScratchDialog";
import { RailButton } from "./RailControls";
import { RailIcon } from "./RailIcon";
import { fillsOutlet, RouteContent } from "./RouteContent";
import { Sidebar } from "./Sidebar";
import { ThreadActionsMenu } from "./ThreadActionsMenu";
import { ThreadState } from "./ThreadState";
import { useActivityClock } from "./useActivityClock";
import { Voice } from "./Voice";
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
  usage: "Usage",
  council: "Councils",
  councilRoom: "Council",
  layers: "Layers",
  playbook: "Playbook",
  timers: "Timers",
  widget: "Orb",
  settings: "Settings",
  pair: "Pair device",
  components: "Components",
  notFound: "Page not found",
};

const REGION_IDS = ["chorus-sidebar", "main-content", "chorus-panel"] as const;

function isFocusableVisible(element: HTMLElement): boolean {
  if (element.closest("[hidden]") !== null || element.getClientRects().length === 0) return false;
  return window.getComputedStyle(element).visibility !== "hidden";
}

/** Cycles focus across the visible landmark regions, sidebar → main → panel. */
function focusRegion(delta: 1 | -1) {
  const regions = REGION_IDS.map((id) => document.getElementById(id)).filter(
    (element): element is HTMLElement => element !== null && !element.hasAttribute("hidden"),
  );
  if (regions.length === 0) return;
  const index = regions.findIndex((region) => region.contains(document.activeElement));
  const from = index < 0 ? (delta === 1 ? -1 : 0) : index;
  const next = regions[(from + delta + regions.length) % regions.length];
  if (next === undefined) return;
  const candidates = next.querySelectorAll<HTMLElement>(
    "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])",
  );
  const focusable = [...candidates].find(isFocusableVisible);
  (focusable ?? next).focus();
}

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
  const { preferences } = usePreferences();
  const panelToggle = useRef<HTMLButtonElement>(null);
  const [promoting, setPromoting] = useState(false);
  const { sidebarWidth, setSidebarWidth, panelWidth, setPanelWidth } = usePaneSizes();
  // A council room has no panel of its own; it gets one while it holds a drafted file (Save as ADR).
  const fileDraft = useFileDraft();
  const panelAllowed =
    route.name === "home" ||
    route.name === "thread" ||
    (route.name === "councilRoom" && fileDraft !== null);
  const showPanel = panelOpen && panelAllowed;
  const showConnectionBanner = route.name !== "pair";
  const usageShortcut = bindingForCommand("usage.open", preferences.keybindings) ?? "";
  const sidebarShortcut = bindingForCommand("sidebar.toggle", preferences.keybindings);
  const panelShortcut = bindingForCommand("panel.toggle", preferences.keybindings);
  const paletteShortcut = bindingForCommand("palette.open", preferences.keybindings);
  const needsCount = needsYouCount(shell);

  useCommandShortcut("sidebar.toggle", toggleSidebar);
  useCommandShortcut("panel.toggle", togglePanel, { enabled: panelAllowed });
  useCommandShortcut("navigation.back", () => history.back(), {
    global: true,
    allowInModal: false,
  });
  useCommandShortcut("navigation.forward", () => history.forward(), {
    global: true,
    allowInModal: false,
  });
  useCommandShortcut("focus.nextRegion", () => focusRegion(1), {
    global: true,
    allowInModal: false,
  });
  useCommandShortcut("focus.prevRegion", () => focusRegion(-1), {
    global: true,
    allowInModal: false,
  });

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
    : route.name === "councilRoom"
      ? (fileDraft?.projectId ?? null)
      : (selectedTeam?.projectId ?? shell?.projects[0]?.id ?? null);
  const needsApproval = shell?.threads.some((thread) => thread.status === "waiting") ?? false;
  const selectedWorking =
    selectedThread?.status === "running" ||
    selectedThread?.status === "starting" ||
    selectedThread?.status === "waiting";
  const titleStatus = !preferences.windowTitlePrefix
    ? ""
    : needsApproval
      ? "[Needs approval] "
      : selectedWorking
        ? "[Working] "
        : "";

  useEffect(() => {
    let base = "Uriel";
    switch (route.name) {
      case "home":
        base = "Uriel";
        break;
      case "thread":
        base = selectedThread?.title ? `${selectedThread.title} — Uriel` : "Uriel";
        break;
      case "team":
        base = selectedTeam?.goal ? `${selectedTeam.goal} — Uriel` : "Team run — Uriel";
        break;
      case "settings":
        base = "Settings — Uriel";
        break;
      case "workflows":
        base = "Workflows — Uriel";
        break;
      case "usage":
        base = "Usage — Uriel";
        break;
      case "layers":
        base = "Layers — Uriel";
        break;
      case "playbook":
        base = "Playbook — Uriel";
        break;
      case "pair":
        base = "Pair device — Uriel";
        break;
      case "components":
        base = "Components — Uriel";
        break;
      case "notFound":
        base = "Page not found — Uriel";
        break;
    }
    document.title = titleStatus + base;
  }, [route.name, selectedThread?.title, selectedTeam?.goal, titleStatus]);

  function onNavigate() {
    if (compact) closeSidebar();
  }

  const sheetOpen = compact && sidebarOpen;
  useEffect(() => {
    if (!sheetOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("dialog[open], [role=menu]") !== null) return;
      closeSidebar();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sheetOpen, closeSidebar]);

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
        usageShortcut={usageShortcut}
        addProject={addProject}
        newTeamRun={newTeamRun}
        collapseRef={sidebarToggleRef}
        connectionNotice={showConnectionBanner && compact ? <ConnectionBanner /> : undefined}
      />
      {sidebarOpen && compact && (
        <div className="app__scrim" aria-hidden="true" onClick={closeSidebar} />
      )}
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
      <main id="main-content" className="main" aria-label="Uriel" tabIndex={-1}>
        <header className="topbar">
          {!sidebarOpen && (
            <RailButton
              ref={sidebarToggleRef}
              icon="menu"
              label="Expand sidebar"
              shortcut={sidebarShortcut}
              aria-expanded="false"
              aria-controls="chorus-sidebar"
              onClick={toggleSidebar}
            />
          )}
          <button
            className="jump"
            type="button"
            aria-keyshortcuts={ariaKeyShortcuts(paletteShortcut)}
            onClick={openPalette}
          >
            <RailIcon name="search" small />
            <span className="jump__label">Search or run a command</span>
            {paletteShortcut !== null && <Kbd keys={paletteShortcut} />}
          </button>
          {route.name !== "home" && (
            <>
              {profile && <Voice profile={profile} />}
              <h1 className="topbar__title truncate">{title}</h1>
            </>
          )}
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
          {needsCount > 0 && route.name !== "home" && (
            <button className="topbar__needs" type="button" onClick={() => navigate("/")}>
              Needs you · {needsCount}
            </button>
          )}
          {panelAllowed && (
            <RailButton
              ref={panelToggle}
              icon="panel"
              label="Right panel"
              shortcut={panelShortcut}
              aria-pressed={showPanel}
              aria-controls="chorus-panel"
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
            shell={shell}
            newThread={newThread}
            newThreadShortcut={newThreadShortcut}
            addProject={addProject}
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
      <aside
        className="panel"
        id="chorus-panel"
        aria-label="Right panel"
        tabIndex={-1}
        hidden={!showPanel}
      >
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
