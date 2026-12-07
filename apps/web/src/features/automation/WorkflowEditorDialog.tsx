import type { Project, ProviderEntry, WorkflowDefinition, WorkflowStep } from "@chorus/core";
import { useRef, useState } from "react";

import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Select } from "@/ui/controls/Select";
import { Switch } from "@/ui/controls/Switch";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

import { parseTags } from "./automationModel";
import { WorkflowStepEditor } from "./WorkflowStepEditor";
import { WorkflowTriggerEditor } from "./WorkflowTriggerEditor";

type Notify = ReturnType<typeof useToast>;
type CustomTrigger = Exclude<WorkflowDefinition["triggers"][number], { kind: "manual" }>;

function defaultStep(): WorkflowStep {
  return {
    id: "step-1",
    title: "Run checks",
    kind: "command",
    command: "pnpm test",
    timeoutMs: 300_000,
    retryDelaysMinutes: [5, 20, 80],
  };
}

export function WorkflowEditorDialog({
  workflow,
  projects,
  providers,
  client,
  toast,
  close,
}: {
  workflow: WorkflowDefinition | null;
  projects: readonly Project[];
  providers: readonly ProviderEntry[];
  client: RpcClient;
  toast: Notify;
  close(): void;
}) {
  const [name, setName] = useState(workflow?.name ?? "");
  const [description, setDescription] = useState(workflow?.description ?? "");
  const [projectId, setProjectId] = useState(workflow?.projectId ?? projects[0]?.id ?? "");
  const [enabled, setEnabled] = useState(workflow?.enabled ?? true);
  const [concurrencyCap, setConcurrencyCap] = useState(workflow?.concurrencyCap ?? 1);
  const [tagsText, setTagsText] = useState((workflow?.tags ?? []).join(", "));
  const nextStepKey = useRef(0);
  const [stepEntries, setStepEntries] = useState<Array<{ key: string; step: WorkflowStep }>>(() =>
    (workflow?.steps ?? [defaultStep()]).map((step) => ({
      key: `step-key-${nextStepKey.current++}`,
      step,
    })),
  );
  const [triggers, setTriggers] = useState<CustomTrigger[]>(
    (workflow?.triggers ?? []).filter(
      (trigger): trigger is CustomTrigger => trigger.kind !== "manual",
    ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function addStep(): void {
    const used = new Set(stepEntries.map((entry) => entry.step.id));
    let index = stepEntries.length + 1;
    while (used.has(`step-${index}`)) index += 1;
    setStepEntries([
      ...stepEntries,
      {
        key: `step-key-${nextStepKey.current++}`,
        step: {
          id: `step-${index}`,
          title: `Step ${index}`,
          kind: "command",
          command: "",
          timeoutMs: 300_000,
          retryDelaysMinutes: [5, 20, 80],
        },
      },
    ]);
  }

  async function save(): Promise<void> {
    const steps = stepEntries.map((entry) => entry.step);
    const trimmed = name.trim();
    if (trimmed === "") {
      setError("Give the workflow a name.");
      return;
    }
    if (projectId === "") {
      setError("Choose a project.");
      return;
    }
    if (steps.length === 0) {
      setError("Add at least one step.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await client.call("workflows.save", {
        workflow: {
          ...(workflow === null ? {} : { id: workflow.id }),
          name: trimmed,
          description: description.trim(),
          projectId,
          enabled,
          steps,
          triggers: [{ kind: "manual" }, ...triggers],
          concurrencyCap,
          tags: parseTags(tagsText),
        },
      });
      toast({
        kind: "success",
        title: workflow === null ? "Workflow created" : "Workflow saved",
        message: saved.name,
      });
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the workflow.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={workflow === null ? "New workflow" : "Edit workflow"}
      description="Steps run in order. A step may run a command, start an agent turn, or stop for you."
      className="dialog automation-editor"
      onDismiss={close}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} loading={busy}>
            Save workflow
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
      <Input
        label="Description"
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <div className="automation-form-row">
        <Input
          label="Concurrency cap"
          type="number"
          min={1}
          max={8}
          value={concurrencyCap}
          onChange={(event) =>
            setConcurrencyCap(Math.min(8, Math.max(1, Number(event.target.value) || 1)))
          }
        />
        <Input
          label="Tags (comma separated)"
          value={tagsText}
          onChange={(event) => setTagsText(event.target.value)}
        />
      </div>
      <Switch
        checked={enabled}
        label="Enabled"
        description="Disabled workflows keep their runs and triggers but do not start on schedule."
        onChange={setEnabled}
      />

      <section className="stack">
        <div className="automation__toolbar">
          <h3>Steps</h3>
          <Button icon="plus" onClick={addStep}>
            Add step
          </Button>
        </div>
        {stepEntries.map((entry, index) => (
          <WorkflowStepEditor
            key={entry.key}
            step={entry.step}
            providers={providers}
            canRemove={stepEntries.length > 1}
            onChange={(next) =>
              setStepEntries(
                stepEntries.map((current, position) =>
                  position === index ? { ...current, step: next } : current,
                ),
              )
            }
            onRemove={() =>
              setStepEntries(stepEntries.filter((_current, position) => position !== index))
            }
          />
        ))}
      </section>

      <section className="stack">
        <h3>Triggers</h3>
        <WorkflowTriggerEditor triggers={triggers} onChange={setTriggers} />
      </section>
    </Dialog>
  );
}
