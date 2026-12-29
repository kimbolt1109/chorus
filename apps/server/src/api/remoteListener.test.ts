import { createServer as createNetServer, type AddressInfo } from "node:net";
import { createServer as createHttpNodeServer } from "node:http";
import type { NetworkInterfaceInfo } from "node:os";

import { ConflictError, ValidationError } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { startApiTestHarness, type ApiTestHarness } from "@tests/integration/api/testHarness.js";

import { buildPairingUrls, getBridgeBaseUrl, RemoteListenerManager } from "./remoteListener.js";

async function reserveFreePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

describe("buildPairingUrls and getBridgeBaseUrl", () => {
  it("has no bridge address while unbound", () => {
    expect(getBridgeBaseUrl(null)).toBeNull();
    expect(getBridgeBaseUrl(createHttpNodeServer())).toBeNull();
  });

  // 127.0.0.2 stands in for the LAN or Tailscale address an owner may set as APP_HOST. Nothing
  // listens on 127.0.0.1 then, and the bridge routes take no call from any other address.
  it.each([
    ["127.0.0.1", "http://127.0.0.1"],
    ["0.0.0.0", "http://127.0.0.1"],
    ["::1", "http://[::1]"],
    ["127.0.0.2", null],
  ])("bound to %s it gives programs on this computer %s", async (host, expected) => {
    const server = createHttpNodeServer((_req, res) => res.end("here"));
    await new Promise<void>((resolve) => server.listen(0, host, resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const url = getBridgeBaseUrl(server);
      expect(url).toBe(expected === null ? null : `${expected}:${port}`);
      if (url !== null) expect(await (await fetch(url)).text()).toBe("here");
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("names the address a phone can reach when the main server has one of its own", async () => {
    const server = createHttpNodeServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.2", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const urls = buildPairingUrls({
        publicUrl: `http://127.0.0.2:${port}`,
        publicUrlExplicit: false,
        primaryServer: server,
        remoteAddress: null,
      });

      expect(urls).toEqual([`http://127.0.0.2:${port}/pair`]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("uses explicit APP_PUBLIC_URL trimmed of trailing slashes without any token", () => {
    const urls = buildPairingUrls({
      publicUrl: "https://chorus.tail.ts.net///",
      publicUrlExplicit: true,
      primaryServer: null,
      remoteAddress: { host: "0.0.0.0", port: 4317 },
    });

    expect(urls).toEqual(["https://chorus.tail.ts.net/pair"]);
  });

  it("lists the network addresses for a wildcard listener, the Tailscale one first", () => {
    const fakeInterfaces = (): NodeJS.Dict<NetworkInterfaceInfo[]> => ({
      lo: [
        {
          address: "127.0.0.1",
          netmask: "255.0.0.0",
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: true,
          cidr: "127.0.0.1/8",
        },
      ],
      eth0: [
        {
          address: "192.168.1.42",
          netmask: "255.255.255.0",
          family: "IPv4",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "192.168.1.42/24",
        },
        {
          address: "fe80::1",
          netmask: "ffff:ffff:ffff:ffff::",
          family: "IPv6",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "fe80::1/64",
          scopeid: 1,
        },
      ],
      tailscale0: [
        {
          address: "100.64.0.9",
          netmask: "255.192.0.0",
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: false,
          cidr: "100.64.0.9/10",
        },
      ],
    });

    const urls = buildPairingUrls({
      publicUrl: "http://127.0.0.1:3001",
      publicUrlExplicit: false,
      primaryServer: null,
      remoteAddress: { host: "0.0.0.0", port: 4317 },
      readNetworkInterfaces: fakeInterfaces,
    });

    expect(urls).toEqual(["http://100.64.0.9:4317/pair", "http://192.168.1.42:4317/pair"]);
  });

  it("falls back to the primary bound origin when remote access is disabled", async () => {
    const server = createHttpNodeServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const urls = buildPairingUrls({
        publicUrl: "http://127.0.0.1:0",
        publicUrlExplicit: false,
        primaryServer: server,
        remoteAddress: null,
      });
      expect(urls).toEqual([`http://127.0.0.1:${port}/pair`]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("RemoteListenerManager", () => {
  let harness: ApiTestHarness | null = null;
  let manager: RemoteListenerManager | null = null;

  afterEach(async () => {
    if (manager !== null) {
      await manager.close();
      manager = null;
    }
    if (harness !== null) {
      await harness.close();
      harness = null;
    }
  });

  it("binds, serves /api/health, blocks /mcp/team/, rejects occupied ports, and unbinds cleanly", async () => {
    harness = await startApiTestHarness();
    const { createRpcRouter } = await import("./rpcRouter.js");
    manager = new RemoteListenerManager({
      httpDeps: {
        auth: harness.auth,
        attachments: {
          save: async () => {
            throw new Error("unused");
          },
          read: async () => null,
          holds: () => false,
        },
        rpc: createRpcRouter(harness.rpcDeps),
        streamHub: harness.rig.hub,
        liveOutput: harness.liveOutput,
      },
      primaryAddress: () => ({ host: "127.0.0.1", port: harness!.port }),
    });

    // Rejects invalid empty host and primary port collision.
    await expect(manager.sync({ enabled: true, host: "   ", port: 4317 })).rejects.toThrow(
      ValidationError,
    );
    await expect(
      manager.sync({ enabled: true, host: "127.0.0.1", port: harness.port }),
    ).rejects.toThrow(ConflictError);

    // Rejects already-occupied port.
    const blocker = createNetServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const blockedPort = (blocker.address() as AddressInfo).port;
    try {
      await expect(
        manager.sync({ enabled: true, host: "127.0.0.1", port: blockedPort }),
      ).rejects.toThrow(ConflictError);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }

    // Enables on a free port, serves /api/health, and blocks /mcp/team/.
    const remotePort = await reserveFreePort();
    await manager.sync({ enabled: true, host: "127.0.0.1", port: remotePort });
    expect(manager.address()).toEqual({ host: "127.0.0.1", port: remotePort });

    const health = await fetch(`http://127.0.0.1:${remotePort}/api/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, protocol: 1 });

    const mcp = await fetch(`http://127.0.0.1:${remotePort}/mcp/team/team-agent-secret`, {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcp.status).toBe(404);

    // Disables and unbinds cleanly.
    await manager.sync({ enabled: false, host: "127.0.0.1", port: remotePort });
    expect(manager.address()).toBeNull();
    await expect(fetch(`http://127.0.0.1:${remotePort}/api/health`)).rejects.toThrow();
  });
});
