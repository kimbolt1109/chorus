import { isReadOnlyTeamRole, type ModelSelection, type Thread } from "@chorus/core";
import { useState } from "react";

import { Showcase } from "@/features/components/Showcase";
import { createDemoSocket } from "@/features/demo/createDemoSocket";
import { CommandPalette } from "@/features/palette/CommandPalette";
import type { PaletteAction } from "@/features/palette/paletteResults";
import { useCommandShortcut } from "@/features/palette/useCommandShortcut";
import type { PanelTab } from "@/features/panel/Panel";
import { navigate } from "@/features/routing/routes";
import { useRoute } from "@/features/routing/useRoute";
import { AppShell } from "@/features/shell/AppShell";
import { ConnectionAnnouncement } from "@/features/shell/ConnectionNotice";
import { AddProjectDialog } from "@/features/shell/creation/AddProjectDialog";
import { WidgetPage } from "@/features/shell/lazyRoutes";
import { NewTeamRunDialog } from "@/features/shell/creation/NewTeamRunDialog";
import {
  NewTeamRunOpenerContext,
  type NewTeamRunStart,
  type OpenNewTeamRun,
} from "@/features/shell/creation/useNewTeamRunOpener";
import { NewThreadDialog } from "@/features/shell/NewThreadDialog";
import { RouteBoundary } from "@/features/shell/RouteBoundary";
import { ThreadUndoProvider } from "@/features/shell/useThreadUndo";
import { useCompactLayout } from "@/features/shell/useCompactLayout";
import { useSidebar } from "@/features/shell/useSidebar";
import { PreferencesProvider } from "@/features/sync/PreferencesProvider";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { useTheme } from "@/features/theme/useTheme";
import { bindingForCommand } from "@/lib/keybindings";
import { createRpcClient, type RpcClient } from "@/lib/rpc/createRpcClient";
import { readSessionToken } from "@/lib/rpc/sessionToken";
import { ToastProvider } from "@/ui/overlays/ToastProvider";
import { useToast } from "@/ui/overlays/useToast";

import "@/ui/base.css";
import "@/ui/controls/Segmented.css";

export function createAppClient() {
  const demo = new URLSearchParams(location.search).has("demo");
  const token = readSessionToken();
  return createRpcClient({
    url: location.href,
    token: demo ? "" : token,
    createSocket: demo ? createDemoSocket() : undefined,
  });
}

function Workspace() {
  const route = useRoute();
  const pathname = location.pathname;
  const { client } = useRpc();
  const toast = useToast();
  const { data: shell } = useShell();
  const { theme } = useTheme();
  const { preferences, updatePreferences } = usePreferences();
  const compact = useCompactLayout();
  const sidebar = useSidebar(compact, pathname);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<PanelTab>("diff");
  const [overlay, setOverlay] = useState<
    "palette" | "newThread" | "addProject" | "newTeamRun" | null
  >(null);
  const [startScratch, setStartScratch] = useState(false);
  const [teamRunStart, setTeamRunStart] = useState<NewTeamRunStart>();
  const [worktreeSource, setWorktreeSource] = useState<Thread>();
  const newThreadShortcut = bindingForCommand("chat.new", preferences.keybindings) ?? "";
  const close = () => setOverlay(null);
  const newThread = () => {
    setWorktreeSource(undefined);
    setStartScratch(false);
    setOverlay("newThread");
  };
  const newScratchThread = () => {
    setWorktreeSource(undefined);
    setStartScratch(true);
    setOverlay("newThread");
  };
  const newThreadInWorktree = (thread: Thread) => {
    setWorktreeSource(thread);
    setStartScratch(false);
    setOverlay("newThread");
  };
  const addProject = () => setOverlay("addProject");
  const openTeamRun: OpenNewTeamRun = (start) => {
    setTeamRunStart(start);
    setOverlay("newTeamRun");
  };
  const newTeamRun = () => openTeamRun();
  const openPalette = () => setOverlay("palette");
  const toggleSidebar = () => sidebar.setOpen((open) => !open);
  const closeSidebar = () => sidebar.setOpen(false);
  const togglePanel = () => setPanelOpen((open) => !open);
  const openPanel = (tab?: PanelTab) => {
    if (tab !== undefined) setPanelTab(tab);
    setPanelOpen(true);
  };
  const toggleTheme = () => {
    const next = theme === "light" ? "dark" : "light";
    void updatePreferences({ theme: next }).catch((error: unknown) => {
      toast({
        kind: "danger",
        title: "Could not save the theme",
        message: error instanceof Error ? error.message : "Try again.",
      });
    });
  };
  const settings = () => navigate("/settings");
  const openUsage = () => navigate("/usage");

  useCommandShortcut(
    "palette.open",
    () => setOverlay((current) => (current === "palette" ? null : "palette")),
    { global: true, blockWhileBusy: true },
  );
  useCommandShortcut("chat.new", newThread, { global: true, blockWhileBusy: true });
  useCommandShortcut("team.new", newTeamRun, { global: true, blockWhileBusy: true });
  useCommandShortcut(
    "settings.open",
    () => {
      close();
      settings();
    },
    { global: true, blockWhileBusy: true },
  );
  useCommandShortcut("usage.open", openUsage, {
    global: true,
    allowInModal: false,
    blockWhileBusy: true,
  });
  useCommandShortcut("theme.cycle", toggleTheme, { global: true });

  const activeThreadId = route.name === "thread" ? route.threadId : undefined;
  const activeThread = shell?.threads.find(({ id }) => id === activeThreadId);
  const onSelectModel =
    activeThreadId !== undefined && !isReadOnlyTeamRole(activeThread?.team?.role)
      ? (profileId: string, model: ModelSelection) => {
          void client
            .call("threads.update", {
              threadId: activeThreadId,
              patch: { profileId, model },
            })
            .then(() =>
              toast({
                kind: "success",
                title: "Model updated",
                message: model.effort ? `${model.model} (${model.effort})` : model.model,
              }),
            )
            .catch((error: unknown) =>
              toast({
                kind: "danger",
                title: "Could not switch model",
                message: error instanceof Error ? error.message : "Try again.",
              }),
            );
        }
      : undefined;

  const actions: PaletteAction[] = [
    {
      id: "newThread",
      title: "New thread",
      icon: "plus",
      shortcut: newThreadShortcut,
      run: newThread,
    },
    {
      id: "newScratchThread",
      title: "New scratch thread",
      icon: "thread",
      run: newScratchThread,
    },
    { id: "addProject", title: "Add project", icon: "folder", run: addProject },
    {
      id: "workflows",
      title: "Open workflows",
      icon: "play",
      run: () => navigate("/workflows"),
    },
    {
      id: "newTeamRun",
      title: "New team run",
      icon: "team",
      shortcut: bindingForCommand("team.new", preferences.keybindings) ?? undefined,
      run: newTeamRun,
    },
    {
      id: "theme",
      title: "Toggle theme",
      icon: theme === "dark" ? "sun" : "moon",
      shortcut: bindingForCommand("theme.cycle", preferences.keybindings) ?? undefined,
      run: toggleTheme,
    },
    {
      id: "settings",
      title: "Open settings",
      icon: "sliders",
      shortcut: bindingForCommand("settings.open", preferences.keybindings) ?? undefined,
      run: settings,
    },
    {
      id: "usage",
      title: "Open usage",
      icon: "clock",
      shortcut: bindingForCommand("usage.open", preferences.keybindings) ?? undefined,
      run: openUsage,
    },
    ...(preferences.grokBotEnabled
      ? [
          {
            id: "layers",
            title: "Go to Layers",
            icon: "list",
            run: () => navigate("/layers"),
          } satisfies PaletteAction,
        ]
      : []),
    {
      id: "playbook",
      title: "Go to Playbook",
      icon: "list",
      run: () => navigate("/playbook"),
    },
    {
      id: "sidebar",
      title: "Toggle sidebar",
      icon: "menu",
      shortcut: bindingForCommand("sidebar.toggle", preferences.keybindings) ?? undefined,
      run: toggleSidebar,
    },
  ];
  const preferredProjectId =
    route.name === "thread"
      ? shell?.threads.find(({ id }) => id === route.threadId)?.projectId
      : route.name === "team"
        ? shell?.teamRuns.find(({ id }) => id === route.runId)?.projectId
        : undefined;

  return (
    <NewTeamRunOpenerContext value={openTeamRun}>
      {route.name === "components" ? (
        <Showcase theme={theme} toggleTheme={toggleTheme} />
      ) : route.name === "widget" ? (
        <RouteBoundary label="Loading the timer widget">
          <WidgetPage />
        </RouteBoundary>
      ) : (
        <AppShell
          shell={shell}
          route={route}
          compact={compact}
          sidebarOpen={sidebar.open}
          sidebarToggleRef={sidebar.toggleRef}
          panelOpen={panelOpen}
          panelTab={panelTab}
          theme={theme}
          newThread={newThread}
          newScratchThread={newScratchThread}
          newThreadInWorktree={newThreadInWorktree}
          newThreadShortcut={newThreadShortcut}
          addProject={addProject}
          newTeamRun={newTeamRun}
          openPalette={openPalette}
          toggleSidebar={toggleSidebar}
          closeSidebar={closeSidebar}
          togglePanel={togglePanel}
          onPanelTab={setPanelTab}
          openPanel={openPanel}
          toggleTheme={toggleTheme}
        />
      )}
      {overlay === "palette" && (
        <CommandPalette
          shell={shell}
          actions={actions}
          onSelectModel={onSelectModel}
          close={close}
        />
      )}
      {overlay === "newThread" && (
        <NewThreadDialog
          shell={shell}
          preferredProjectId={preferredProjectId ?? undefined}
          worktreeSource={worktreeSource}
          startScratch={startScratch}
          close={close}
        />
      )}
      {overlay === "addProject" && <AddProjectDialog close={close} />}
      {overlay === "newTeamRun" && (
        <NewTeamRunDialog
          shell={shell}
          preferredProjectId={teamRunStart?.projectId ?? preferredProjectId ?? undefined}
          initialGoal={teamRunStart?.goal}
          initialSetup={teamRunStart?.setup}
          close={close}
        />
      )}
    </NewTeamRunOpenerContext>
  );
}

export function App({ client }: { client: RpcClient }) {
  return (
    <RpcProvider client={client}>
      <PreferencesProvider>
        <ToastProvider announcements={<ConnectionAnnouncement />}>
          <ThreadUndoProvider>
            <Workspace />
          </ThreadUndoProvider>
        </ToastProvider>
      </PreferencesProvider>
    </RpcProvider>
  );
}
