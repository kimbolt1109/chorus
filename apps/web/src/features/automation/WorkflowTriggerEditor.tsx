import type { WorkflowTrigger } from "@chorus/core";

import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";

import { newWebhookToken } from "./automationModel";

type CustomTrigger = Exclude<WorkflowTrigger, { kind: "manual" }>;

export function WorkflowTriggerEditor({
  triggers,
  onChange,
}: {
  triggers: readonly CustomTrigger[];
  onChange(triggers: CustomTrigger[]): void;
}) {
  function update(index: number, next: CustomTrigger): void {
    onChange(triggers.map((trigger, position) => (position === index ? next : trigger)));
  }

  function remove(index: number): void {
    onChange(triggers.filter((_trigger, position) => position !== index));
  }

  function add(kind: CustomTrigger["kind"]): void {
    const trigger =
      kind === "interval"
        ? ({ kind: "interval", everyMinutes: 60 } as const)
        : kind === "daily"
          ? ({ kind: "daily", time: "09:00" } as const)
          : ({
              kind: "webhook",
              token: newWebhookToken(),
              hmacSecret: null,
              coalesceSeconds: 120,
            } as const);
    onChange([...triggers, trigger]);
  }

  return (
    <div className="stack">
      <p className="faint">
        Manual runs are always available. A webhook trigger is a route on this Chorus server, so it
        is only reachable from this machine or your private network.
      </p>
      {triggers.map((trigger, index) => (
        <fieldset className="automation-step" key={`${trigger.kind}-${index}`}>
          <legend>{trigger.kind} trigger</legend>
          {trigger.kind === "interval" && (
            <Input
              label="Every (minutes)"
              type="number"
              min={1}
              max={10_080}
              value={trigger.everyMinutes}
              onChange={(event) =>
                update(index, { ...trigger, everyMinutes: Number(event.target.value) || 1 })
              }
            />
          )}
          {trigger.kind === "daily" && (
            <Input
              label="Time (HH:MM)"
              type="time"
              value={trigger.time}
              onChange={(event) => update(index, { ...trigger, time: event.target.value })}
            />
          )}
          {trigger.kind === "webhook" && (
            <>
              <Input
                label="Webhook token"
                value={trigger.token}
                mono
                readOnly
                onChange={() => undefined}
              />
              <div className="automation-form-row">
                <Input
                  label="HMAC secret (optional)"
                  type="password"
                  value={trigger.hmacSecret ?? ""}
                  onChange={(event) =>
                    update(index, {
                      ...trigger,
                      hmacSecret: event.target.value === "" ? null : event.target.value,
                    })
                  }
                />
                <Input
                  label="Coalesce window (seconds)"
                  type="number"
                  min={0}
                  max={3600}
                  value={trigger.coalesceSeconds}
                  onChange={(event) =>
                    update(index, {
                      ...trigger,
                      coalesceSeconds: Number(event.target.value) || 0,
                    })
                  }
                />
              </div>
            </>
          )}
          <div className="automation-card__actions">
            <Button variant="ghost" icon="trash" onClick={() => remove(index)}>
              Remove trigger
            </Button>
          </div>
        </fieldset>
      ))}
      <div className="automation-card__actions">
        <Button icon="plus" onClick={() => add("interval")}>
          Add interval trigger
        </Button>
        <Button icon="plus" onClick={() => add("daily")}>
          Add daily trigger
        </Button>
        <Button icon="plus" onClick={() => add("webhook")}>
          Add webhook trigger
        </Button>
      </div>
    </div>
  );
}
