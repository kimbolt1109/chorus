import type { MaintenanceDiagnostics, ReclaimResult } from "@chorus/core";

import type { PanelRow } from "@/views/panel.js";
import type { Dialogs } from "./dialogs.js";
import { grouped } from "./format.js";
import type { ListAction } from "./listScreen.js";
import type { ScreenHost } from "./types.js";

const DIAGNOSTICS_ROW = "m:diagnostics";
const RECLAIM_ROW = "m:reclaim";

const PRUNE_EVENTS_AFTER_DAYS = 30;

export const MAINTENANCE_ROWS: readonly PanelRow[] = [
  {
    id: DIAGNOSTICS_ROW,
    label: "Diagnostics",
    meta: "memory, database, children",
    tone: "muted",
  },
  { id: RECLAIM_ROW, label: "Reclaim space", meta: "prune old events", tone: "muted" },
];

export interface Maintenance {
  /** What the selected row says, or null when it is no maintenance row. */
  detail(rowId: string): readonly string[] | null;
  /** Enter on a row. False when it is no maintenance row. */
  open(rowId: string): Promise<boolean>;
  readonly actions: readonly ListAction<unknown>[];
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1_048_576)} MB`;
}

/** What a dry run would delete. */
function whatGoes(found: ReclaimResult): string {
  const uploads = found.unusedAttachments ?? 0;
  const rows = `${grouped(found.prunedEvents)} events and ${grouped(found.prunedUsageRecords)} usage rows`;
  if (uploads === 0) return rows;
  const files = `${grouped(uploads)} unused ${uploads === 1 ? "upload" : "uploads"}`;
  return `${rows}, and ${files} (${megabytes(found.unusedAttachmentBytes ?? 0)})`;
}

function headline(diagnostics: MaintenanceDiagnostics): readonly string[] {
  const { uptimeSeconds, memoryRssBytes, dbSizeBytes, eventCount, usageRecordCount } = diagnostics;
  return [
    `Up ${Math.round(uptimeSeconds)}s · memory ${megabytes(memoryRssBytes)}`,
    `Database ${megabytes(dbSizeBytes)} · ${grouped(eventCount)} events · ${grouped(usageRecordCount)} usage records`,
  ];
}

/** The maintenance rows of the settings: the server's diagnostics, and freeing disk space. */
export function createMaintenance(host: ScreenHost, dialogs: Dialogs): Maintenance {
  let diagnostics: MaintenanceDiagnostics | null = null;

  async function measure(): Promise<MaintenanceDiagnostics> {
    diagnostics = await host.client.request("maintenance.diagnostics", {});
    return diagnostics;
  }

  function reclaim(dryRun: boolean): Promise<ReclaimResult> {
    return host.client.request("maintenance.reclaim", {
      dryRun,
      pruneEventsOlderThanDays: PRUNE_EVENTS_AFTER_DAYS,
    });
  }

  return {
    detail(rowId) {
      if (rowId === DIAGNOSTICS_ROW) {
        const stop = "s stop the first active child";
        if (diagnostics === null) return ["Press Enter to load diagnostics.", "", stop];
        const { activeChildren } = diagnostics;
        return [
          "Diagnostics",
          ...headline(diagnostics),
          "",
          "Active children:",
          ...(activeChildren.length === 0
            ? ["  none"]
            : activeChildren.map(
                ({ kind, label, profileId }) =>
                  `  ${kind} ${label}${profileId === null ? "" : ` (${profileId})`}`,
              )),
          "",
          `Enter load again · ${stop}`,
        ];
      }
      if (rowId === RECLAIM_ROW) {
        return [
          "Reclaim space",
          diagnostics === null
            ? "Press Enter to measure the database."
            : `Database ${megabytes(diagnostics.dbSizeBytes)} · ${megabytes(diagnostics.dbReclaimableBytes)} reclaimable`,
          "",
          `d dry run · f reclaim now (prunes events older than ${PRUNE_EVENTS_AFTER_DAYS} days)`,
        ];
      }
      return null;
    },

    async open(rowId) {
      if (rowId !== DIAGNOSTICS_ROW && rowId !== RECLAIM_ROW) return false;
      const measured = await measure();
      if (rowId === DIAGNOSTICS_ROW) {
        const rows = [
          ...headline(measured),
          "",
          ...measured.recentLogs.slice(-8).map((log) => `${log.t} ${log.level} ${log.msg}`),
        ];
        dialogs.tell(
          { kind: "notice", title: "Diagnostics", rows },
          {
            kind: "info",
            text: "Diagnostics are ready: press Enter on them in Settings again.",
          },
        );
      }
      return true;
    },

    actions: [
      {
        key: "d",
        label: "Dry-run the reclaim",
        async run() {
          const found = await reclaim(true);
          host.toast(
            "info",
            `Dry run: ${whatGoes(found)}, ${megabytes(found.reclaimedBytes)} reclaimable.`,
          );
        },
      },
      {
        key: "f",
        label: "Reclaim now",
        async run(_host, _data, rowId) {
          if (rowId !== RECLAIM_ROW) {
            host.toast("info", "Select Reclaim space first.");
            return;
          }
          const found = await reclaim(true);
          dialogs.confirm({
            title: "Reclaim space?",
            body: `${whatGoes(found)} are deleted.\n\nYour chats stay. This cannot be undone.`,
            label: "Delete and reclaim",
            command: "reclaim",
            later: "Nothing deleted yet: press f on Reclaim space in Settings again.",
            run: async () => {
              const freed = await reclaim(false);
              host.toast(
                "success",
                `Freed ${megabytes(freed.reclaimedBytes)}. The database is now ${megabytes(freed.afterBytes)}.`,
              );
              await measure();
            },
          });
        },
      },
      {
        key: "s",
        label: "Stop the first active child",
        async run(_host, _data, rowId) {
          if (rowId !== DIAGNOSTICS_ROW) {
            host.toast("info", "Select Diagnostics first.");
            return;
          }
          const child = (await measure()).activeChildren[0];
          if (child === undefined) {
            host.toast("info", "No active child to stop.");
            return;
          }
          dialogs.confirm({
            title: child.kind === "thread" ? "Stop this thread?" : "Close this terminal?",
            body: `${child.label}\n\nWhat it is doing now is interrupted.`,
            label: "Stop it",
            command: "stopChild",
            later: `${child.label} still runs: press s on Diagnostics in Settings again.`,
            run: async () => {
              await host.client.request("maintenance.stopChild", {
                kind: child.kind,
                id: child.id,
              });
              host.toast("success", `Stopped ${child.label}.`);
              await measure();
            },
          });
        },
      },
    ],
  };
}
