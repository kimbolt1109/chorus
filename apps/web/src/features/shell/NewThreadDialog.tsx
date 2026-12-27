import { useId, useState } from "react";
import {
  describeLightThread,
  type ModelSelection,
  type ShellSnapshot,
  type Thread,
} from "@chorus/core";

import { ModelPicker } from "@/features/models/ModelPicker";
import { navigate } from "@/features/routing/routes";
import { Voice } from "@/features/shell/Voice";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { modelDisplayName } from "@/features/thread/composerMenus";
import { Input } from "@/ui/controls/Input";
import { Select } from "@/ui/controls/Select";
import { Switch } from "@/ui/controls/Switch";
import { Icon } from "@/ui/icons/Icon";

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
  const [model, setModel] = useState<ModelSelection>();
  const [title, setTitle] = useState("");
  const [isolated, setIsolated] = useState(false);
  const [light, setLight] = useState(false);
  const modelLabelId = useId();
  const modelValueId = useId();

  const projects = shell?.projects ?? [];
  const scratch = worktreeSource === undefined && (projectId === null || projects.length === 0);
  const project = scratch
    ? undefined
    : worktreeSource === undefined
      ? (projects.find(({ id }) => id === projectId) ?? projects[0])
      : projects.find(({ id }) => id === worktreeSource.projectId);
  const allProviders = shell?.providers ?? [];
  const providers = allProviders.filter(({ profile }) => profile.enabled);
  const provider =
    [profileId, project?.defaultModel?.profileId, preferences.defaultProfileId].flatMap((id) =>
      providers.filter(({ profile }) => profile.id === id),
    )[0] ??
    providers.find(({ status }) => status?.installed && status.signedIn !== "no") ??
    providers[0];
  const defaultModel =
    project?.defaultModel?.profileId === provider?.profile.id ? project?.defaultModel : null;
  const selection = defaultModel?.model ?? provider?.status?.models[0]?.id ?? "";
  const modelName = model?.model ?? selection;
  const effort =
    model === undefined
      ? modelName === defaultModel?.model
        ? defaultModel.effort
        : undefined
      : model.effort;
  const modes = provider?.capabilities.permissionModes;
  const mode =
    [project?.defaultMode, preferences.defaultMode, "ask" as const].find(
      (candidate) => candidate !== undefined && modes?.includes(candidate),
    ) ?? modes?.[0];
  const lightMode = provider?.capabilities.lightThreads;

  return (
    <CreationDialog
      title="New thread"
      description={
        providers.length === 0
          ? "Turn on a tool in Settings, Providers to start a thread."
          : undefined
      }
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
            effort,
          },
          mode,
          title: title.trim() || undefined,
          ...(light && lightMode !== undefined ? { light } : {}),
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
          <div className="field">
            <span className="field__label" id={modelLabelId}>
              Model
            </span>
            <ModelPicker
              className="model-picker--block"
              providers={allProviders}
              customProfileId={provider?.profile.id}
              value={
                provider === undefined || modelName.trim() === ""
                  ? null
                  : { profileId: provider.profile.id, model: { model: modelName, effort } }
              }
              onSelect={(profileId, selected) => {
                setProfileId(profileId);
                setModel(selected);
              }}
              trigger={(triggerProps) => (
                <div className="select-wrap">
                  <button
                    {...triggerProps}
                    type="button"
                    className="select model-picker__field"
                    aria-labelledby={`${modelLabelId} ${modelValueId}`}
                  >
                    {provider !== undefined && <Voice profile={provider.profile} size={18} />}
                    <span id={modelValueId} className="truncate">
                      {modelName.trim() === ""
                        ? "Choose a model"
                        : modelDisplayName(provider, modelName)}
                    </span>
                    {effort !== undefined && (
                      <span className="model-picker__effort-tag">{effort}</span>
                    )}
                  </button>
                  <Icon name="chevron-down" size="sm" />
                </div>
              )}
            />
          </div>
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
          {lightMode !== undefined && (
            <Switch
              label="Light thread"
              description={describeLightThread(lightMode)}
              checked={light}
              onChange={setLight}
            />
          )}
        </>
      )}
    </CreationDialog>
  );
}
