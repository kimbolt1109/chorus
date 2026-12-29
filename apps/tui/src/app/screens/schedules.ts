import {
  PERMISSION_MODE_ORDER,
  type AutomationSnapshot,
  type ScheduleDelivery,
  type ScheduledTask,
} from "@chorus/core";

import { chooseDefaultProvider } from "@/app/launch.js";

import { createDialogs } from "./dialogs.js";
import { createListScreen, type ListScreenSpec } from "./listScreen.js";
import { projectName, shortModel, timeAgo, timeUntil } from "./format.js";
import type { AutomationStore } from "./automationStore.js";
import type { Screen, ScreenHost } from "./types.js";

interface ScheduleData {
  readonly snapshot: AutomationSnapshot | null;
}

function specLabel(task: ScheduledTask): string {
  const schedule = task.schedule;
  if (schedule.kind === "interval") return `every ${schedule.everyMinutes}m`;
  if (schedule.kind === "daily") return `daily ${schedule.time}`;
  return "webhook";
}

function scheduleFor(when: string) {
  return when.startsWith("every ")
    ? { kind: "interval" as const, everyMinutes: Number(when.replace(/\D/g, "")) || 60 }
    : { kind: "daily" as const, time: when.replace("daily ", "") };
}

function detail(
  task: ScheduledTask,
  deliveries: readonly ScheduleDelivery[],
  projects: readonly { id: string; name: string }[],
): string[] {
  return [
    task.name,
    `Enabled ${task.enabled ? "yes" : "no"} · ${specLabel(task)} · ${task.destination}`,
    `Project ${projectName(projects, task.projectId)} · ${shortModel(task.modelRef)} · mode ${task.mode}${task.light === true ? " · light threads" : ""}`,
    `Last run ${timeAgo(task.lastRunAt, Date.now())} · next ${timeUntil(task.nextRunAt, Date.now())}`,
    "",
    "Prompt:",
    ...task.prompt.split("\n").slice(0, 8),
    "",
    `Deliveries${deliveries.length === 0 ? "" : ` (${deliveries.length})`}:`,
    ...deliveries
      .slice(0, 8)
      .map(
        (delivery) =>
          `  ${timeAgo(delivery.at, Date.now())} · ${delivery.status}${delivery.note === null ? "" : ` · ${delivery.note}`}`,
      ),
    "",
    "r run now · t enable/disable · x delete · n new schedule",
  ];
}

export function createSchedulesScreen(host: ScreenHost, store: AutomationStore): Screen {
  const dialogs = createDialogs(host, "schedules");

  const spec: ListScreenSpec<ScheduleData> = {
    id: "schedules",
    title: "Scheduled tasks",
    help: "j/k select · r run now · t toggle · x delete · n new",

    async load() {
      store.ensure();
      return {
        get snapshot() {
          return store.snapshot();
        },
      };
    },

    sections(_host, data) {
      const snapshot = data.snapshot;
      if (snapshot === null) return [];
      return [
        {
          title: `Scheduled tasks (${snapshot.schedules.length})`,
          rows: snapshot.schedules.map((task) => ({
            id: task.id,
            label: task.name,
            meta: `${specLabel(task)} · ${timeUntil(task.nextRunAt, Date.now())}`,
            badge: task.enabled ? undefined : "off",
            tone: task.enabled ? "accent" : "muted",
          })),
        },
      ];
    },

    detail(screenHost, data, taskId) {
      const snapshot = data.snapshot;
      if (snapshot === null) return ["Loading scheduled tasks…"];
      const task = snapshot.schedules.find((candidate) => candidate.id === taskId);
      if (task === undefined) {
        return ["No scheduled tasks yet.", "", "Press n to create one."];
      }
      const deliveries = snapshot.deliveries.filter((delivery) => delivery.taskId === task.id);
      return detail(task, deliveries, screenHost.state().shell.projects);
    },

    actions: [
      {
        key: "r",
        label: "Run now",
        async run(screenHost, data, taskId) {
          if (taskId === null || data.snapshot === null) return;
          if (!data.snapshot.schedules.some((task) => task.id === taskId)) return;
          await screenHost.client.request("schedules.runNow", { taskId });
          screenHost.toast("success", "Delivered now.");
        },
      },
      {
        key: "t",
        label: "Enable or disable",
        async run(screenHost, data, taskId) {
          const task = data.snapshot?.schedules.find((candidate) => candidate.id === taskId);
          if (task === undefined) return;
          await screenHost.client.request("schedules.save", {
            task: { ...task, enabled: !task.enabled, schedule: task.schedule },
          });
          screenHost.toast("success", task.enabled ? "Disabled." : "Enabled.");
        },
      },
      {
        key: "x",
        label: "Delete",
        async run(screenHost, data, taskId) {
          const task = data.snapshot?.schedules.find((candidate) => candidate.id === taskId);
          if (task === undefined) return;
          dialogs.confirm({
            title: "Delete this scheduled task?",
            body: `${task.name}\n\nIts delivery log is removed too. New runs stop immediately.`,
            label: "Delete",
            command: "delete",
            run: async () => {
              await screenHost.client.request("schedules.delete", { taskId: task.id });
              screenHost.toast("success", "Deleted.");
            },
          });
        },
      },
      {
        key: "n",
        label: "New schedule",
        async run(screenHost) {
          const { shell, preferredProfileId } = screenHost.state();
          const [project] = shell.projects;
          if (project === undefined) {
            screenHost.toast("danger", "Add a project first.");
            return;
          }
          const entry = chooseDefaultProvider(shell.providers, preferredProfileId, null);
          const model = entry?.status?.models[0]?.id;
          if (entry === undefined || model === undefined) {
            screenHost.toast("danger", "No provider reports a model yet.");
            return;
          }
          const profileId = entry.profile.id;
          const modes = entry.capabilities.permissionModes;
          const mode = modes.includes("ask")
            ? "ask"
            : (PERMISSION_MODE_ORDER.find((candidate) => modes.includes(candidate)) ?? "ask");
          dialogs.ask({
            title: "New scheduled task",
            command: `create:${project.id}:${profileId}:${model}`,
            about: "new",
            fields: [
              { key: "name", label: "Name", kind: "text", hint: "what this schedule is for" },
              { key: "prompt", label: "Prompt", kind: "text", hint: "sent to a new thread" },
              {
                key: "when",
                label: "When",
                kind: "choice",
                choices: ["daily 09:00", "daily 18:00", "every 60m"],
                value: "daily 09:00",
              },
            ],
            refusal: "Not created",
            later: "Schedule not created, press n to try again",
            async send({ values }) {
              await screenHost.client.request("schedules.save", {
                task: {
                  name: values.name?.trim() || "Scheduled task",
                  projectId: project.id,
                  prompt:
                    values.prompt?.trim() || "Check the project and report anything that needs me.",
                  modelRef: { profileId, model },
                  mode,
                  schedule: scheduleFor(values.when ?? "daily 09:00"),
                  destination: "new_thread",
                  enabled: true,
                },
              });
              screenHost.toast("success", "Schedule created.");
            },
          });
        },
      },
    ],
  };

  const screen = createListScreen(host, spec);
  return {
    ...screen,
    async enter() {
      store.ensure();
      await screen.enter();
    },
    async submit(command, value, values) {
      await dialogs.submit(command, value, values);
    },
  };
}
