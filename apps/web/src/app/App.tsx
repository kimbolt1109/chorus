import { useEffect, useState } from "react";

import { Showcase } from "@/features/components/Showcase";
import { createDemoSocket } from "@/features/demo/createDemoSocket";
import { CommandPalette } from "@/features/palette/CommandPalette";
import type { PaletteAction } from "@/features/palette/paletteResults";
import { useShortcut } from "@/features/palette/useShortcut";
import { navigate } from "@/features/routing/routes";
import { useRoute } from "@/features/routing/useRoute";
import { AppShell } from "@/features/shell/AppShell";
import { NewThreadDialog } from "@/features/shell/NewThreadDialog";
import { useCompactLayout } from "@/features/shell/useCompactLayout";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { useShell } from "@/features/sync/useShell";
import { useTheme } from "@/features/theme/useTheme";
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
  const [sidebarOpen, setSidebarOpen] = useState(!compact);
  const [panelOpen, setPanelOpen] = useState(false);
  const [overlay, setOverlay] = useState<"palette" | "newThread" | null>(null);
  const close = () => setOverlay(null);
  const newThread = () => setOverlay("newThread");
  const openPalette = () => setOverlay("palette");
  const toggleSidebar = () => setSidebarOpen((open) => !open);
  const togglePanel = () => setPanelOpen((open) => !open);
  const settings = () => navigate("/settings");

  useEffect(() => {
    if (compact) setSidebarOpen(false);
  }, [compact, pathname]);

  useShortcut("Mod+K", () => setOverlay((current) => (current === "palette" ? null : "palette")), {
    global: true,
  });
  useShortcut("Mod+N", newThread, { global: true });
  useShortcut(
    "Mod+,",
    () => {
      close();
      settings();
    },
    { global: true },
  );

  const actions: PaletteAction[] = [
    { id: "newThread", title: "New thread", icon: "plus", shortcut: "Mod+N", run: newThread },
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
          sidebarOpen={sidebarOpen}
          panelOpen={panelOpen}
          theme={theme}
          newThread={newThread}
          openPalette={openPalette}
          toggleSidebar={toggleSidebar}
          togglePanel={togglePanel}
          toggleTheme={toggleTheme}
        />
      )}
      {overlay === "palette" && <CommandPalette shell={shell} actions={actions} close={close} />}
      {overlay === "newThread" && (
        <NewThreadDialog shell={shell} preferredProjectId={preferredProjectId} close={close} />
      )}
    </>
  );
}

export function App({ client }: { client: RpcClient }) {
  return (
    <RpcProvider client={client}>
      <ToastProvider>
        <Workspace />
      </ToastProvider>
    </RpcProvider>
  );
}
