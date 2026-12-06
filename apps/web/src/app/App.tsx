import { useState } from "react";

import { Showcase } from "@/features/components/Showcase";
import { createDemoSocket } from "@/features/demo/createDemoSocket";
import { CommandPalette } from "@/features/palette/CommandPalette";
import type { PaletteAction } from "@/features/palette/paletteResults";
import { useShortcut } from "@/features/palette/useShortcut";
import { navigate } from "@/features/routing/routes";
import { useRoute } from "@/features/routing/useRoute";
import { AppShell } from "@/features/shell/AppShell";
import { ConnectionAnnouncement } from "@/features/shell/ConnectionNotice";
import { AddProjectDialog } from "@/features/shell/creation/AddProjectDialog";
import { NewTeamRunDialog } from "@/features/shell/creation/NewTeamRunDialog";
import { NewThreadDialog } from "@/features/shell/NewThreadDialog";
import { useCompactLayout } from "@/features/shell/useCompactLayout";
import { useSidebar } from "@/features/shell/useSidebar";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { useShell } from "@/features/sync/useShell";
import { useTheme } from "@/features/theme/useTheme";
import { newThreadBinding } from "@/lib/keyboard";
import { createRpcClient, type RpcClient } from "@/lib/rpc/createRpcClient";
import { readSessionToken } from "@/lib/rpc/sessionToken";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import "@/ui/base.css";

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
  const { data: shell } = useShell();
  const { theme, toggleTheme } = useTheme();
  const compact = useCompactLayout();
  const sidebar = useSidebar(compact, pathname);
  const [panelOpen, setPanelOpen] = useState(false);
  const [overlay, setOverlay] = useState<
    "palette" | "newThread" | "addProject" | "newTeamRun" | null
  >(null);
  const newThreadShortcut = newThreadBinding();
  const close = () => setOverlay(null);
  const newThread = () => setOverlay("newThread");
  const addProject = () => setOverlay("addProject");
  const newTeamRun = () => setOverlay("newTeamRun");
  const openPalette = () => setOverlay("palette");
  const toggleSidebar = () => sidebar.setOpen((open) => !open);
  const closeSidebar = () => sidebar.setOpen(false);
  const togglePanel = () => setPanelOpen((open) => !open);
  const settings = () => navigate("/settings");

  useShortcut("Mod+K", () => setOverlay((current) => (current === "palette" ? null : "palette")), {
    global: true,
    blockWhileBusy: true,
  });
  useShortcut(newThreadShortcut, newThread, { global: true, blockWhileBusy: true });
  useShortcut(
    "Mod+,",
    () => {
      close();
      settings();
    },
    { global: true, blockWhileBusy: true },
  );

  const actions: PaletteAction[] = [
    {
      id: "newThread",
      title: "New thread",
      icon: "plus",
      shortcut: newThreadShortcut,
      run: newThread,
    },
    { id: "addProject", title: "Add project", icon: "folder", run: addProject },
    { id: "newTeamRun", title: "New team run", icon: "team", run: newTeamRun },
    {
      id: "theme",
      title: "Toggle theme",
      icon: theme === "dark" ? "sun" : "moon",
      run: toggleTheme,
    },
    { id: "settings", title: "Open settings", icon: "sliders", shortcut: "Mod+,", run: settings },
    { id: "sidebar", title: "Toggle sidebar", icon: "menu", shortcut: "Mod+B", run: toggleSidebar },
  ];
  const preferredProjectId =
    route.name === "thread"
      ? shell?.threads.find(({ id }) => id === route.threadId)?.projectId
      : route.name === "team"
        ? shell?.teamRuns.find(({ id }) => id === route.runId)?.projectId
        : undefined;

  return (
    <>
      {route.name === "components" ? (
        <Showcase theme={theme} toggleTheme={toggleTheme} />
      ) : (
        <AppShell
          shell={shell}
          route={route}
          compact={compact}
          sidebarOpen={sidebar.open}
          sidebarToggleRef={sidebar.toggleRef}
          panelOpen={panelOpen}
          theme={theme}
          newThread={newThread}
          newThreadShortcut={newThreadShortcut}
          addProject={addProject}
          newTeamRun={newTeamRun}
          openPalette={openPalette}
          toggleSidebar={toggleSidebar}
          closeSidebar={closeSidebar}
          togglePanel={togglePanel}
          toggleTheme={toggleTheme}
        />
      )}
      {overlay === "palette" && <CommandPalette shell={shell} actions={actions} close={close} />}
      {overlay === "newThread" && (
        <NewThreadDialog shell={shell} preferredProjectId={preferredProjectId} close={close} />
      )}
      {overlay === "addProject" && <AddProjectDialog close={close} />}
      {overlay === "newTeamRun" && (
        <NewTeamRunDialog shell={shell} preferredProjectId={preferredProjectId} close={close} />
      )}
    </>
  );
}

export function App({ client }: { client: RpcClient }) {
  return (
    <RpcProvider client={client}>
      <ToastProvider announcements={<ConnectionAnnouncement />}>
        <Workspace />
      </ToastProvider>
    </RpcProvider>
  );
}
