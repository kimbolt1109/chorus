import { useLayoutEffect, useRef } from "react";
import type { ShellSnapshot } from "@chorus/core";

import { useShortcut } from "@/features/palette/useShortcut";
import type { Route } from "@/features/routing/routes";
import { useConnectionState } from "@/features/sync/useConnectionState";
import { IconButton } from "@/ui/controls/IconButton";
import { Badge } from "@/ui/display/Badge";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";

import { RouteContent } from "./RouteContent";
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
  newThread(): void;
  openPalette(): void;
  toggleSidebar(): void;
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
  newThread,
  openPalette,
  toggleSidebar,
  togglePanel,
  toggleTheme,
}: ShellProps) {
  const state = useConnectionState();
  const now = useActivityClock();
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const panelToggle = useRef<HTMLButtonElement>(null);
  const restoreToggleFocus = useRef(false);
  useLayoutEffect(() => {
    if (restoreToggleFocus.current) {
      restoreToggleFocus.current = false;
      sidebarToggle.current?.focus();
    }
  }, [sidebarOpen]);
  function switchSidebar() {
    restoreToggleFocus.current = true;
    toggleSidebar();
  }
  useShortcut("Mod+B", switchSidebar);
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
    if (sidebarOpen && compact) switchSidebar();
  }

  const connectionNotice = (
    <div className="connection-status" role="status" aria-live="polite">
      {state === "reconnecting" && (
        <div className="connection-banner">
          <Icon name="info" />
          Reconnecting to Chorus…
        </div>
      )}
      {state === "unauthorized" && (
        <div className="connection-banner connection-banner--unauthorized">
          <Icon name="alert-circle" />
          Reopen Chorus from its launcher
        </div>
      )}
    </div>
  );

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
        close={switchSidebar}
        onNavigate={onNavigate}
        newThread={newThread}
        openPalette={openPalette}
        collapseRef={sidebarToggle}
        connectionNotice={compact ? connectionNotice : undefined}
      />
      <main className="main" aria-label="Chorus">
        <header className="topbar">
          {!sidebarOpen && (
            <IconButton
              ref={sidebarToggle}
              icon="menu"
              label="Expand sidebar"
              aria-expanded="false"
              aria-controls="chorus-sidebar"
              aria-keyshortcuts="Control+B Meta+B"
              onClick={switchSidebar}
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
            aria-keyshortcuts="Control+Shift+D Meta+Shift+D"
            onClick={togglePanel}
          />
        </header>
        {(!compact || !sidebarOpen) && connectionNotice}
        <div className="outlet">
          <RouteContent route={route} newThread={newThread} />
        </div>
      </main>
      <aside className="panel" id="chorus-panel" aria-label="Right panel" hidden={!panelOpen}>
        <div className="panel__head">
          <IconButton
            icon="x"
            label="Close right panel"
            onClick={() => {
              togglePanel();
              panelToggle.current?.focus();
            }}
          />
        </div>
      </aside>
    </div>
  );
}
