import type {
  BackendCliOverview,
  Device,
  MaintenanceDiagnostics,
  Preferences,
  ProviderEntry,
} from "@chorus/core";

import { createDialogs } from "./dialogs.js";
import { createListScreen, type ListScreenSpec } from "./listScreen.js";
import { grouped, timeAgo } from "./format.js";
import { mayEdit, PAIRING_FIELDS, pairingNotice } from "./pairing.js";
import type { PanelRow } from "@/views/panel.js";
import type { Screen, ScreenHost } from "./types.js";
interface SettingsData {
  readonly providers: readonly ProviderEntry[];
  readonly backends: readonly BackendCliOverview[];
  readonly preferences: Preferences;
  readonly devices: readonly Device[];
  readonly diagnostics: MaintenanceDiagnostics | null;
}

interface PrefItem {
  readonly key: keyof Preferences;
  readonly label: string;
  readonly kind: "toggle" | "cycle";
  readonly choices?: readonly string[];
}

const PREF_ITEMS: readonly PrefItem[] = [
  {
    key: "announcements",
    label: "announcements",
    kind: "cycle",
    choices: ["status", "status_and_messages", "everything"],
  },
  { key: "leanTeamAgents", label: "lean team agents", kind: "toggle" },
  { key: "startMcpWhenUsed", label: "MCP servers start when used", kind: "toggle" },
  { key: "grokBotEnabled", label: "GrokBot", kind: "toggle" },
  { key: "playbookMode", label: "playbook", kind: "cycle", choices: ["off", "suggest", "auto"] },
  { key: "boringSidebar", label: "boring sidebar", kind: "toggle" },
  { key: "workingSection", label: "working section", kind: "toggle" },
  { key: "theme", label: "theme", kind: "cycle", choices: ["system", "light", "dark"] },
  { key: "sendKey", label: "send key", kind: "cycle", choices: ["enter", "mod-enter"] },
  {
    key: "toolDisplay",
    label: "tool display",
    kind: "cycle",
    choices: ["all", "hide_successful", "hide_all", "zen"],
  },
  { key: "diffLayout", label: "diff layout", kind: "cycle", choices: ["unified", "split"] },
  { key: "diffHideWhitespace", label: "hide whitespace in diffs", kind: "toggle" },
  { key: "colorblindDiff", label: "colour-blind diff", kind: "toggle" },
  { key: "keepThreadsWithPr", label: "keep threads with a PR", kind: "toggle" },
];

/** The value a preference change should write when its row is activated. */
export function nextPreferenceValue(item: PrefItem, current: unknown): string | boolean {
  if (item.kind === "toggle") return !(current === true);
  const choices = item.choices ?? [];
  const index = choices.indexOf(String(current));
  return choices[(index + 1) % choices.length] ?? String(current);
}

function backendRows(backends: readonly BackendCliOverview[]): PanelRow[] {
  const rows: PanelRow[] = [];
  for (const cli of backends) {
    rows.push({
      id: `cli:${cli.cli}`,
      label: cli.displayName,
      meta: cli.activeSummary,
      badge: cli.installed ? (cli.auth.loggedIn ? "signed in" : "signed out") : "missing",
      tone: cli.installed ? "accent" : "muted",
    });
    for (const backend of cli.backends) {
      rows.push({
        id: `backend:${backend.id}`,
        label: backend.name,
        meta: `${cli.displayName} · ${backend.modelName}`,
        badge: cli.everywhere.backendId === backend.id ? "in use" : undefined,
        tone: "muted",
      });
    }
  }
  return rows;
}

function detail(data: SettingsData, rowId: string | null): string[] {
  if (rowId === null) {
    return [
      "Settings for this computer.",
      "",
      "Providers and backends are the tools Uriel drives; the rest are preferences,",
      "maintenance actions and paired devices.",
      "",
      "j/k select · Enter act · r refresh",
    ];
  }
  if (rowId.startsWith("p:")) {
    const entry = data.providers.find((candidate) => candidate.profile.id === rowId.slice(2));
    if (entry === undefined) return [];
    const quota = entry.quota?.windows ?? [];
    return [
      entry.profile.label,
      `Kind ${entry.profile.kind} · ${entry.profile.enabled ? "enabled" : "disabled"} · ${entry.profile.maxConcurrentSessions} session(s)`,
      entry.status === null
        ? "Not probed yet."
        : `Installed ${entry.status.installed ? "yes" : "no"} · signed in ${entry.status.signedIn} · ${entry.status.models.length} model(s)`,
      "",
      "Quota:",
      ...(quota.length === 0
        ? ["  no windows reported; press q to refresh"]
        : quota.map(
            (window) =>
              `  ${window.label} ${Math.round(window.usedPercent)}%${window.resetsAt === null ? "" : ` · resets ${window.resetsAt.slice(11, 16)}`}`,
          )),
      "",
      "p probe · q refresh quota · e enable/disable · x remove",
    ];
  }
  if (rowId.startsWith("backend:")) {
    for (const cli of data.backends) {
      const backend = cli.backends.find((candidate) => candidate.id === rowId.slice(8));
      if (backend === undefined) continue;
      return [
        backend.name,
        `${cli.displayName} · ${backend.baseUrl}`,
        `Model ${backend.modelName} · token ${backend.hasAuthToken ? backend.authTokenMasked : "none"}`,
        `Settings file ${cli.configPath}`,
        "",
        "t test · u use everywhere · c clone · v reveal token · x remove",
      ];
    }
    return [];
  }
  if (rowId.startsWith("cli:")) {
    const cli = data.backends.find((candidate) => candidate.cli === rowId.slice(4));
    if (cli === undefined) return [];
    return [
      cli.displayName,
      `Installed ${cli.installed ? "yes" : "no"}${cli.version === null ? "" : ` (${cli.version})`}`,
      `Auth: ${cli.auth.loggedIn ? "signed in" : "signed out"}${cli.auth.accountLabel === null ? "" : ` as ${cli.auth.accountLabel}`}`,
      `Uses: ${cli.activeSummary}`,
      cli.externalOverride === null ? "" : `External override: ${cli.externalOverride}`,
      "",
      ...cli.envConflicts.map((conflict) => `Environment ${conflict.name}: ${conflict.detail}`),
      "u use everywhere with the selected backend · i import from Switchboard",
    ].filter((line) => line !== "");
  }
  if (rowId.startsWith("pref:")) {
    const item = PREF_ITEMS.find((candidate) => candidate.key === rowId.slice(5));
    if (item === undefined) return [];
    const value = data.preferences[item.key];
    return [
      item.label,
      `Currently ${String(value)}.`,
      "",
      item.kind === "toggle"
        ? "Enter toggles it."
        : `Enter cycles: ${(item.choices ?? []).join(" → ")}.`,
    ];
  }
  if (rowId === "m:diagnostics") {
    const diagnostics = data.diagnostics;
    if (diagnostics === null) return ["Press r to load diagnostics."];
    return [
      "Diagnostics",
      `Up ${Math.round(diagnostics.uptimeSeconds)}s · memory ${Math.round(diagnostics.memoryRssBytes / 1048576)} MB`,
      `Database ${Math.round(diagnostics.dbSizeBytes / 1048576)} MB · ${grouped(diagnostics.eventCount)} events · ${grouped(diagnostics.usageRecordCount)} usage records`,
      "",
      "Active children:",
      ...(diagnostics.activeChildren.length === 0
        ? ["  none"]
        : diagnostics.activeChildren.map(
            (child) =>
              `  ${child.kind} ${child.label}${child.profileId === null ? "" : ` (${child.profileId})`}`,
          )),
      "",
      "k stop the first active child",
    ];
  }
  if (rowId === "m:reclaim") {
    const diagnostics = data.diagnostics;
    return [
      "Reclaim space",
      diagnostics === null
        ? "Press r to measure the database first."
        : `Database ${Math.round(diagnostics.dbSizeBytes / 1048576)} MB · ${Math.round(diagnostics.dbReclaimableBytes / 1048576)} MB reclaimable`,
      "",
      "d dry run · k reclaim now (prunes events older than 30 days)",
    ];
  }
  if (rowId === "x:pairing") {
    return [
      "Pair a device",
      `Phone access ${data.preferences.remote.enabled ? "on" : "off"} · host ${data.preferences.remote.host}:${data.preferences.remote.port}`,
      "",
      `Paired devices: ${data.devices.length}`,
      ...data.devices.map(
        (device) =>
          `  ${device.name} · last seen ${timeAgo(device.lastSeenAt, Date.now())}${device.permissions.filesystemWrite ? " · can edit files" : ""}`,
      ),
      "",
      "n create a pairing code · v revoke the selected device",
    ];
  }
  return [];
}

export function createSettingsScreen(host: ScreenHost): Screen {
  const dialogs = createDialogs(host, "settings");

  async function load(): Promise<SettingsData> {
    const [backends, preferences, devices] = await Promise.all([
      host.client.request("backends.list", {}),
      host.client.request("preferences.get", {}),
      host.client.request("devices.list", {}),
    ]);
    return {
      get providers() {
        return host.state().shell.providers;
      },
      backends: backends.clis,
      preferences,
      devices,
      diagnostics: null,
    };
  }

  const spec: ListScreenSpec<SettingsData> = {
    id: "settings",
    title: "Settings",
    help: "j/k select · Enter act · p probe · q quota · e enable · x remove · n pair · r refresh",

    load,

    sections(_host, data) {
      return [
        {
          title: `Providers (${data.providers.length})`,
          rows: data.providers.map((entry) => ({
            id: `p:${entry.profile.id}`,
            label: entry.profile.label,
            meta: `${entry.profile.kind} · ${entry.status?.models.length ?? 0} models`,
            badge: entry.profile.enabled ? undefined : "off",
            tone: entry.profile.enabled ? ("accent" as const) : ("muted" as const),
          })),
        },
        { title: "Coding tools and backends", rows: backendRows(data.backends) },
        {
          title: "Preferences",
          rows: PREF_ITEMS.map((item) => ({
            id: `pref:${String(item.key)}`,
            label: item.label,
            meta: String(data.preferences[item.key]),
            tone: "muted" as const,
          })),
        },
        {
          title: "Maintenance",
          rows: [
            {
              id: "m:diagnostics",
              label: "Diagnostics",
              meta: "memory, database, children",
              tone: "muted" as const,
            },
            {
              id: "m:reclaim",
              label: "Reclaim space",
              meta: "prune old events",
              tone: "muted" as const,
            },
          ],
        },
        {
          title: "Phone and devices",
          rows: [
            {
              id: "x:pairing",
              label: "Pair a device",
              meta: `${data.devices.length} paired`,
              tone: "muted" as const,
            },
            ...data.devices.map((device) => ({
              id: `d:${device.id}`,
              label: device.name,
              meta: `last seen ${timeAgo(device.lastSeenAt, Date.now())}`,
              tone: "muted" as const,
            })),
          ],
        },
      ];
    },

    detail(_host, data, rowId) {
      if (rowId?.startsWith("d:")) {
        const device = data.devices.find((candidate) => candidate.id === rowId.slice(2));
        if (device === undefined) return [];
        return [
          device.name,
          `Paired ${timeAgo(device.createdAt, Date.now())} · last seen ${timeAgo(device.lastSeenAt, Date.now())}`,
          `Can edit files: ${device.permissions.filesystemWrite ? "yes" : "no"}`,
          "",
          "w toggle file writes · v revoke",
        ];
      }
      return detail(data, rowId);
    },

    actions: [
      {
        key: "p",
        label: "Probe the provider",
        async run(screenHost, data, rowId) {
          const entry = data.providers.find((candidate) => `p:${candidate.profile.id}` === rowId);
          if (entry === undefined) {
            screenHost.toast("info", "Select a provider first.");
            return;
          }
          await screenHost.client.request("providers.probe", { profileId: entry.profile.id });
          screenHost.toast("success", `${entry.profile.label} probed.`);
          return "refresh";
        },
      },
      {
        key: "q",
        label: "Refresh quota",
        async run(screenHost, data, rowId) {
          const entry = data.providers.find((candidate) => `p:${candidate.profile.id}` === rowId);
          if (entry === undefined) return;
          await screenHost.client.request("providers.refreshQuota", {
            profileId: entry.profile.id,
          });
          screenHost.toast("success", "Quota refreshed.");
          return "refresh";
        },
      },
      {
        key: "e",
        label: "Enable or disable the provider",
        async run(screenHost, data, rowId) {
          const entry = data.providers.find((candidate) => `p:${candidate.profile.id}` === rowId);
          if (entry === undefined) return;
          await screenHost.client.request("providers.saveProfile", {
            profile: { ...entry.profile, enabled: !entry.profile.enabled },
          });
          screenHost.toast(
            "success",
            entry.profile.enabled ? "Provider disabled." : "Provider enabled.",
          );
          return "refresh";
        },
      },
      {
        key: "x",
        label: "Remove the provider or backend",
        async run(screenHost, data, rowId) {
          const backend = data.backends
            .flatMap((cli) => cli.backends)
            .find(({ id }) => rowId === `backend:${id}`);
          if (backend !== undefined) {
            dialogs.confirm({
              title: "Remove this backend?",
              body: `${backend.name}\n\nUriel forgets its address, its model and its token.`,
              label: "Remove",
              command: "remove",
              run: async () => {
                await screenHost.client.request("backends.remove", { id: backend.id });
                screenHost.toast("success", "Backend removed.");
                await screen.reload();
              },
            });
            return;
          }
          const profile = data.providers.find(
            (candidate) => rowId === `p:${candidate.profile.id}`,
          )?.profile;
          if (profile === undefined) {
            screenHost.toast("info", "Select a provider or a backend first.");
            return;
          }
          dialogs.confirm({
            title: "Remove this provider?",
            body: `${profile.label}\n\nUriel stops using this profile. Existing threads stay in your history.`,
            label: "Remove",
            command: "remove",
            run: async () => {
              await screenHost.client.request("providers.removeProfile", { profileId: profile.id });
              screenHost.toast("success", "Provider removed.");
              await screen.reload();
            },
          });
        },
      },
      {
        key: "t",
        label: "Test the backend",
        async run(screenHost, _data, rowId) {
          if (rowId?.startsWith("backend:") !== true) {
            screenHost.toast("info", "Select a backend first.");
            return;
          }
          const result = await screenHost.client.request("backends.test", {
            id: rowId.slice(8),
          });
          screenHost.toast(
            result.ok ? "success" : "danger",
            `${result.message} · ${Math.round(result.latencyMs)} ms`,
          );
        },
      },
      {
        key: "u",
        label: "Use everywhere",
        async run(screenHost, data, rowId) {
          if (rowId?.startsWith("backend:") !== true) {
            screenHost.toast("info", "Select a backend first.");
            return;
          }
          const cli = data.backends.find((candidate) =>
            candidate.backends.some((backend) => backend.id === rowId?.slice(8)),
          );
          if (cli === undefined) return;
          await screenHost.client.request("backends.useEverywhere", {
            cli: cli.cli,
            backendId: rowId.slice(8),
          });
          screenHost.toast("success", `${cli.displayName} now uses this backend everywhere.`);
          return "refresh";
        },
      },
      {
        key: "v",
        label: "Reveal token or revoke the device",
        async run(screenHost, data, rowId) {
          if (rowId?.startsWith("backend:")) {
            const result = await screenHost.client.request("backends.reveal", {
              id: rowId.slice(8),
            });
            screenHost.openModal({ kind: "notice", title: "Auth token", rows: [result.authToken] });
            return;
          }
          if (rowId?.startsWith("d:")) {
            const device = data.devices.find((candidate) => `d:${candidate.id}` === rowId);
            if (device === undefined) return;
            dialogs.confirm({
              title: "Revoke this device?",
              body: `${device.name}\n\nIt loses access immediately and needs a new pairing code to connect again.`,
              label: "Revoke",
              command: "revoke",
              run: async () => {
                await screenHost.client.request("devices.revoke", { deviceId: device.id });
                screenHost.toast("success", `${device.name} revoked.`);
                await screen.reload();
              },
            });
            return;
          }
          screenHost.toast("info", "Select a backend or a device first.");
          return;
        },
      },
      {
        key: "n",
        label: "Create a pairing code",
        async run(screenHost) {
          dialogs.ask({
            title: "Pair a device",
            command: "pair",
            about: "new",
            fields: PAIRING_FIELDS,
            refusal: "Not paired",
            later: "No pairing code, press n to try again",
            async send({ values }) {
              const code = await screenHost.client.request("devices.createPairingCode", {
                permissions: { filesystemWrite: mayEdit(values) },
              });
              screenHost.openModal(pairingNotice(code));
            },
          });
        },
      },
      {
        key: "w",
        label: "Toggle a device's file writes",
        async run(screenHost, data, rowId) {
          const device = data.devices.find((candidate) => `d:${candidate.id}` === rowId);
          if (device === undefined) return;
          await screenHost.client.request("devices.updatePermissions", {
            deviceId: device.id,
            permissions: { filesystemWrite: !device.permissions.filesystemWrite },
          });
          screenHost.toast("success", "Device permission updated.");
          return "refresh";
        },
      },
      {
        key: "i",
        label: "Import from Switchboard",
        async run(screenHost) {
          const result = await screenHost.client.request("backends.importSwitchboard", {});
          screenHost.toast("success", `${result.imported} imported, ${result.skipped} skipped.`);
          return "refresh";
        },
      },
      {
        key: "d",
        label: "Dry-run the reclaim",
        async run(screenHost) {
          const result = await screenHost.client.request("maintenance.reclaim", {
            dryRun: true,
            pruneEventsOlderThanDays: 30,
          });
          screenHost.toast(
            "info",
            `Dry run: ${result.prunedEvents} events, ${Math.round(result.reclaimedBytes / 1048576)} MB reclaimable.`,
          );
        },
      },
      {
        key: "k",
        label: "Reclaim now",
        async run(screenHost, data, rowId) {
          if (rowId === "m:diagnostics") {
            const child = data.diagnostics?.activeChildren[0];
            if (child === undefined) {
              screenHost.toast("info", "No active child to stop.");
              return;
            }
            await screenHost.client.request("maintenance.stopChild", {
              kind: child.kind,
              id: child.id,
            });
            screenHost.toast("success", `Stopped ${child.label}.`);
            return;
          }
          const result = await screenHost.client.request("maintenance.reclaim", {
            dryRun: false,
            pruneEventsOlderThanDays: 30,
          });
          screenHost.toast(
            "success",
            `Reclaimed ${Math.round(result.reclaimedBytes / 1048576)} MB (${result.prunedEvents} events).`,
          );
        },
      },
    ],

    async extra(screenHost, data, command, _key, rowId) {
      if (command.kind !== "open") return false;
      if (rowId === null) return false;
      if (rowId.startsWith("pref:")) {
        const item = PREF_ITEMS.find((candidate) => `pref:${String(candidate.key)}` === rowId);
        if (item === undefined) return false;
        const current = data.preferences[item.key];
        const next = nextPreferenceValue(item, current);
        await screenHost.client.request("preferences.update", {
          patch: { [item.key]: next },
        });
        screenHost.toast("success", `${item.label}: ${String(next)}.`);
        return "refresh";
      }
      if (rowId === "m:diagnostics") {
        const diagnostics = await screenHost.client.request("maintenance.diagnostics", {});
        screenHost.openModal({
          kind: "notice",
          title: "Diagnostics",
          rows: [
            `Up ${Math.round(diagnostics.uptimeSeconds)}s · memory ${Math.round(diagnostics.memoryRssBytes / 1048576)} MB`,
            `Database ${Math.round(diagnostics.dbSizeBytes / 1048576)} MB`,
            `${diagnostics.eventCount} events · ${diagnostics.usageRecordCount} usage records`,
            "",
            ...diagnostics.recentLogs.slice(-8).map((log) => `${log.t} ${log.level} ${log.msg}`),
          ],
        });
        return true;
      }
      return false;
    },
  };

  const screen = createListScreen(host, spec);
  return {
    ...screen,
    async enter() {
      await screen.enter();
      void load;
    },
    async submit(command, value, values) {
      await dialogs.submit(command, value, values);
    },
  };
}
