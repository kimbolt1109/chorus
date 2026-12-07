import {
  ConflictError,
  DEFAULT_PREFERENCES,
  NotFoundError,
  ValidationError,
  type ShellEvent,
} from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { aThread } from "@tests/support/entities.js";
import { createStreamRig, RecordingSink, type StreamRig } from "@tests/support/streams.js";

import type { WorkspaceFilesPort } from "./projectPorts.js";
import { ProjectService } from "./projectService.js";

function fakeFiles(existingDirs: Iterable<string>): WorkspaceFilesPort {
  const norm = (dir: string): string => dir.replace(/\\/g, "/").toLowerCase();
  const dirs = new Set([...existingDirs].map(norm));
  return {
    directoryExists: vi.fn(async (dir) => dirs.has(norm(dir))),
    searchFiles: vi.fn(async () => [{ path: "src/app.ts", kind: "file" as const }]),
    readFile: vi.fn(async () => ({
      text: "hello",
      truncated: false,
      binary: false,
      mtimeMs: 1,
    })),
    writeFile: vi.fn(async () => ({ mtimeMs: 2 })),
  };
}

describe("ProjectService", () => {
  let rig: StreamRig;

  beforeEach(() => {
    rig = createStreamRig();
  });

  afterEach(() => {
    rig.store.close();
  });

  it("adds, updates, lists, and removes projects while emitting shell events", async () => {
    const files = fakeFiles(["C:/work/demo"]);
    let tick = 0;
    const service = new ProjectService({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      files,
      clock: () => `2026-12-06T12:00:0${(tick += 1)}.000Z`,
      newId: () => "proj-1",
    });

    const sink = new RecordingSink();
    rig.hub.subscribe("shell", null, sink);

    const added = await service.addProject({ path: "C:/work/demo/" });
    expect(added).toEqual({
      id: "proj-1",
      name: "demo",
      path: "C:/work/demo",
      checkCommand: null,
      defaultModel: null,
      defaultMode: "ask",
      createdAt: "2026-12-06T12:00:01.000Z",
      updatedAt: "2026-12-06T12:00:01.000Z",
    });
    expect(service.listProjects()).toEqual([added]);

    // Rejects duplicate normalized path (even with different slashes/case on Windows).
    await expect(service.addProject({ path: "c:\\work\\demo\\" })).rejects.toThrow(ConflictError);

    // Rejects nonexistent directory.
    await expect(service.addProject({ path: "C:/work/missing" })).rejects.toThrow(ValidationError);

    const updated = service.updateProject({
      projectId: "proj-1",
      patch: {
        name: "Chorus Demo",
        checkCommand: "pnpm test",
        defaultMode: "edits",
        defaultModel: { profileId: "claude", model: "opus" },
      },
    });
    expect(updated.name).toBe("Chorus Demo");
    expect(updated.checkCommand).toBe("pnpm test");
    expect(updated.defaultMode).toBe("edits");
    expect(updated.defaultModel).toEqual({ profileId: "claude", model: "opus" });

    expect(service.removeProject({ projectId: "proj-1" })).toEqual({ ok: true });
    expect(service.listProjects()).toEqual([]);
    expect(() => service.removeProject({ projectId: "proj-1" })).toThrow(NotFoundError);

    const events = sink.frames
      .filter((frame) => frame.kind === "event")
      .map((frame) => frame.event as ShellEvent);
    expect(events.map((event) => event.type)).toEqual([
      "project.upserted",
      "project.upserted",
      "project.removed",
    ]);
  });

  it("refuses to remove a project with a running thread and cleans up idle threads", async () => {
    const files = fakeFiles(["C:/work/demo"]);
    const service = new ProjectService({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      files,
      newId: () => "proj-1",
    });

    await service.addProject({ path: "C:/work/demo" });
    rig.store.transaction((tx) => {
      tx.putThread(aThread({ id: "t-running", projectId: "proj-1", status: "running" }));
    });
    expect(() => service.removeProject({ projectId: "proj-1" })).toThrow(ConflictError);

    rig.store.transaction((tx) => {
      tx.putThread(aThread({ id: "t-running", projectId: "proj-1", status: "idle" }));
    });
    expect(service.removeProject({ projectId: "proj-1" })).toEqual({ ok: true });
    expect(rig.store.getThread("t-running")).toBeNull();
  });

  it("resolves cwd for project root and thread worktree and validates ownership", async () => {
    const files = fakeFiles(["C:/work/alpha", "C:/work/beta"]);
    let idSeq = 0;
    const service = new ProjectService({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      files,
      newId: () => `proj-${(idSeq += 1)}`,
    });

    const alpha = await service.addProject({ path: "C:/work/alpha" });
    const beta = await service.addProject({ path: "C:/work/beta" });
    rig.store.transaction((tx) => {
      tx.putThread(
        aThread({
          id: "t-wt",
          projectId: alpha.id,
          worktree: { path: "C:/worktrees/t-wt", branch: "chorus/thread/a", baseRef: "abc" },
        }),
      );
      tx.putThread(aThread({ id: "t-plain", projectId: alpha.id, worktree: null }));
    });

    expect(service.resolveCwd(alpha.id)).toBe("C:/work/alpha");
    expect(service.resolveCwd(alpha.id, "t-plain")).toBe("C:/work/alpha");
    expect(service.resolveCwd(alpha.id, "t-wt")).toBe("C:/worktrees/t-wt");
    expect(() => service.resolveCwd(beta.id, "t-wt")).toThrow(ConflictError);
    expect(() => service.resolveCwd("missing")).toThrow(NotFoundError);
    expect(() => service.resolveCwd(alpha.id, "missing-thread")).toThrow(NotFoundError);

    await service.searchFiles({ projectId: alpha.id, threadId: "t-wt", query: "app", limit: 10 });
    expect(files.searchFiles).toHaveBeenCalledWith("C:/worktrees/t-wt", "app", 10);

    await service.readFile({ projectId: alpha.id, threadId: "t-wt", path: "src/app.ts" });
    expect(files.readFile).toHaveBeenCalledWith("C:/worktrees/t-wt", "src/app.ts");
  });

  it("writes files only for callers that may write and for threads that may edit", async () => {
    const files = fakeFiles(["C:/work/demo"]);
    const service = new ProjectService({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      files,
      newId: () => "proj-1",
    });
    const project = await service.addProject({ path: "C:/work/demo" });
    rig.store.transaction((tx) => {
      tx.putThread(aThread({ id: "t-plain", projectId: project.id, worktree: null }));
      tx.putThread(
        aThread({
          id: "t-reviewer",
          projectId: project.id,
          worktree: null,
          team: { runId: "run-1", taskId: "task-1", role: "reviewer" },
        }),
      );
    });

    const caller = { deviceId: null, permissions: { filesystemWrite: true } };
    const result = await service.writeFile(
      { projectId: project.id, threadId: "t-plain", path: "src/app.ts", text: "hi" },
      caller,
    );
    expect(result).toEqual({ ok: true, mtimeMs: 2 });
    expect(files.writeFile).toHaveBeenCalledWith("C:/work/demo", "src/app.ts", "hi", undefined);

    await service.writeFile(
      { projectId: project.id, path: "src/app.ts", text: "hi", expectedMtimeMs: 1 },
      caller,
    );
    expect(files.writeFile).toHaveBeenLastCalledWith("C:/work/demo", "src/app.ts", "hi", {
      expectedMtimeMs: 1,
    });

    await expect(
      service.writeFile(
        { projectId: project.id, path: "src/app.ts", text: "hi" },
        { deviceId: "device-1", permissions: { filesystemWrite: false } },
      ),
    ).rejects.toThrow("This paired device does not have filesystem:write permission");

    await expect(
      service.writeFile(
        { projectId: project.id, threadId: "t-reviewer", path: "src/app.ts", text: "hi" },
        caller,
      ),
    ).rejects.toThrow("Read-only reviewer and judge threads cannot edit workspace files");
  });

  it("returns default preferences and persists partial preference updates", () => {
    const service = new ProjectService({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      files: fakeFiles([]),
    });

    expect(service.getPreferences()).toEqual(DEFAULT_PREFERENCES);

    const updated = service.updatePreferences({
      patch: { theme: "dark", streaming: "turn", notifications: false },
    });
    expect(updated.theme).toBe("dark");
    expect(updated.streaming).toBe("turn");
    expect(updated.notifications).toBe(false);
    expect(updated.sendKey).toBe(DEFAULT_PREFERENCES.sendKey);
    expect(service.getPreferences()).toEqual(updated);
  });
});
