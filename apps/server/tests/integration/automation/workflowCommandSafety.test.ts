import { WorkflowStepSchema, ValidationError } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { WebhookPolicy } from "@/domain/automation/webhookPolicy.js";
import { WorkflowService } from "@/domain/automation/workflowService.js";
import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { aProject } from "@tests/support/entities.js";
import { createStreamRig, type StreamRig } from "@tests/support/streams.js";

const rigs: StreamRig[] = [];

afterEach(() => {
  for (const rig of rigs.splice(0)) rig.store.close();
});

function makeService(platform: NodeJS.Platform): WorkflowService {
  const rig = createStreamRig();
  rigs.push(rig);
  rig.store.transaction((tx) => tx.putProject(aProject({ id: "project-1" })));
  return new WorkflowService({
    store: rig.store,
    unitOfWork: rig.unitOfWork,
    threads: {} as ThreadServicePort,
    checkRunner: { run: () => Promise.reject(new Error("never runs")) } as CheckCommandRunner,
    platform,
    policy: new WebhookPolicy(),
  });
}

function saveWithCommand(service: WorkflowService, command: string) {
  return service.save({
    workflow: {
      name: "Command check",
      projectId: "project-1",
      enabled: true,
      steps: [
        WorkflowStepSchema.parse({
          id: "cmd",
          title: "Echo input",
          kind: "command",
          command,
          retryDelaysMinutes: [],
        }),
      ],
    },
  });
}

describe("workflows.save command step safety", () => {
  it("refuses a Windows command that expands %CHORUS_INPUT% so the editor can show why", async () => {
    const service = makeService("win32");

    const saving = saveWithCommand(service, "echo %CHORUS_INPUT%");

    await expect(saving).rejects.toThrow(ValidationError);
    await expect(saving).rejects.toThrow(/Echo input.*cmd\.exe expands %VAR%/);
    expect(service.list()).toEqual([]);
  });

  it("saves a Windows command that reads the variable inside the program", async () => {
    const service = makeService("win32");

    await saveWithCommand(service, `node -e "process.stdout.write(process.env.CHORUS_INPUT)"`);

    expect(service.list()).toHaveLength(1);
  });

  it("saves the same %CHORUS_INPUT% command on Linux", async () => {
    const service = makeService("linux");

    await saveWithCommand(service, "echo %CHORUS_INPUT%");

    expect(service.list()).toHaveLength(1);
  });
});
