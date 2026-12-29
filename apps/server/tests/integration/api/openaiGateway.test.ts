import { GroupSchema, OpenAiModelDescriptorSchema, type Group } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CouncilServicePort } from "@/domain/council/councilPorts.js";

import { aCouncil } from "@tests/support/councils.js";

import { startApiTestHarness, type ApiTestHarness } from "./testHarness.js";

function aGroup(): Group {
  return GroupSchema.parse({
    id: "balanced",
    name: "Balanced",
    members: [
      { id: "m1", ref: { profileId: "p1", model: "a" }, seats: ["voice"], strength: "standard" },
      { id: "m2", ref: { profileId: "p2", model: "b" }, seats: ["voice"], strength: "standard" },
    ],
    policy: {},
  });
}

function aCouncilService(): CouncilServicePort {
  return {
    start: vi.fn(() => aCouncil()),
    run: vi.fn(async () => ({
      council: aCouncil({ status: "failed", error: "No voices answered" }),
      usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
    })),
    waitFor: vi.fn(async () => ({
      council: aCouncil(),
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    })),
    startFollowUp: vi.fn(() => aCouncil()),
    followUp: vi.fn(async () => aCouncil()),
    cancel: vi.fn(async () => aCouncil()),
    get: vi.fn(() => null),
    list: vi.fn(() => ({ councils: [], nextCursor: null })),
    listEvents: vi.fn(() => []),
    listGroups: vi.fn(() => [aGroup()]),
    subscribe: vi.fn(() => () => undefined),
    shutdown: vi.fn(async () => undefined),
  };
}

describe("OpenAI-compatible gateway over the HTTP server", () => {
  let harness: ApiTestHarness | null = null;

  afterEach(async () => {
    if (harness !== null) {
      await harness.close();
      harness = null;
    }
  });

  it("answers 401 to a request with no token or a wrong token", async () => {
    harness = await startApiTestHarness({ council: aCouncilService() });

    const noToken = await fetch(`${harness.baseUrl}/v1/models`);
    expect(noToken.status).toBe(401);
    expect(await noToken.json()).toEqual({
      error: { code: "unauthorized", type: "authentication_error", message: "Unauthorized" },
    });

    const wrongToken = await fetch(`${harness.baseUrl}/v1/models`, {
      headers: { authorization: "Bearer not-the-session-token" },
    });
    expect(wrongToken.status).toBe(401);

    const chat = await fetch(`${harness.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "uriel/council", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(chat.status).toBe(401);
  });

  it("lists the Uriel models and the saved groups for the session token", async () => {
    harness = await startApiTestHarness({ council: aCouncilService() });

    const res = await fetch(`${harness.baseUrl}/v1/models`, {
      headers: { authorization: `Bearer ${harness.sessionToken}` },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { object: string; data: unknown[] };
    expect(body.object).toBe("list");
    const models = body.data.map((entry) => OpenAiModelDescriptorSchema.parse(entry));
    expect(models.map((model) => model.id)).toEqual([
      "uriel/fugu",
      "uriel/council",
      "uriel/quick-poll",
      "uriel/debate",
      "uriel/group/balanced",
    ]);
    expect(models.every((model) => model.owned_by === "uriel")).toBe(true);
  });

  it("accepts the token of a paired device, the same as the rest of the API", async () => {
    harness = await startApiTestHarness({ council: aCouncilService() });
    const { code } = harness.auth.createPairingCode();
    const pairRes = await fetch(`${harness.baseUrl}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, deviceName: "Laptop" }),
    });
    const paired = (await pairRes.json()) as { token: string };

    const res = await fetch(`${harness.baseUrl}/v1/models`, {
      headers: { authorization: `Bearer ${paired.token}` },
    });

    expect(res.status).toBe(200);
  });

  it("runs a chat completion on the council service and reports a failed council as an error finish", async () => {
    const council = aCouncilService();
    harness = await startApiTestHarness({ council });

    const res = await fetch(`${harness.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${harness.sessionToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "uriel/quick-poll",
        messages: [{ role: "user", content: "Should we ship?" }],
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      choices: Array<{ message: { content: string }; finish_reason: string }>;
      usage: { total_tokens: number };
    };
    expect(body.choices[0]?.finish_reason).toBe("error");
    expect(body.choices[0]?.message.content).toBe("No voices answered");
    expect(body.usage.total_tokens).toBe(5);
    expect(council.run).toHaveBeenCalledWith(
      expect.objectContaining({ question: "Should we ship?", format: "quick_poll" }),
      expect.anything(),
    );
  });

  // Its agents read the project, so all of the owner's hooks have to run, as over councils.start.
  it.each([
    ["whole", false],
    ["streamed", true],
  ])("tells the council that a device may not write, for a %s answer", async (_how, stream) => {
    const council = aCouncilService();
    harness = await startApiTestHarness({ council });
    const { auth, baseUrl, sessionToken } = harness;
    const { code } = auth.createPairingCode({ filesystemWrite: false });
    const { device, token } = auth.redeemPairingCode(code, "Phone");
    const optionsFor = async (bearer: string) => {
      const res = await fetch(`${baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "uriel/council",
          messages: [{ role: "user", content: "Which?" }],
          stream,
        }),
      });
      expect(res.status).toBe(200);
      await res.text();
      return vi.mocked(council.run).mock.lastCall?.[1];
    };

    expect(await optionsFor(token)).toMatchObject({ withoutWriteAccess: true });
    expect(await optionsFor(sessionToken)).not.toHaveProperty("withoutWriteAccess");

    auth.updateDevicePermissions(device.id, { filesystemWrite: true });
    expect(await optionsFor(token)).not.toHaveProperty("withoutWriteAccess");
  });

  it("answers 404 for the gateway paths when no council service is mounted", async () => {
    harness = await startApiTestHarness({ withStaticSite: false });

    const res = await fetch(`${harness.baseUrl}/v1/models`, {
      headers: { authorization: `Bearer ${harness.sessionToken}` },
    });

    expect(res.status).toBe(404);
  });
});
