import type { Project, ProviderEntry, ShellSnapshot, Thread } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  chooseDefaultProvider,
  choosePermissionMode,
  directoryKey,
  findProjectForDirectory,
  firstModelFor,
  isInsideDirectory,
  mostRecentThread,
  resolveThreadRef,
  threadFolder,
  resumeThreads,
} from "./launch.js";

function project(id: string, path: string, name = id): Project {
  return {
    id,
    name,
    path,
    checkCommand: null,
    defaultModel: null,
    defaultMode: "ask",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  };
}

function thread(partial: Partial<Thread> & { id: string }): Thread {
  return {
    projectId: null,
    title: partial.id,
    profileId: "claude",
    model: { model: "opus-5" },
    mode: "ask",
    status: "idle",
    worktree: null,
    nativeSessionId: null,
    parent: null,
    team: null,
    archived: false,
    pinned: false,
    scratch: false,
    scratchDir: null,
    lifecycle: "active",
    snoozedUntil: null,
    autoSettle: "default",
    sortOrder: 0,
    linkedPr: null,
    queuedCount: 0,
    tokens: null,
    lastError: null,
    lastRunId: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...partial,
  };
}

function provider(
  id: string,
  kind: ProviderEntry["profile"]["kind"],
  status: Partial<NonNullable<ProviderEntry["status"]>> | null,
): ProviderEntry {
  return {
    profile: {
      id,
      kind,
      label: id,
      binaryPath: null,
      enabled: true,
      lean: false,
      maxConcurrentSessions: 2,
    },
    capabilities: {
      permissionModes: ["ask", "plan"],
      supportsInterrupt: true,
      supportsResume: true,
      supportsFork: true,
      supportsSteer: true,
      supportsModelSwitch: true,
      supportsModeSwitch: true,
      supportsApprovals: true,
      supportsQuestions: true,
      supportsSystemPromptAppend: false,
      supportsMcpInjection: false,
      supportsImages: false,
      streamsCommandOutput: false,
      hasBackgroundWork: false,
      reportsQuota: false,
    },
    status:
      status === null
        ? null
        : {
            profileId: id,
            installed: true,
            version: "1",
            signedIn: "yes",
            binaryPath: null,
            models: [{ id: `${id}-model`, label: "", efforts: [], quotaPool: null }],
            warnings: [],
            checkedAt: "2026-12-01T10:00:00.000Z",
            ...status,
          },
    quota: null,
  };
}

describe("threadFolder", () => {
  const projects = [{ id: "p1", path: "C:/work/queue" }] as Project[];
  const own = { projectId: "p1", worktree: null, scratch: false, scratchDir: null };

  it("prefers the thread's own folder to the project's", () => {
    const worktree = { path: "C:/trees/a", branch: "a", baseRef: "main" };
    expect(threadFolder(projects, own)).toBe("C:/work/queue");
    expect(threadFolder(projects, { ...own, worktree })).toBe("C:/trees/a");
    expect(threadFolder([], { ...own, scratch: true, scratchDir: "C:/tmp/s" })).toBe("C:/tmp/s");
    expect(threadFolder([], own)).toBeNull();
  });
});

describe("directory matching", () => {
  it("normalizes separators, trailing slashes and drive-letter case", () => {
    expect(directoryKey("C:\\Work\\Project\\")).toBe("c:/work/project");
    expect(directoryKey("C:/Work/Project")).toBe("c:/work/project");
    expect(directoryKey("/home/me/proj/")).toBe("/home/me/proj");
    expect(directoryKey("C:\\")).toBe("c:/");
  });

  it("treats a folder as inside its own directory and beneath it, but not a sibling prefix", () => {
    expect(isInsideDirectory("c:/work/app", "c:/work/app")).toBe(true);
    expect(isInsideDirectory("c:/work/app/sub", "c:/work/app")).toBe(true);
    expect(isInsideDirectory("c:/work/apple", "c:/work/app")).toBe(false);
  });

  it("finds the deepest project containing the folder", () => {
    const projects = [project("root", "C:\\work"), project("app", "C:\\work\\app")];
    expect(findProjectForDirectory(projects, "C:\\work\\app\\packages\\ui")?.id).toBe("app");
    expect(findProjectForDirectory(projects, "C:\\work\\other")?.id).toBe("root");
    expect(findProjectForDirectory(projects, "D:\\elsewhere")).toBeNull();
  });

  it("is case-insensitive on Windows drive paths", () => {
    const projects = [project("p", "C:\\Work\\App")];
    expect(findProjectForDirectory(projects, "c:\\work\\app")?.id).toBe("p");
  });
});

describe("thread selection", () => {
  const threads = [
    thread({ id: "old", projectId: "p1", title: "Older", updatedAt: "2026-12-01T10:00:00.000Z" }),
    thread({ id: "new", projectId: "p1", title: "Newer", updatedAt: "2026-12-09T10:00:00.000Z" }),
    thread({ id: "other", projectId: "p2", title: "Other", updatedAt: "2026-12-10T10:00:00.000Z" }),
    thread({ id: "archived", projectId: "p1", archived: true }),
  ];

  it("picks the most recent non-archived thread of a project", () => {
    expect(mostRecentThread(threads, "p1")?.id).toBe("new");
    expect(mostRecentThread(threads, "p2")?.id).toBe("other");
    expect(mostRecentThread(threads, "missing")).toBeNull();
  });

  it("resolves an exact id or a unique prefix, and refuses an ambiguous one", () => {
    expect(resolveThreadRef(threads, "old")?.id).toBe("old");
    expect(resolveThreadRef(threads, "ne")?.id).toBe("new");
    expect(resolveThreadRef(threads, "")).toBeNull();
    expect(resolveThreadRef(threads, "o")).toBeNull();
    expect(resolveThreadRef(threads, "zzz")).toBeNull();
  });

  it("lists one project's threads newest first and filters by title, model or id", () => {
    const shell: ShellSnapshot = { projects: [], threads, teamRuns: [], providers: [] };
    expect(resumeThreads(shell, "p1").map((item) => item.id)).toEqual(["new", "old"]);
    expect(resumeThreads(shell, "p1", "older").map((item) => item.id)).toEqual(["old"]);
    expect(resumeThreads(shell, "p1", "opus").length).toBe(2);
    expect(resumeThreads(shell, "p1", "ne").map((item) => item.id)).toEqual(["new"]);
  });
});

describe("default provider", () => {
  const replay = provider("replay", "replay", {
    models: [{ id: "replay-fast", label: "", efforts: [], quotaPool: null }],
  });

  it("prefers a working real tool with models over replay", () => {
    const claude = provider("claude", "claude", {});
    expect(chooseDefaultProvider([replay, claude], null, null)?.profile.id).toBe("claude");
  });

  it("honours a usable preferred profile", () => {
    const claude = provider("claude", "claude", {});
    const codex = provider("codex", "codex", {});
    expect(chooseDefaultProvider([replay, claude, codex], "codex", null)?.profile.id).toBe("codex");
  });

  it("never picks a tool known to be missing or signed out while another works", () => {
    const missing = provider("hermes", "hermes", { installed: false });
    const signedOut = provider("codex", "codex", { signedIn: "no" });
    const claude = provider("claude", "claude", {});
    expect(
      chooseDefaultProvider([replay, missing, signedOut, claude], null, null)?.profile.id,
    ).toBe("claude");
  });

  it("prefers a tool with unknown status over replay so the caller can probe it", () => {
    const unknown = provider("opencode", "acp", null);
    expect(chooseDefaultProvider([replay, unknown], null, null)?.profile.id).toBe("opencode");
  });

  it("falls back to replay when nothing real is usable", () => {
    const missing = provider("hermes", "hermes", { installed: false });
    expect(chooseDefaultProvider([missing, replay], null, null)?.profile.id).toBe("replay");
  });
});

describe("permission mode and model", () => {
  it("uses the project's mode when the provider supports it, else the preference, else ask", () => {
    const projectMode = { ...project("p", "C:/p"), defaultMode: "edits" as const };
    expect(choosePermissionMode(["ask", "plan", "edits"], projectMode, "ask")).toBe("edits");
    expect(choosePermissionMode(["plan"], projectMode, "ask")).toBe("plan");
    expect(choosePermissionMode(undefined, null, "auto")).toBe("auto");
  });

  it("uses the project's default model when it names this profile, else the first offered", () => {
    const claude = provider("claude", "claude", {});
    expect(firstModelFor(claude, null)?.model).toBe("claude-model");
    const preset = {
      ...project("p", "C:/p"),
      defaultModel: { profileId: "claude", model: "opus-5", effort: "high" as const },
    };
    expect(firstModelFor(claude, preset)).toEqual({ model: "opus-5", effort: "high" });
    expect(firstModelFor(undefined, preset)).toBeNull();
  });
});
