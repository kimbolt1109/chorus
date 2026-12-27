import type { Timer, TimerTarget } from "@chorus/core";

import { createDialogs } from "./dialogs.js";
import { createListScreen, type ListScreenSpec } from "./listScreen.js";
import { timeAgo, timeUntil } from "./format.js";
import type { Screen, ScreenHost } from "./types.js";

interface TimerData {
  readonly timers: readonly Timer[];
  readonly targets: readonly TimerTarget[];
}

function targetLabel(targets: readonly TimerTarget[], handle: string): string {
  return targets.find((target) => target.handle === handle)?.title ?? handle;
}

function detail(data: TimerData, timerId: string | null): string[] {
  const timer = data.timers.find((candidate) => candidate.id === timerId);
  if (timer === undefined) {
    return [
      "No timers yet.",
      "",
      "Press n to send a message later to a thread, a team run, or a terminal.",
      "",
      `Targets available: ${data.targets.length}`,
    ];
  }
  return [
    timer.message,
    "",
    `State ${timer.state} · fires ${timeUntil(timer.fireAt, Date.now())}`,
    `Trigger: ${timer.trigger.type}${timer.trigger.type === "at" ? ` ${timer.trigger.time}` : timer.trigger.type === "in" ? ` ${Math.round(timer.trigger.delayMs / 60000)}m` : ""}`,
    `Targets: ${timer.targets.map((handle) => targetLabel(data.targets, handle)).join(", ")}`,
    timer.createdAt === "" ? "" : `Created ${timeAgo(timer.createdAt, Date.now())}`,
    timer.error === null ? "" : `Error: ${timer.error}`,
    "",
    `Deliveries${timer.deliveries.length === 0 ? "" : ` (${timer.deliveries.length})`}:`,
    ...timer.deliveries
      .slice(0, 6)
      .map((delivery) => `  ${delivery.status} · ${delivery.error ?? "ok"}`),
    "",
    "c cancel · r retry · s send now · x cancel all",
  ].filter((line) => line !== "");
}

export function createTimersScreen(host: ScreenHost): Screen {
  let selectedId: string | null = null;
  const dialogs = createDialogs(host);

  async function load(): Promise<TimerData> {
    const [list, targets] = await Promise.all([
      host.client.request("timers.list", {}),
      host.client.request("timers.targets", {}),
    ]);
    return { timers: list.timers, targets: targets.targets };
  }

  const spec: ListScreenSpec<TimerData> = {
    id: "timers",
    title: "Timers",
    help: "j/k select · n new · c cancel · r retry · s send now · x cancel all",

    load,

    sections(_host, data) {
      const upcoming = data.timers.filter((timer) => timer.state === "scheduled");
      const needsLook = data.timers.filter(
        (timer) => timer.state === "failed" || timer.state === "partial",
      );
      const history = data.timers.filter(
        (timer) => timer.state === "sent" || timer.state === "cancelled",
      );
      const row = (timer: Timer) => ({
        id: timer.id,
        label: timer.message.split("\n")[0]?.slice(0, 60) ?? timer.message,
        meta: `${timeUntil(timer.fireAt, Date.now())} · ${timer.targets.length} target(s)`,
        badge: timer.state,
        tone:
          timer.state === "failed"
            ? ("danger" as const)
            : timer.state === "partial"
              ? ("warn" as const)
              : timer.state === "sent"
                ? ("ok" as const)
                : ("accent" as const),
      });
      return [
        { title: `Upcoming (${upcoming.length})`, rows: upcoming.map(row) },
        { title: `Needs a look (${needsLook.length})`, rows: needsLook.map(row) },
        { title: `History (${history.length})`, rows: history.slice(0, 15).map(row) },
      ];
    },

    detail(_host, data, timerId) {
      selectedId = timerId;
      return detail(data, timerId);
    },

    actions: [
      {
        key: "n",
        label: "New timer",
        async run(screenHost, data) {
          if (data.targets.length === 0) {
            screenHost.toast("danger", "No timer target is available.");
            return;
          }
          screenHost.form(
            "New timer",
            [
              {
                key: "message",
                label: "Message",
                kind: "text",
                hint: "what to send when it fires",
              },
              {
                key: "minutes",
                label: "After (min)",
                kind: "text",
                value: "30",
                hint: "1 to 10080",
              },
              {
                key: "target",
                label: "Target",
                kind: "choice",
                choices: data.targets.slice(0, 12).map((target) => target.title),
                value: data.targets[0]?.title ?? "",
              },
            ],
            "create",
          );
        },
      },
      {
        key: "c",
        label: "Cancel",
        async run(screenHost, data) {
          const timer = data.timers.find((candidate) => candidate.id === selectedId);
          if (timer === undefined) return;
          dialogs.confirm({
            title: "Cancel this timer?",
            body: `${timer.message}\n\nThe message is not sent.`,
            label: "Cancel the timer",
            command: "cancel",
            run: async () => {
              await screenHost.client.request("timers.cancel", { id: timer.id });
              screenHost.toast("success", "Timer cancelled.");
              await screen.reload();
            },
          });
        },
      },
      {
        key: "r",
        label: "Retry",
        async run(screenHost, data) {
          const timer = data.timers.find((candidate) => candidate.id === selectedId);
          if (timer === undefined) return;
          await screenHost.client.request("timers.retry", { id: timer.id });
          screenHost.toast("success", "Timer retried.");
          return "refresh";
        },
      },
      {
        key: "s",
        label: "Send now",
        async run(screenHost, data) {
          const timer = data.timers.find((candidate) => candidate.id === selectedId);
          if (timer === undefined) return;
          await screenHost.client.request("timers.sendNow", {
            message: timer.message,
            targets: timer.targets,
          });
          screenHost.toast("success", "Sent now.");
          return "refresh";
        },
      },
      {
        key: "x",
        label: "Cancel all timers",
        async run(screenHost) {
          dialogs.confirm({
            title: "Cancel every scheduled timer?",
            body: "Timers already sent stay in the history.",
            label: "Cancel all",
            command: "cancelAll",
            run: async () => {
              const { cancelled } = await screenHost.client.request("timers.cancelAll", {});
              screenHost.toast("success", `${cancelled} timer(s) cancelled.`);
              await screen.reload();
            },
          });
        },
      },
    ],
  };

  const screen = createListScreen(host, spec);
  return {
    ...screen,
    async submit(command, value, values) {
      if (await dialogs.submit(command)) return;
      if (command === "create") {
        const message = values?.message?.trim() ?? value.trim();
        const minutes = Number(values?.minutes ?? "30");
        const title = values?.target ?? "";
        if (message === "") {
          host.toast("danger", "A timer needs a message.");
          return;
        }
        if (!Number.isFinite(minutes) || minutes < 1) {
          host.toast("danger", "Give the timer a delay in minutes.");
          return;
        }
        const data = await load();
        const target =
          data.targets.find((candidate) => candidate.title === title) ?? data.targets[0];
        if (target === undefined) {
          host.toast("danger", "No target is available.");
          return;
        }
        await host.client.request("timers.create", {
          message,
          targets: [target.handle],
          trigger: { type: "in", delayMs: Math.round(minutes * 60_000) },
        });
        host.toast("success", `Timer set for ${minutes} minute(s).`);
      }
    },
  };
}
