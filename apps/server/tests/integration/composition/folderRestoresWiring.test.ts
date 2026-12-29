import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { TeamServiceDeps } from "@/domain/teams/teamService.js";
import type { ThreadServiceDeps } from "@/domain/threads/threadService.js";
import { createChorusApp } from "@/index.js";
import { createTempDir, hermeticEnv, removeTempDirs } from "@tests/support/gitRepo.js";

const given = vi.hoisted(() => ({ threads: [] as unknown[], teams: [] as unknown[] }));

vi.mock("@/domain/threads/threadService.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/domain/threads/threadService.js")>();
  class ThreadService extends original.ThreadService {
    constructor(deps: ThreadServiceDeps) {
      super(deps);
      given.threads.push(deps.restores);
    }
  }
  return { ...original, ThreadService };
});
vi.mock("@/domain/teams/teamService.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/domain/teams/teamService.js")>();
  class TeamService extends original.TeamService {
    constructor(deps: TeamServiceDeps) {
      super(deps);
      given.teams.push(deps.restores);
    }
  }
  return { ...original, TeamService };
});

describe("the app", () => {
  afterEach(removeTempDirs);

  it("has a team's restore hold the turns of the chats: both services share one hold", async () => {
    const dataDir = createTempDir("uriel wiring ");
    const app = createChorusApp({
      config: {
        port: 0,
        host: "127.0.0.1",
        dataDir,
        logLevel: "error",
        sessionToken: "folder-restores-wiring-token-000000",
        webDir: null,
        publicUrl: "http://127.0.0.1",
        env: hermeticEnv(),
      },
      homeDir: join(dataDir, "home"),
      startBackgroundWork: false,
    });
    await app.close();

    expect(given.threads).toHaveLength(1);
    expect(given.teams).toHaveLength(1);
    expect(given.teams[0]).toBe(given.threads[0]);
  });
});
