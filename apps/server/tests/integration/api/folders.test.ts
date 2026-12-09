import { afterEach, describe, expect, it } from "vitest";

import { openWsClient, startApiTestHarness, type ApiTestHarness } from "./testHarness.js";

describe("folder browsing over the WebSocket", () => {
  let harness: ApiTestHarness | null = null;

  afterEach(async () => {
    if (harness !== null) {
      await harness.close();
      harness = null;
    }
  });

  async function pairedDeviceToken(rig: ApiTestHarness): Promise<string> {
    const { code } = rig.auth.createPairingCode();
    const response = await fetch(`${rig.baseUrl}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: code.toLowerCase().replace("-", ""), deviceName: "Phone" }),
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { token: string }).token;
  }

  it("lets the host browse and search", async () => {
    harness = await startApiTestHarness();
    const host = await openWsClient(`${harness.wsBaseUrl}/ws?token=${harness.sessionToken}`);

    host.send({ t: "req", id: 1, method: "folders.browse", params: { path: "C:\\code" } });
    expect(await host.nextFrame()).toMatchObject({
      t: "res",
      id: 1,
      ok: true,
      result: { path: "C:\\code", entries: [expect.objectContaining({ name: "app" })] },
    });

    host.send({ t: "req", id: 2, method: "folders.search", params: { query: "side proj" } });
    expect(await host.nextFrame()).toMatchObject({
      t: "res",
      id: 2,
      ok: true,
      result: { hits: [expect.objectContaining({ name: "Side projects" })], partial: false },
    });
    expect(harness.rpcDeps.folders.browse).toHaveBeenCalledWith({ path: "C:\\code" });
    expect(harness.rpcDeps.folders.search).toHaveBeenCalledWith({ query: "side proj" }, "host");
    await host.close();
  });

  it("refuses a paired device and never reaches the service", async () => {
    harness = await startApiTestHarness();
    const token = await pairedDeviceToken(harness);
    const phone = await openWsClient(`${harness.wsBaseUrl}/ws?token=${encodeURIComponent(token)}`);

    phone.send({ t: "req", id: 1, method: "folders.browse", params: { path: null } });
    expect(await phone.nextFrame()).toMatchObject({
      t: "err",
      id: 1,
      error: { code: "conflict", message: "Only the host session can browse folders" },
    });
    phone.send({ t: "req", id: 2, method: "folders.search", params: { query: "side" } });
    expect(await phone.nextFrame()).toMatchObject({
      t: "err",
      id: 2,
      error: { code: "conflict", message: "Only the host session can browse folders" },
    });
    expect(harness.rpcDeps.folders.browse).not.toHaveBeenCalled();
    expect(harness.rpcDeps.folders.search).not.toHaveBeenCalled();
    await phone.close();
  });

  it("rejects an empty search before the service sees it", async () => {
    harness = await startApiTestHarness();
    const host = await openWsClient(`${harness.wsBaseUrl}/ws?token=${harness.sessionToken}`);
    host.send({ t: "req", id: 1, method: "folders.search", params: { query: "  " } });
    expect(await host.nextFrame()).toMatchObject({
      t: "err",
      id: 1,
      error: { code: "validation" },
    });
    expect(harness.rpcDeps.folders.search).not.toHaveBeenCalled();
    await host.close();
  });
});
