import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LocalPreviewSession } from "@chorus/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createChorusApp, type ChorusApp } from "@/index.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";

import { aThread } from "@tests/support/entities.js";
import { createRepo, removeTempDirs, type TempRepo } from "@tests/support/gitRepo.js";

import { PanelTestClient } from "./panelTestClient.js";

const TOKEN = "panels-session-token-0123456789abcdef";
const PROJECT_ID = "project-panels";
const FILES_PROJECT_ID = "project-files";
const REVIEWER_THREAD_ID = "thread-reviewer";

vi.setConfig({ testTimeout: 60_000 });

/** Windows can hold a directory handle for a moment after git exits; a retry is not a failure. */
async function removeTempRepos(): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      removeTempDirs();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}

interface PairResponse {
  device: { id: string; name: string; permissions: { filesystemWrite: boolean } };
  token: string;
}

describe("panels, file writes, diff scopes, and the local preview", () => {
  let app: ChorusApp;
  let baseUrl: string;
  let wsUrl: string;
  let tempRoot: string;
  let repo: TempRepo;
  let filesDir: string;
  let localServer: Server;
  let previewPort: number;
  const seenHeaders: Array<Record<string, string>> = [];
  const seenUrls: string[] = [];

  async function pairDevice(code: string, deviceName: string): Promise<PairResponse> {
    const response = await fetch(`${baseUrl}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, deviceName }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as PairResponse;
  }

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), "chorus-panels-it-"));
    repo = createRepo({ initialCommit: false });
    repo.write("a.txt", "a1\n");
    const firstCommit = repo.commit("a1");
    repo.git("checkout", "--quiet", "-b", "feature");
    repo.write("b.txt", "b\n");
    repo.commit("add b");
    repo.write("a.txt", "a2\n");
    repo.commit("a2");
    repo.write("b.txt", "b2\n");
    expect(firstCommit).toMatch(/^[0-9a-f]{40}$/);

    const dataDir = join(tempRoot, "data");
    mkdirSync(dataDir, { recursive: true });
    filesDir = join(tempRoot, "files");
    mkdirSync(filesDir, { recursive: true });
    const seed = openSqliteStore({
      path: join(dataDir, "chorus.sqlite"),
      clock: () => new Date().toISOString(),
    });
    seed.transaction((tx) => {
      tx.putProject({
        id: PROJECT_ID,
        name: "Panels Demo",
        path: repo.dir,
        checkCommand: null,
        defaultModel: null,
        defaultMode: "full",
        createdAt: "2026-12-07T12:00:00.000Z",
        updatedAt: "2026-12-07T12:00:00.000Z",
      });
      tx.putProject({
        id: FILES_PROJECT_ID,
        name: "Files Demo",
        path: filesDir,
        checkCommand: null,
        defaultModel: null,
        defaultMode: "full",
        createdAt: "2026-12-07T12:00:00.000Z",
        updatedAt: "2026-12-07T12:00:00.000Z",
      });
      tx.putThread(
        aThread({
          id: REVIEWER_THREAD_ID,
          projectId: FILES_PROJECT_ID,
          title: "Review run 1",
          worktree: null,
          team: { runId: "run-1", taskId: "task-1", role: "reviewer" },
        }),
      );
    });
    seed.close();

    app = createChorusApp({
      config: {
        port: 0,
        host: "127.0.0.1",
        dataDir,
        logLevel: "error",
        sessionToken: TOKEN,
        webDir: null,
        publicUrl: "http://127.0.0.1:4317",
        env: process.env,
      },
      startBackgroundWork: false,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;

    localServer = createServer((req, res) => {
      seenHeaders.push({ ...req.headers } as Record<string, string>);
      seenUrls.push(req.url ?? "/");
      const path = (req.url ?? "/").split("?")[0] ?? "/";
      if (path === "/redirect") {
        res.writeHead(302, { location: "http://example.com/steal" });
        res.end();
        return;
      }
      if (path === "/style.css") {
        res.writeHead(200, { "content-type": "text/css" });
        res.end("body { color: #333; }\n");
        return;
      }
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "x-frame-options": "DENY",
      });
      res.end("<!doctype html><h1>Hello Local Preview</h1>");
    });
    await new Promise<void>((resolve) => localServer.listen(0, "127.0.0.1", () => resolve()));
    previewPort = (localServer.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      localServer.close(() => resolve());
      localServer.closeAllConnections();
    });
    await app.close();
    await removeTempRepos();
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("enforces a paired device's file permission, the reviewer lock, and stale-save conflicts", async () => {
    const host = new PanelTestClient(wsUrl, TOKEN);
    await host.ready();
    try {
      const code = await host.call("devices.createPairingCode", {});
      const paired = await pairDevice(code.code, "Laptop");
      expect(paired.device.permissions).toEqual({ filesystemWrite: true });

      const device = new PanelTestClient(wsUrl, paired.token);
      await device.ready();
      try {
        const first = await device.call("files.write", {
          projectId: FILES_PROJECT_ID,
          path: "notes.txt",
          text: "hello\n",
        });
        expect(first.ok).toBe(true);
        expect(typeof first.mtimeMs).toBe("number");
        expect(readFileSync(join(filesDir, "notes.txt"), "utf8")).toBe("hello\n");

        const read = await device.call("files.read", {
          projectId: FILES_PROJECT_ID,
          path: "notes.txt",
        });
        expect(read.text).toBe("hello\n");
        expect(read.mtimeMs).toBeGreaterThan(0);

        // Revoking the permission applies to the open socket without a reconnect.
        await host.call("devices.updatePermissions", {
          deviceId: paired.device.id,
          permissions: { filesystemWrite: false },
        });
        await expect(
          device.call("files.write", {
            projectId: FILES_PROJECT_ID,
            path: "notes.txt",
            text: "blocked\n",
          }),
        ).rejects.toThrow(/filesystem:write permission/);
        expect(readFileSync(join(filesDir, "notes.txt"), "utf8")).toBe("hello\n");

        // Without it, the same socket cannot open a shell or change what runs on this computer.
        await expect(
          device.call("terminals.open", { projectId: FILES_PROJECT_ID, cols: 80, rows: 24 }),
        ).rejects.toThrow(/filesystem:write permission/);
        await expect(device.call("preferences.update", { patch: {} })).rejects.toThrow(
          /filesystem:write permission/,
        );

        // Paired devices cannot self-escalate permissions or mint new pairing codes.
        await expect(
          device.call("devices.updatePermissions", {
            deviceId: paired.device.id,
            permissions: { filesystemWrite: true },
          }),
        ).rejects.toThrow(/Only the host session/);
        await expect(device.call("devices.createPairingCode", {})).rejects.toThrow(
          /Only the host session/,
        );

        await host.call("devices.updatePermissions", {
          deviceId: paired.device.id,
          permissions: { filesystemWrite: true },
        });
        const saved = await device.call("files.write", {
          projectId: FILES_PROJECT_ID,
          path: "notes.txt",
          text: "hello again\n",
          expectedMtimeMs: read.mtimeMs,
        });
        expect(saved.ok).toBe(true);
        expect(readFileSync(join(filesDir, "notes.txt"), "utf8")).toBe("hello again\n");

        // A device that connects while filesystemWrite is false must be able to write after host re-enables without reconnecting.
        await host.call("devices.updatePermissions", {
          deviceId: paired.device.id,
          permissions: { filesystemWrite: false },
        });
        const restricted = new PanelTestClient(wsUrl, paired.token);
        await restricted.ready();
        try {
          await expect(
            restricted.call("files.write", {
              projectId: FILES_PROJECT_ID,
              path: "notes.txt",
              text: "still blocked\n",
            }),
          ).rejects.toThrow(/filesystem:write permission/);
          await host.call("devices.updatePermissions", {
            deviceId: paired.device.id,
            permissions: { filesystemWrite: true },
          });
          const reEnabled = await restricted.call("files.write", {
            projectId: FILES_PROJECT_ID,
            path: "notes.txt",
            text: "hello again\n",
          });
          expect(reEnabled.ok).toBe(true);
        } finally {
          restricted.close();
        }

        await expect(
          device.call("files.write", {
            projectId: FILES_PROJECT_ID,
            path: "notes.txt",
            text: "stale\n",
            expectedMtimeMs: read.mtimeMs,
          }),
        ).rejects.toThrow("File changed on disk since it was opened. Reload before saving.");
        expect(readFileSync(join(filesDir, "notes.txt"), "utf8")).toBe("hello again\n");

        await expect(
          device.call("files.write", {
            projectId: FILES_PROJECT_ID,
            path: "../outside.txt",
            text: "escape\n",
          }),
        ).rejects.toThrow(/escapes the project root/);
      } finally {
        device.close();
      }

      await expect(
        host.call("files.write", {
          projectId: FILES_PROJECT_ID,
          threadId: REVIEWER_THREAD_ID,
          path: "notes.txt",
          text: "reviewer edit\n",
        }),
      ).rejects.toThrow("Read-only reviewer and judge threads cannot edit workspace files");
      expect(readFileSync(join(filesDir, "notes.txt"), "utf8")).toBe("hello again\n");
    } finally {
      host.close();
    }
  });

  it("reports uncommitted, base-relative, and single-commit diffs with the commit log", async () => {
    const host = new PanelTestClient(wsUrl, TOKEN);
    await host.ready();
    try {
      const thread = await host.call("threads.create", {
        projectId: PROJECT_ID,
        profileId: "replay",
        model: { model: "replay-fast" },
        mode: "full",
        title: "Diff scopes",
        worktree: null,
      });

      const uncommitted = await host.call("git.diff", {
        threadId: thread.id,
        scope: "uncommitted",
      });
      expect(uncommitted.files.map((file) => file.path)).toEqual(["b.txt"]);

      const changes = await host.call("git.diff", { threadId: thread.id, scope: "changes" });
      expect(changes.files.map((file) => file.path).sort()).toEqual(["a.txt", "b.txt"]);
      expect(changes.baseRef).toMatch(/^[0-9a-f]{40}$/);

      const commits = await host.call("git.commits", { projectId: PROJECT_ID });
      expect(commits.map((commit) => commit.subject)).toEqual(["a2", "add b", "a1"]);
      expect(commits[0]?.shortSha).toHaveLength(7);
      expect(commits[0]?.author).toBe("Test User");
      expect(Number.isNaN(Date.parse(commits[0]?.at ?? ""))).toBe(false);

      const latest = commits[0];
      expect(latest).toBeDefined();
      const single = await host.call("git.diff", {
        threadId: thread.id,
        scope: "commit",
        commitSha: latest?.sha ?? "",
      });
      expect(single.files.map((file) => file.path)).toEqual(["a.txt"]);

      // A whitespace-only edit disappears with hideWhitespace, and b.txt still shows.
      repo.write("a.txt", "a2  \n");
      const withWhitespace = await host.call("git.diff", {
        threadId: thread.id,
        scope: "uncommitted",
      });
      expect(withWhitespace.files.map((file) => file.path).sort()).toEqual(["a.txt", "b.txt"]);
      const hidden = await host.call("git.diff", {
        threadId: thread.id,
        scope: "uncommitted",
        hideWhitespace: true,
      });
      expect(hidden.files.map((file) => file.path)).toEqual(["b.txt"]);

      await expect(
        host.call("git.diff", { threadId: thread.id, scope: "commit", commitSha: "--all" }),
      ).rejects.toThrow(/is not a commit id/);
    } finally {
      host.close();
    }
  });

  it("proxies a loopback preview with auth and blocks a non-loopback target", async () => {
    const host = new PanelTestClient(wsUrl, TOKEN);
    await host.ready();
    try {
      const servers = await host.call("preview.listLocalServers", {});
      expect(Array.isArray(servers)).toBe(true);
      for (const server of servers) {
        expect(server.url).toMatch(/^http:\/\/(127\.0\.0\.1|\[::1\]):\d+$/);
      }

      const session: LocalPreviewSession = await host.call("preview.open", {
        url: `http://127.0.0.1:${previewPort}/`,
      });
      expect(session.targetOrigin).toBe(`http://127.0.0.1:${previewPort}`);
      expect(session.initialPath).toBe("/");
      expect(session.proxyBaseUrl).toBe(`/api/preview/${session.id}`);
      expect(session.previewOrigin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(session.previewOrigin).not.toBe(baseUrl);
      expect(session.grant).toBeTruthy();

      // Dedicated preview origin exchanges single-use grant for HttpOnly cookie and refuses replay.
      const authRedirect = await fetch(
        `${session.previewOrigin}${session.proxyBaseUrl}/_auth?grant=${encodeURIComponent(session.grant!)}`,
        { redirect: "manual" },
      );
      expect(authRedirect.status).toBe(302);
      expect(authRedirect.headers.get("location")).toBe(`${session.proxyBaseUrl}/`);
      const isolatedCookie = authRedirect.headers.get("set-cookie") ?? "";
      expect(isolatedCookie).toContain("chorus_preview_iso=");
      const isolatedPage = await fetch(`${session.previewOrigin}${session.proxyBaseUrl}/`, {
        headers: { cookie: isolatedCookie.split(";")[0] ?? "" },
      });
      expect(isolatedPage.status).toBe(200);
      expect(await isolatedPage.text()).toContain("Hello Local Preview");
      const grantReplay = await fetch(
        `${session.previewOrigin}${session.proxyBaseUrl}/_auth?grant=${encodeURIComponent(session.grant!)}`,
        { redirect: "manual" },
      );
      expect(grantReplay.status).toBe(401);
      // Isolated preview server must not expose Chorus SPA or API routes.
      const isolatedApi = await fetch(`${session.previewOrigin}/api/health`);
      expect(isolatedApi.status).toBe(404);
      // Preview proxy cannot target the isolated preview server's own port either.
      await expect(host.call("preview.open", { url: `${session.previewOrigin}/` })).rejects.toThrow(
        /must not point at Uriel itself/,
      );

      const page = await fetch(
        `${baseUrl}${session.proxyBaseUrl}${session.initialPath}?keep=1&token=${encodeURIComponent(TOKEN)}`,
      );
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("Hello Local Preview");
      expect(page.headers.get("x-frame-options")).toBeNull();
      expect(page.headers.get("x-content-type-options")).toBe("nosniff");
      // ?token= must be stripped before reaching the upstream dev server.
      expect(seenUrls.at(-1)).toBe("/?keep=1");

      const cookie = page.headers.get("set-cookie") ?? "";
      expect(cookie).toContain("chorus_preview=");
      expect(cookie).toContain(`Path=/api/preview/${session.id}`);
      expect(cookie).toContain("HttpOnly");

      // The cookie makes relative assets load without the token.
      const asset = await fetch(`${baseUrl}${session.proxyBaseUrl}/style.css`, {
        headers: { cookie: cookie.split(";")[0] ?? "" },
      });
      expect(asset.status).toBe(200);
      expect(await asset.text()).toContain("body { color");

      // A cookie minted for session A must be rejected on session B, and a revoked paired device's cookie must be rejected immediately.
      const secondSession = await host.call("preview.open", {
        url: `http://127.0.0.1:${previewPort}/`,
      });
      const crossSession = await fetch(`${baseUrl}${secondSession.proxyBaseUrl}/`, {
        headers: { cookie: cookie.split(";")[0] ?? "" },
      });
      expect(crossSession.status).toBe(401);
      await host.call("preview.close", { sessionId: secondSession.id });

      const pairCode = await host.call("devices.createPairingCode", {});
      const paired = await pairDevice(pairCode.code, "Phone Preview");
      const pairedLoad = await fetch(
        `${baseUrl}${session.proxyBaseUrl}/?token=${encodeURIComponent(paired.token)}`,
      );
      expect(pairedLoad.status).toBe(200);
      const pairedCookie = (pairedLoad.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      await host.call("devices.revoke", { deviceId: paired.device.id });
      const afterRevoke = await fetch(`${baseUrl}${session.proxyBaseUrl}/style.css`, {
        headers: { cookie: pairedCookie },
      });
      expect(afterRevoke.status).toBe(401);

      const upstreamSeen = seenHeaders.at(-1) ?? {};
      expect(upstreamSeen.authorization).toBeUndefined();
      expect(upstreamSeen.cookie).toBeUndefined();

      const blockedRedirect = await fetch(
        `${baseUrl}${session.proxyBaseUrl}/redirect?token=${encodeURIComponent(TOKEN)}`,
      );
      expect(blockedRedirect.status).toBe(502);
      expect(await blockedRedirect.text()).toContain(
        "Preview blocked redirect to non-loopback host",
      );

      const unauthorized = await fetch(`${baseUrl}${session.proxyBaseUrl}/?token=wrong&cookie=`);
      expect(unauthorized.status).toBe(401);

      await expect(host.call("preview.open", { url: "http://example.com/" })).rejects.toThrow(
        "Preview URL must point at 127.0.0.1, localhost or [::1]",
      );
      await expect(
        host.call("preview.open", {
          url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/`,
        }),
      ).rejects.toThrow(/must not point at Uriel itself/);

      expect(await host.call("preview.close", { sessionId: session.id })).toEqual({ ok: true });
    } finally {
      host.close();
    }
  });
});
