import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { ShellSnapshot } from "@chorus/core";

import { navigate } from "@/features/routing/routes";
import { useConnectionState } from "@/features/sync/useConnectionState";
import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Kbd } from "@/ui/controls/Kbd";
import { Select } from "@/ui/controls/Select";
import { Dialog } from "@/ui/overlays/Dialog";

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
  const connection = useConnectionState();
  const [projectId, setProjectId] = useState(preferredProjectId);
  const [profileId, setProfileId] = useState<string>();
  const [model, setModel] = useState<string>();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const active = useRef(false);
  const id = useId();
  const formId = id + "-new-thread";
  const modelsId = id + "-models";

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
  const ready = Boolean(project && provider && modelName.trim() && connection === "open");

  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy || !project || !provider) return;
    const modes = provider.capabilities.permissionModes;
    const mode = modes.includes(project.defaultMode) ? project.defaultMode : modes[0];
    if (mode === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      const thread = await client.call("threads.create", {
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
      if (active.current) {
        navigate("/t/" + encodeURIComponent(thread.id));
        close();
      }
    } catch (cause) {
      if (active.current) {
        setError(cause instanceof Error ? cause.message : "Chorus could not create the thread.");
        setBusy(false);
      }
    }
  }

  return (
    <Dialog
      title="New thread"
      description={
        projects.length === 0
          ? "Add a project to start a thread."
          : providers.length === 0
            ? "Enable a provider to start a thread."
            : undefined
      }
      onDismiss={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {busy ? "Close" : "Cancel"}
            <Kbd keys="Esc" />
          </Button>
          <Button
            form={formId}
            type="submit"
            variant="primary"
            icon="plus"
            loading={busy}
            loadingLabel="Creating thread…"
            disabled={!ready}
          >
            Create thread
          </Button>
        </>
      }
    >
      {projects.length > 0 && providers.length > 0 && (
        <form id={formId} className="stack" onSubmit={submit}>
          <Select
            label="Project"
            value={project?.id ?? ""}
            disabled={busy}
            onChange={(event) => {
              setProjectId(event.target.value);
              setProfileId(undefined);
              setModel(undefined);
              setError(undefined);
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
            disabled={busy}
            onChange={(event) => {
              setProfileId(event.target.value);
              setModel(undefined);
              setError(undefined);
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
            disabled={busy}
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
            disabled={busy}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          {error && (
            <p className="field__error" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </Dialog>
  );
}
