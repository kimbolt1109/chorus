import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import type { AuthServicePort } from "@/domain/auth/authPort.js";
import type { PreviewServicePort } from "@/domain/preview/previewPort.js";
import {
  PREVIEW_COOKIE_NAME,
  PREVIEW_ISOLATED_COOKIE_NAME,
} from "@/domain/preview/previewService.js";

import {
  createPreviewHttpServer,
  handlePreviewRequest,
  MAIN_PREVIEW_SANDBOX_CSP,
  previewCookieValue,
  type PreviewAudience,
} from "./previewRoutes.js";

const SESSION_TOKEN = "session-token-for-tests";
const SESSION_ID = "sess-1";
const PAIRED_TOKEN = "paired-device-token";
const VIEWER_TOKEN = "read-only-device-token";
const VIEWER_ID = "device-2";

interface ProxiedRequest {
  path: string;
  search: string;
  headers: Record<string, string>;
}

interface Rig {
  base: string;
  proxied: ProxiedRequest[];
}

const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
});

function stubAuth(): AuthServicePort {
  const devices: Record<string, string | null> = {
    [SESSION_TOKEN]: null,
    [PAIRED_TOKEN]: "device-1",
    [VIEWER_TOKEN]: VIEWER_ID,
  };
  const getDevicePermissions = (deviceId: string | null) => ({
    filesystemWrite: deviceId !== VIEWER_ID,
  });
  return {
    sessionToken: SESSION_TOKEN,
    getDevicePermissions,
    authenticateToken: (token: string) => {
      const deviceId = devices[token];
      return deviceId === undefined
        ? null
        : { deviceId, permissions: getDevicePermissions(deviceId) };
    },
    isDeviceActive: () => true,
  } as unknown as AuthServicePort;
}

function stubPreview(proxied: ProxiedRequest[], upstreamHeaders: Record<string, string>) {
  return {
    getSession: (id: string) =>
      id === SESSION_ID
        ? { id, initialPath: "/", proxyBaseUrl: `/api/preview/${id}`, targetOrigin: "http://x" }
        : null,
    consumeGrant: (id: string, grant: string) =>
      id === SESSION_ID && grant === "good-grant" ? { deviceId: null } : null,
    proxy: (_id: string, request: ProxiedRequest) => {
      proxied.push({ path: request.path, search: request.search, headers: request.headers });
      return Promise.resolve({
        status: 200,
        headers: { "content-type": "text/html", ...upstreamHeaders },
        body: Buffer.from("<p>preview</p>"),
      });
    },
  } as unknown as PreviewServicePort;
}

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function startListener(
  audience: PreviewAudience,
  upstreamHeaders: Record<string, string> = {},
): Promise<Rig> {
  const proxied: ProxiedRequest[] = [];
  const deps = {
    auth: stubAuth(),
    preview: stubPreview(proxied, upstreamHeaders),
    audience,
  };
  const server =
    audience === "isolated"
      ? createPreviewHttpServer(deps).server
      : createServer((req, res) => {
          void handlePreviewRequest(req, res, new URL(req.url ?? "/", "http://127.0.0.1"), deps);
        });
  return { base: await listen(server), proxied };
}

const pageUrl = (rig: Rig, suffix = "/") => `${rig.base}/api/preview/${SESSION_ID}${suffix}`;

function cookieHeader(name: string, value: string): { cookie: string } {
  return { cookie: `${name}=${value}` };
}

describe("preview cookie audiences", () => {
  it("rejects the isolated listener's cookie on the main listener", async () => {
    const main = await startListener("main");
    const isolatedCookie = previewCookieValue(SESSION_TOKEN, SESSION_ID, null, "isolated");

    const asIsolatedName = await fetch(pageUrl(main), {
      headers: cookieHeader(PREVIEW_ISOLATED_COOKIE_NAME, isolatedCookie),
    });
    const renamedToMain = await fetch(pageUrl(main), {
      headers: cookieHeader(PREVIEW_COOKIE_NAME, isolatedCookie),
    });

    expect(asIsolatedName.status).toBe(401);
    expect(renamedToMain.status).toBe(401);
    expect(main.proxied).toEqual([]);
  });

  it("rejects the main listener's cookie on the isolated listener", async () => {
    const isolated = await startListener("isolated");
    const mainCookie = previewCookieValue(SESSION_TOKEN, SESSION_ID, null, "main");

    const asMainName = await fetch(pageUrl(isolated), {
      headers: cookieHeader(PREVIEW_COOKIE_NAME, mainCookie),
    });
    const renamedToIsolated = await fetch(pageUrl(isolated), {
      headers: cookieHeader(PREVIEW_ISOLATED_COOKIE_NAME, mainCookie),
    });

    expect(asMainName.status).toBe(401);
    expect(renamedToIsolated.status).toBe(401);
    expect(isolated.proxied).toEqual([]);
  });

  it("accepts each listener's own cookie", async () => {
    const main = await startListener("main");
    const isolated = await startListener("isolated");

    const mainPage = await fetch(pageUrl(main), {
      headers: cookieHeader(
        PREVIEW_COOKIE_NAME,
        previewCookieValue(SESSION_TOKEN, SESSION_ID, null, "main"),
      ),
    });
    const isolatedPage = await fetch(pageUrl(isolated), {
      headers: cookieHeader(
        PREVIEW_ISOLATED_COOKIE_NAME,
        previewCookieValue(SESSION_TOKEN, SESSION_ID, null, "isolated"),
      ),
    });

    expect(mainPage.status).toBe(200);
    expect(isolatedPage.status).toBe(200);
  });

  it("mints the cookie of the listener that served the grant", async () => {
    const main = await startListener("main");
    const isolated = await startListener("isolated");

    const viaMain = await fetch(pageUrl(main, "/_auth?grant=good-grant"), { redirect: "manual" });
    const viaIsolated = await fetch(pageUrl(isolated, "/_auth?grant=good-grant"), {
      redirect: "manual",
    });

    expect(viaMain.headers.get("set-cookie")).toMatch(new RegExp(`^${PREVIEW_COOKIE_NAME}=`));
    expect(viaIsolated.headers.get("set-cookie")).toMatch(
      new RegExp(`^${PREVIEW_ISOLATED_COOKIE_NAME}=`),
    );
  });

  it("mints the listener's own cookie when a token authenticates the page load", async () => {
    const isolated = await startListener("isolated");

    const response = await fetch(pageUrl(isolated, `/?token=${SESSION_TOKEN}`));

    expect(response.headers.get("set-cookie")).toMatch(
      new RegExp(`^${PREVIEW_ISOLATED_COOKIE_NAME}=`),
    );
  });
});

describe("a paired device without write access", () => {
  it.each<PreviewAudience>(["main", "isolated"])(
    "is refused by the %s listener when its token authenticates",
    async (audience) => {
      const rig = await startListener(audience);

      const response = await fetch(pageUrl(rig, `/admin?token=${VIEWER_TOKEN}`), {
        method: "DELETE",
      });

      expect(response.status).toBe(403);
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(rig.proxied).toEqual([]);
    },
  );

  it.each<[PreviewAudience, string]>([
    ["main", PREVIEW_COOKIE_NAME],
    ["isolated", PREVIEW_ISOLATED_COOKIE_NAME],
  ])("is refused by the %s listener when its cookie authenticates", async (audience, name) => {
    const rig = await startListener(audience);

    const response = await fetch(pageUrl(rig), {
      method: "POST",
      body: "x",
      headers: cookieHeader(
        name,
        previewCookieValue(SESSION_TOKEN, SESSION_ID, VIEWER_ID, audience),
      ),
    });

    expect(response.status).toBe(403);
    expect(rig.proxied).toEqual([]);
  });

  it("does not stop a device that may write from using its cookie", async () => {
    const main = await startListener("main");

    const response = await fetch(pageUrl(main), {
      headers: cookieHeader(
        PREVIEW_COOKIE_NAME,
        previewCookieValue(SESSION_TOKEN, SESSION_ID, "device-1", "main"),
      ),
    });

    expect(response.status).toBe(200);
  });
});

describe("main listener sandbox policy", () => {
  it("adds an opaque-origin sandbox policy to every proxied response", async () => {
    const main = await startListener("main");

    const response = await fetch(pageUrl(main, `/?token=${SESSION_TOKEN}`));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toBe(MAIN_PREVIEW_SANDBOX_CSP);
    expect(MAIN_PREVIEW_SANDBOX_CSP).not.toContain("allow-same-origin");
    expect(MAIN_PREVIEW_SANDBOX_CSP).not.toContain("allow-top-navigation");
  });

  it("appends the sandbox policy after the upstream policy", async () => {
    const main = await startListener("main", {
      "content-security-policy": "default-src 'self'",
    });

    const response = await fetch(pageUrl(main, `/?token=${SESSION_TOKEN}`));

    expect(response.headers.get("content-security-policy")).toBe(
      `default-src 'self', ${MAIN_PREVIEW_SANDBOX_CSP}`,
    );
  });

  it("leaves the isolated listener's responses without the sandbox policy", async () => {
    const isolated = await startListener("isolated");

    const response = await fetch(pageUrl(isolated, `/?token=${SESSION_TOKEN}`));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toBeNull();
  });
});

describe("query token forwarding", () => {
  it("forwards a previewed app's own token parameter untouched when a cookie authenticates", async () => {
    const main = await startListener("main");

    await fetch(pageUrl(main, "/?token=abc&q=a%20b"), {
      headers: cookieHeader(
        PREVIEW_COOKIE_NAME,
        previewCookieValue(SESSION_TOKEN, SESSION_ID, null, "main"),
      ),
    });

    expect(main.proxied.at(-1)?.search).toBe("?token=abc&q=a%20b");
  });

  it("forwards a foreign token parameter when a Bearer header authenticates the request", async () => {
    const main = await startListener("main");

    await fetch(pageUrl(main, "/?token=jupyter-token&x=1"), {
      headers: { authorization: `Bearer ${SESSION_TOKEN}` },
    });

    expect(main.proxied.at(-1)?.search).toBe("?token=jupyter-token&x=1");
  });

  it("strips the Chorus token that authenticated the request and nothing else", async () => {
    const main = await startListener("main");

    await fetch(pageUrl(main, `/?keep=1&token=${SESSION_TOKEN}&other=2`));
    expect(main.proxied.at(-1)?.search).toBe("?keep=1&other=2");

    await fetch(pageUrl(main, `/?token=${PAIRED_TOKEN}`));
    expect(main.proxied.at(-1)?.search).toBe("");
  });

  it("does not re-encode the rest of the query when it strips the token", async () => {
    const main = await startListener("main");

    await fetch(pageUrl(main, `/?name=a%20b&token=${SESSION_TOKEN}&plus=1%2B1&sp=a+b`));

    expect(main.proxied.at(-1)?.search).toBe("?name=a%20b&plus=1%2B1&sp=a+b");
  });

  it("rejects an unknown token instead of forwarding it", async () => {
    const main = await startListener("main");

    const response = await fetch(pageUrl(main, "/?token=abc"));

    expect(response.status).toBe(401);
    expect(main.proxied).toEqual([]);
  });
});

describe("isolated listener shutdown", () => {
  it("does not stay bound when it is closed before its listen call completes", async () => {
    const listener = createPreviewHttpServer({
      auth: stubAuth(),
      preview: stubPreview([], {}),
      audience: "isolated",
    });
    try {
      listener.listen(0, "127.0.0.1");
      expect(listener.server.listening).toBe(false);

      await listener.close();
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(listener.server.listening).toBe(false);
      expect(listener.server.address()).toBeNull();
    } finally {
      listener.server.close();
    }
  });

  it("closes a listener that finished binding and tolerates closing twice", async () => {
    const listener = createPreviewHttpServer({
      auth: stubAuth(),
      preview: stubPreview([], {}),
      audience: "isolated",
    });
    listener.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => listener.server.once("listening", () => resolve()));
    expect(listener.server.listening).toBe(true);

    await listener.close();
    await listener.close();

    expect(listener.server.listening).toBe(false);
  });

  it("resolves close when the listener never bound", async () => {
    const listener = createPreviewHttpServer({
      auth: stubAuth(),
      preview: stubPreview([], {}),
      audience: "isolated",
    });

    await expect(listener.close()).resolves.toBeUndefined();
  });
});
