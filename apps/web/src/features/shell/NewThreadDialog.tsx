import { useId, useState } from "react";
import type { ShellSnapshot, Thread } from "@chorus/core";

import { navigate } from "@/features/routing/routes";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { Input } from "@/ui/controls/Input";
import { Select } from "@/ui/controls/Select";
import { Switch } from "@/ui/controls/Switch";

import { CreationDialog } from "@/features/shell/creation/CreationDialog";

export function NewThreadDialog({
  shell,
  preferredProjectId,
  worktreeSource,
  startScratch,
  close,
}: {
  shell: ShellSnapshot | null;
  preferredProjectId?: string;
  worktreeSource?: Thread;
  startScratch?: boolean;
  close(): void;
}) {
  const { client } = useRpc();
  const { preferences } = usePreferences();
  const [projectId, setProjectId] = useState<string | null | undefined>(
    startScratch === true ? null : preferredProjectId,
  );
  const [profileId, setProfileId] = useState<string>();
  const [model, setModel] = useState<string>();
  const [title, setTitle] = useState("");
  const [isolated, setIsolated] = useState(false);
  const modelsId = useId();

  const projects = shell?.projects ?? [];
  const scratch = worktreeSource === undefined && (projectId === null || projects.length === 0);
  const project = scratch
    ? undefined
    : worktreeSource === undefined
      ? (projects.find(({ id }) => id === projectId) ?? projects[0])
      : projects.find(({ id }) => id === worktreeSource.projectId);
  const providers = shell?.providers.filter(({ profile }) => profile.enabled) ?? [];
  const provider =
    [profileId, project?.defaultModel?.profileId, preferences.defaultProfileId].flatMap((id) =>
      providers.filter(({ profile }) => profile.id === id),
    )[0] ??
    providers.find(({ status }) => status?.installed && status.signedIn !== "no") ??
    providers[0];
  const defaultModel =
    project?.defaultModel?.profileId === provider?.profile.id ? project?.defaultModel : null;
  const selection = defaultModel?.model ?? provider?.status?.models[0]?.id ?? "";
  const modelName = model ?? selection;
  const modes = provider?.capabilities.permissionModes;
  const mode =
    [project?.defaultMode, preferences.defaultMode, "ask" as const].find(
      (candidate) => candidate !== undefined && modes?.includes(candidate),
    ) ?? modes?.[0];

  return (
    <CreationDialog
      title="New thread"
      description={providers.length === 0 ? "Enable a provider to start a thread." : undefined}
      submitLabel="Create thread"
      pendingLabel="Creating thread…"
      canSubmit={Boolean((scratch || project) && provider && modelName.trim() && mode)}
      create={() => {
        if (!provider || !mode) {
          return Promise.reject(new Error("Choose a provider and a permission mode."));
        }
        const thread = {
          profileId: provider.profile.id,
          model: {
            model: modelName.trim(),
            effort: modelName.trim() === defaultModel?.model ? defaultModel.effort : undefined,
          },
          mode,
          title: title.trim() || undefined,
        };
        if (scratch) {
          return client.call("threads.create", { ...thread, projectId: null, worktree: null });
        }
        if (project === undefined) {
          return Promise.reject(new Error("Choose a project."));
        }
        return client.call("threads.create", {
          ...thread,
          projectId: project.id,
          worktree:
            worktreeSource === undefined
              ? isolated
                ? {}
                : null
              : { reuseFromThreadId: worktreeSource.id },
        });
      }}
      onCreated={(created) => navigate("/t/" + encodeURIComponent(created.id))}
      close={close}
    >
      {providers.length > 0 && (
        <>
          <Select
            label="Project"
            value={scratch ? "" : (project?.id ?? "")}
            disabled={worktreeSource !== undefined}
            onChange={(event) => {
              setProjectId(event.target.value === "" ? null : event.target.value);
              setProfileId(undefined);
              setModel(undefined);
            }}
          >
            <option value="">Scratch (no project)</option>
            {projects.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
          <Select
            label="Provider"
            value={provider?.profile.id ?? ""}
            onChange={(event) => {
              setProfileId(event.target.value);
              setModel(undefined);
            }}
          >
            {providers.map(({ profile }) => (
              <option key={profile.id} value={profile.id}>
                {profile.label}
              </option>
            ))}
          </Select>
          <Input
            label="Model"
            value={modelName}
            required
            mono
            list={modelsId}
            onChange={(event) => setModel(event.target.value)}
          />
          <datalist id={modelsId}>
            {provider?.status?.models.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </datalist>
          <Input
            label="Title"
            placeholder="Optional"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          {worktreeSource !== undefined ? (
            <Input
              label="Shared worktree"
              value={worktreeSource.worktree?.branch ?? ""}
              readOnly
              mono
            />
          ) : scratch ? null : (
            <Switch
              label="Use a separate worktree"
              description="Start from the current commit on a new Git branch."
              checked={isolated}
              onChange={setIsolated}
            />
          )}
        </>
      )}
    </CreationDialog>
  );
}
