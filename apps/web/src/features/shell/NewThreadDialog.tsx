import { useId, useState } from "react";
import type { ShellSnapshot } from "@chorus/core";

import { navigate } from "@/features/routing/routes";
import { useRpc } from "@/features/sync/useRpc";
import { Input } from "@/ui/controls/Input";
import { Select } from "@/ui/controls/Select";

import { CreationDialog } from "@/features/shell/creation/CreationDialog";

export function NewThreadDialog({
  shell,
  preferredProjectId,
  close,
}: {
  shell: ShellSnapshot | null;
  preferredProjectId?: string;
  close(): void;
}) {
  const { client } = useRpc();
  const [projectId, setProjectId] = useState(preferredProjectId);
  const [profileId, setProfileId] = useState<string>();
  const [model, setModel] = useState<string>();
  const [title, setTitle] = useState("");
  const modelsId = useId();

  const projects = shell?.projects ?? [];
  const project = projects.find(({ id }) => id === projectId) ?? projects[0];
  const providers = shell?.providers.filter(({ profile }) => profile.enabled) ?? [];
  const provider =
    providers.find(
      ({ profile }) => profile.id === (profileId ?? project?.defaultModel?.profileId),
    ) ?? providers[0];
  const defaultModel =
    project?.defaultModel?.profileId === provider?.profile.id ? project?.defaultModel : null;
  const selection = defaultModel?.model ?? provider?.status?.models[0]?.id ?? "";
  const modelName = model ?? selection;
  const modes = provider?.capabilities.permissionModes;
  const mode = project && modes?.includes(project.defaultMode) ? project.defaultMode : modes?.[0];

  return (
    <CreationDialog
      title="New thread"
      description={
        projects.length === 0
          ? "Add a project to start a thread."
          : providers.length === 0
            ? "Enable a provider to start a thread."
            : undefined
      }
      submitLabel="Create thread"
      pendingLabel="Creating thread…"
      canSubmit={Boolean(project && provider && modelName.trim() && mode)}
      create={() => {
        if (!project || !provider || !mode)
          return Promise.reject(new Error("Choose a project and provider."));
        return client.call("threads.create", {
          projectId: project.id,
          profileId: provider.profile.id,
          model: {
            model: modelName.trim(),
            effort: modelName.trim() === defaultModel?.model ? defaultModel.effort : undefined,
          },
          mode,
          title: title.trim() || undefined,
          worktree: null,
        });
      }}
      onCreated={(thread) => navigate("/t/" + encodeURIComponent(thread.id))}
      close={close}
    >
      {projects.length > 0 && providers.length > 0 && (
        <>
          <Select
            label="Project"
            value={project?.id ?? ""}
            onChange={(event) => {
              setProjectId(event.target.value);
              setProfileId(undefined);
              setModel(undefined);
            }}
          >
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
        </>
      )}
    </CreationDialog>
  );
}
