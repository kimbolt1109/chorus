import {
  describeLightThread,
  type PermissionMode,
  type Project,
  type ProviderEntry,
  type ScheduleSpec,
  type ScheduledTask,
} from "@chorus/core";
import { useState } from "react";

import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Select } from "@/ui/controls/Select";
import { Switch } from "@/ui/controls/Switch";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

import { agentOn, modeChoices, newWebhookToken, startingAgent } from "./automationModel";

type Notify = ReturnType<typeof useToast>;

export function ScheduleEditorDialog({
  task,
  projects,
  providers,
  client,
  toast,
  close,
}: {
  task: ScheduledTask | null;
  projects: readonly Project[];
  providers: readonly ProviderEntry[];
  client: RpcClient;
  toast: Notify;
  close(): void;
}) {
  const start = task ?? startingAgent(providers);
  const [name, setName] = useState(task?.name ?? "");
  const [projectId, setProjectId] = useState(task?.projectId ?? projects[0]?.id ?? "");
  const [prompt, setPrompt] = useState(task?.prompt ?? "");
  const [profileId, setProfileId] = useState(start.modelRef.profileId);
  const [modelId, setModelId] = useState(start.modelRef.model);
  const [mode, setMode] = useState<PermissionMode>(start.mode);
  const [schedule, setSchedule] = useState<ScheduleSpec>(
    task?.schedule ?? { kind: "interval", everyMinutes: 60 },
  );
  const [destination, setDestination] = useState<ScheduledTask["destination"]>(
    task?.destination ?? "new_thread",
  );
  const [targetThreadId, setTargetThreadId] = useState(task?.targetThreadId ?? "");
  const [light, setLight] = useState(task?.light ?? false);
  const [enabled, setEnabled] = useState(task?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lightMode = providers.find((entry) => entry.profile.id === profileId)?.capabilities
    .lightThreads;

  async function save(): Promise<void> {
    const trimmed = name.trim();
    if (trimmed === "") {
      setError("Give the scheduled task a name.");
      return;
    }
    if (projectId === "") {
      setError("Choose a project.");
      return;
    }
    if (prompt.trim() === "") {
      setError("Write the prompt the run should send.");
      return;
    }
    if (profileId === "") {
      setError("Choose a provider.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await client.call("schedules.save", {
        task: {
          ...(task === null ? {} : { id: task.id }),
          name: trimmed,
          projectId,
          prompt: prompt.trim(),
          modelRef: { profileId, model: modelId.trim() || "default" },
          mode,
          schedule,
          destination,
          targetThreadId: destination === "new_thread" ? null : targetThreadId.trim() || null,
          light,
          enabled,
        },
      });
      toast({
        kind: "success",
        title: task === null ? "Scheduled task created" : "Scheduled task saved",
        message: saved.name,
      });
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the scheduled task.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={task === null ? "New scheduled task" : "Edit scheduled task"}
      description="The prompt runs in a new thread, in a thread you choose, or in a fresh session."
      className="dialog automation-editor"
      onDismiss={close}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} loading={busy}>
            Save scheduled task
          </Button>
        </>
      }
    >
      {error !== null && (
        <div className="notice notice--danger" role="alert">
          <p>{error}</p>
        </div>
      )}
      <div className="automation-form-row">
        <Input label="Name" value={name} onChange={(event) => setName(event.target.value)} />
        <Select
          label="Project"
          value={projectId}
          onChange={(event) => setProjectId(event.target.value)}
        >
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </Select>
      </div>
      <label className="field">
        <span className="field__label">Prompt</span>
        <textarea
          className="input"
          rows={4}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          aria-label="Prompt"
        />
      </label>
      <div className="automation-form-row">
        <Select
          label="Provider"
          value={profileId}
          onChange={(event) => {
            const moved = agentOn(event.target.value, mode, providers);
            setProfileId(moved.modelRef.profileId);
            setModelId(moved.modelRef.model);
            setMode(moved.mode);
          }}
        >
          {providers
            .filter((entry) => entry.profile.enabled)
            .map((entry) => (
              <option key={entry.profile.id} value={entry.profile.id}>
                {entry.profile.label}
              </option>
            ))}
        </Select>
        <Input
          label="Model"
          value={modelId}
          mono
          onChange={(event) => setModelId(event.target.value)}
        />
        <Select
          label="Mode"
          value={mode}
          onChange={(event) => setMode(event.target.value as PermissionMode)}
        >
          {modeChoices(profileId, mode, providers).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </Select>
      </div>

      <div className="automation-form-row">
        <Select
          label="Schedule"
          value={schedule.kind}
          onChange={(event) => {
            const kind = event.target.value as ScheduleSpec["kind"];
            if (kind === schedule.kind) return;
            setSchedule(
              kind === "interval"
                ? { kind: "interval", everyMinutes: 60 }
                : kind === "daily"
                  ? { kind: "daily", time: "09:00" }
                  : {
                      kind: "webhook",
                      token: newWebhookToken(),
                      hmacSecret: null,
                      coalesceSeconds: 120,
                      duplicateKeyHeader: null,
                    },
            );
          }}
        >
          <option value="interval">Interval</option>
          <option value="daily">Daily</option>
          <option value="webhook">Webhook</option>
        </Select>
        {schedule.kind === "interval" && (
          <Input
            label="Every (minutes)"
            type="number"
            min={1}
            max={10_080}
            value={schedule.everyMinutes}
            onChange={(event) =>
              setSchedule({ ...schedule, everyMinutes: Number(event.target.value) || 1 })
            }
          />
        )}
        {schedule.kind === "daily" && (
          <Input
            label="Time (HH:MM)"
            type="time"
            value={schedule.time}
            onChange={(event) => setSchedule({ ...schedule, time: event.target.value })}
          />
        )}
        {schedule.kind === "webhook" && (
          <Input
            label="Webhook token"
            value={schedule.token}
            mono
            readOnly
            onChange={() => undefined}
          />
        )}
      </div>

      {schedule.kind === "webhook" && (
        <div className="automation-form-row">
          <Input
            label="HMAC secret (optional)"
            type="password"
            value={schedule.hmacSecret ?? ""}
            onChange={(event) =>
              setSchedule({
                ...schedule,
                hmacSecret: event.target.value === "" ? null : event.target.value,
              })
            }
          />
          <Input
            label="Coalesce window (seconds)"
            type="number"
            min={0}
            max={3600}
            value={schedule.coalesceSeconds}
            onChange={(event) =>
              setSchedule({
                ...schedule,
                coalesceSeconds: Math.min(3600, Math.max(0, Number(event.target.value) || 0)),
              })
            }
          />
          <Input
            label="Duplicate key header (optional)"
            value={schedule.duplicateKeyHeader ?? ""}
            mono
            placeholder="e.g. x-github-delivery"
            onChange={(event) =>
              setSchedule({
                ...schedule,
                duplicateKeyHeader:
                  event.target.value.trim() === "" ? null : event.target.value.trim(),
              })
            }
          />
        </div>
      )}

      <div className="automation-form-row">
        <Select
          label="Destination"
          value={destination}
          onChange={(event) => setDestination(event.target.value as ScheduledTask["destination"])}
        >
          <option value="new_thread">New thread</option>
          <option value="continue_thread">Continue thread</option>
          <option value="fresh_session">Fresh session</option>
        </Select>
        {destination !== "new_thread" && (
          <Input
            label="Thread id"
            value={targetThreadId}
            mono
            placeholder="Created on first run when empty"
            onChange={(event) => setTargetThreadId(event.target.value)}
          />
        )}
      </div>
      {lightMode !== undefined && (
        <Switch
          checked={light}
          label="Light threads"
          description={"For the threads this task starts. " + describeLightThread(lightMode)}
          onChange={setLight}
        />
      )}
      <Switch
        checked={enabled}
        label="Enabled"
        description="Disabled tasks keep their delivery log but do not run."
        onChange={setEnabled}
      />
    </Dialog>
  );
}
