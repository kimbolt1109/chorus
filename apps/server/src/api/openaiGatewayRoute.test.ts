import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  CouncilSchema,
  OpenAiChatResponseSchema,
  OpenAiModelDescriptorSchema,
  type Group,
  type ModelRef,
} from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { buildUrielMeta, handleOpenAiGatewayRequest } from "@/api/openaiGatewayRoute.js";
import type { AuthServicePort } from "@/domain/auth/authPort.js";
import type {
  CouncilModelResolver,
  CouncilTurnRequest,
  CouncilTurnRunner,
} from "@/domain/council/councilPorts.js";
import { CouncilService } from "@/domain/council/councilService.js";

const VALID_TOKEN = "uriel-gateway-test-token";
const VOICE_A: ModelRef = { profileId: "claude", model: "claude-opus-5-5" };
const VOICE_B: ModelRef = { profileId: "codex", model: "gpt-6.2-sol" };

const SAMPLE_GROUPS: Group[] = [
  {
    id: "balanced",
    name: "Balanced",
    members: [
      { id: "m1", ref: VOICE_A, seats: ["lead", "voice"], strength: "heavy", lens: null },
      { id: "m2", ref: VOICE_B, seats: ["reviewer", "voice"], strength: "standard", lens: null },
    ],
    policy: {
      maxParallel: 3,
      reviewersPerTask: 1,
      maxReviewRounds: 2,
      passScore: 80,
      usageCutoffPercent: 85,
      requirePlanApproval: true,
      requireFinalApproval: true,
      reviewIsolation: "allow_isolated",
      budget: { maxAgentTurns: null, maxMinutes: null },
    },
    advancedRouting: null,
  },
  {
    id: "thorough",
    name: "Thorough",
    members: [
      { id: "m1", ref: VOICE_A, seats: ["lead", "voice"], strength: "heavy", lens: null },
      { id: "m2", ref: VOICE_B, seats: ["reviewer", "voice"], strength: "heavy", lens: null },
    ],
    policy: {
      maxParallel: 3,
      reviewersPerTask: 2,
      maxReviewRounds: 3,
      passScore: 85,
      usageCutoffPercent: 85,
      requirePlanApproval: true,
      requireFinalApproval: true,
      reviewIsolation: "allow_isolated",
      budget: { maxAgentTurns: null, maxMinutes: null },
    },
    advancedRouting: null,
  },
];

const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
});

function makeAuthStub(): AuthServicePort {
  return {
    sessionToken: VALID_TOKEN,
    verifyToken: (token: string) => token === VALID_TOKEN,
    authenticateToken: (token: string) =>
      token === VALID_TOKEN ? { deviceId: null, permissions: { filesystemWrite: true } } : null,
    isDeviceActive: () => true,
  } as unknown as AuthServicePort;
}

function makeFakeCouncilService(seenRequests: CouncilTurnRequest[] = []): CouncilService {
  const turnRunner: CouncilTurnRunner = {
    async runTurn(req) {
      seenRequests.push(req);
      if (req.role === "thinker") {
        return {
          rawText:
            'Plan.\n```uriel-plan\n{"summary":"Evaluate caching options","subproblems":["Durability"],"acceptanceChecks":["Survives restart"],"suggestedLenses":["Reliability","Simplicity"]}\n```',
          inputTokens: 40,
          outputTokens: 20,
          threadId: "th-thinker",
        };
      }
      if (req.role === "voice" && req.prompt.includes("anonymous peer cross-check")) {
        const other = req.seatId === "seat-voice-a" ? "B" : "A";
        return {
          rawText: `Critique.\n\`\`\`uriel-critique\n{"ranking":["${other}"],"notes":[{"label":"${other}","strongest":"solid","problems":[]}],"changedPosition":false,"revisedPosition":null}\n\`\`\``,
          inputTokens: 30,
          outputTokens: 15,
          threadId: req.threadId ?? null,
        };
      }
      if (req.role === "voice") {
        return {
          rawText: `Proposal from ${req.seatId}.\n\`\`\`uriel-answer\n{"position":"Use SQLite WAL","confidence":"high","keyPoints":["Durable across crashes"]}\n\`\`\``,
          inputTokens: 50,
          outputTokens: 25,
          threadId: `th-${req.seatId}`,
        };
      }
      if (req.role === "verifier") {
        return {
          rawText:
            'Verified.\n```uriel-verification\n{"passed":true,"winningLabel":"A","score":95,"checks":[{"check":"Survives restart","met":true,"evidence":"WAL persistence confirmed"}],"requiredFixes":[]}\n```',
          inputTokens: 45,
          outputTokens: 20,
          threadId: "th-verifier",
        };
      }
      return {
        rawText:
          'Synthesis.\n```uriel-decision\n{"recommendation":"Enable SQLite WAL with idle checkpointing.","reasons":["Crash-safe","Concurrent reads"],"agreement":"unanimous","dissent":[],"confidence":"high","openQuestions":[],"nextSteps":["Add WAL pragma on open"]}\n```',
        inputTokens: 60,
        outputTokens: 30,
        threadId: "th-chair",
      };
    },
  };

  const modelResolver: CouncilModelResolver = {
    getGroup: (id) => SAMPLE_GROUPS.find((g) => g.id === id) ?? null,
    getDefaultGroup: () => SAMPLE_GROUPS[0] ?? null,
    listGroups: () => SAMPLE_GROUPS,
    listAvailableModels: () => [VOICE_A, VOICE_B],
  };

  let idSeq = 0;
  return new CouncilService({
    turnRunner,
    modelResolver,
    idGenerator: () => {
      idSeq += 1;
      return `gw-council-${idSeq}`;
    },
  });
}

async function startGatewayServer(council = makeFakeCouncilService()): Promise<{
  baseUrl: string;
  council: CouncilService;
}> {
  const auth = makeAuthStub();
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    void handleOpenAiGatewayRequest(req, res, url, {
      auth,
      council,
      now: () => 1_765_240_000_000,
    }).then((handled) => {
      if (!handled && !res.headersSent) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not_found" }));
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${address.port}`, council };
}

describe("openaiGatewayRoute", () => {
  it("rejects unauthorized requests with 401 when token is missing or invalid", async () => {
    const { baseUrl } = await startGatewayServer();

    const noAuthModels = await fetch(`${baseUrl}/v1/models`);
    expect(noAuthModels.status).toBe(401);

    const badAuthChat = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: "Bearer wrong-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "uriel/fugu",
        messages: [{ role: "user", content: "Hello" }],
      }),
    });
    expect(badAuthChat.status).toBe(401);
    const body = (await badAuthChat.json()) as { error: { code: string } };
    expect(body.error.code).toBe("unauthorized");
  });

  it("returns built-in uriel models and configured uriel/group/<id> models on GET /v1/models", async () => {
    const { baseUrl } = await startGatewayServer();

    const res = await fetch(`${baseUrl}/v1/models`, {
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
    });
    expect(res.status).toBe(200);

    const json = (await res.json()) as { object: string; data: unknown[] };
    expect(json.object).toBe("list");
    const descriptors = json.data.map((entry) => OpenAiModelDescriptorSchema.parse(entry));
    const ids = descriptors.map((entry) => entry.id);

    expect(ids).toEqual([
      "uriel/fugu",
      "uriel/council",
      "uriel/quick-poll",
      "uriel/debate",
      "uriel/group/balanced",
      "uriel/group/thorough",
    ]);
    for (const item of descriptors) {
      expect(item.owned_by).toBe("uriel");
      expect(item.object).toBe("model");
    }
  });

  it("handles non-streaming POST /v1/chat/completions with OpenAiChatResponse and uriel_meta", async () => {
    const seenRequests: CouncilTurnRequest[] = [];
    const council = makeFakeCouncilService(seenRequests);
    const { baseUrl } = await startGatewayServer(council);

    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${VALID_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "uriel/fugu",
        messages: [
          { role: "system", content: "Focus on SQLite durability." },
          { role: "user", content: "Should we enable WAL mode?" },
        ],
        stream: false,
        uriel_project_id: "proj-main",
      }),
    });

    expect(res.status).toBe(200);
    const raw = await res.json();
    const parsed = OpenAiChatResponseSchema.parse(raw);

    expect(parsed.object).toBe("chat.completion");
    expect(parsed.model).toBe("uriel/fugu");
    expect(parsed.choices[0]?.finish_reason).toBe("stop");
    expect(parsed.choices[0]?.message.role).toBe("assistant");
    expect(parsed.choices[0]?.message.content).toContain(
      "Enable SQLite WAL with idle checkpointing.",
    );
    expect(parsed.usage.total_tokens).toBe(
      parsed.usage.prompt_tokens + parsed.usage.completion_tokens,
    );
    expect(parsed.usage.total_tokens).toBeGreaterThan(0);
    expect(parsed.uriel_meta).toEqual({
      councilId: "gw-council-1",
      format: "fugu",
      agreement: "unanimous",
      confidence: "high",
      voicesParticipated: 2,
      verificationPassed: true,
    });
    expect(seenRequests.some((r) => r.projectId === "proj-main")).toBe(true);
    expect(seenRequests.some((r) => r.prompt.includes("Focus on SQLite durability."))).toBe(true);
  });

  it("handles streaming SSE POST /v1/chat/completions with valid chunks, uriel_meta, and [DONE]", async () => {
    const { baseUrl } = await startGatewayServer();

    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${VALID_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "uriel/group/thorough",
        messages: [{ role: "user", content: "Compare cache eviction strategies" }],
        stream: true,
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const text = await res.text();
    const dataPayloads = text
      .split(/\r?\n\r?\n/)
      .flatMap((block) => block.split(/\r?\n/))
      .filter((line) => line.startsWith("data: "))
      .map((line) => line.slice("data: ".length).trim());

    expect(dataPayloads.length).toBeGreaterThanOrEqual(3);
    expect(dataPayloads.at(-1)).toBe("[DONE]");

    const chunks = dataPayloads.slice(0, -1).map(
      (payload) =>
        JSON.parse(payload) as {
          id: string;
          object: string;
          model: string;
          choices: Array<{
            index: number;
            delta: { role?: string; content?: string };
            finish_reason: string | null;
          }>;
          usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
          uriel_meta?: {
            councilId: string;
            format: string;
            agreement: string | null;
            confidence: string | null;
            voicesParticipated: number;
            verificationPassed: boolean | null;
          };
        },
    );

    expect(chunks[0]?.object).toBe("chat.completion.chunk");
    expect(chunks[0]?.choices[0]?.delta.role).toBe("assistant");
    expect(chunks[0]?.model).toBe("uriel/group/thorough");

    const assembled = chunks.map((c) => c.choices[0]?.delta.content ?? "").join("");
    expect(assembled).toContain("Enable SQLite WAL with idle checkpointing.");

    const finalChunk = chunks.at(-1);
    expect(finalChunk?.choices[0]?.finish_reason).toBe("stop");
    expect(finalChunk?.usage?.total_tokens).toBeGreaterThan(0);
    expect(finalChunk?.uriel_meta).toEqual({
      councilId: "gw-council-1",
      format: "fugu",
      agreement: "unanimous",
      confidence: "high",
      voicesParticipated: 2,
      verificationPassed: true,
    });
  });

  it.each(["gpt-4o", "uriel/fugu-ultra"])(
    "runs the unrecognised model %s as a plain council, under the name the client sent",
    async (model) => {
      const seenRequests: CouncilTurnRequest[] = [];
      const { baseUrl } = await startGatewayServer(makeFakeCouncilService(seenRequests));

      const res = await fetch(`${baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${VALID_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "user", content: "Cache how?" }] }),
      });

      const parsed = OpenAiChatResponseSchema.parse(await res.json());
      expect(parsed.model).toBe(model);
      expect(parsed.uriel_meta?.format).toBe("council");
      expect(seenRequests.map((request) => request.role)).not.toContain("verifier");
    },
  );

  it("returns 400 for malformed JSON or invalid chat completion request bodies and 404 for unknown group", async () => {
    const { baseUrl } = await startGatewayServer();

    const invalidJson = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${VALID_TOKEN}`,
        "content-type": "application/json",
      },
      body: "{not-json",
    });
    expect(invalidJson.status).toBe(400);

    const emptyMessages = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${VALID_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "uriel/fugu", messages: [] }),
    });
    expect(emptyMessages.status).toBe(400);

    const missingGroup = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${VALID_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "uriel/group/nonexistent",
        messages: [{ role: "user", content: "Hello" }],
      }),
    });
    expect(missingGroup.status).toBe(404);

    const wrongMethod = await fetch(`${baseUrl}/v1/models`, {
      method: "POST",
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
    });
    expect(wrongMethod.status).toBe(405);

    const unrelated = await fetch(`${baseUrl}/api/health`, {
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
    });
    expect(unrelated.status).toBe(404);
  });

  it("supports uriel_group_id overrides, multimodal text parts, and error finish_reason on failed council", async () => {
    const seenRequests: CouncilTurnRequest[] = [];
    const council = makeFakeCouncilService(seenRequests);
    const { baseUrl } = await startGatewayServer(council);

    const multimodalRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${VALID_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "uriel/council",
        uriel_group_id: "thorough",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Line one." },
              { type: "text", text: "Line two." },
            ],
          },
        ],
      }),
    });
    expect(multimodalRes.status).toBe(200);
    const multimodalParsed = OpenAiChatResponseSchema.parse(await multimodalRes.json());
    expect(multimodalParsed.uriel_meta?.format).toBe("council");
    expect(multimodalParsed.uriel_meta?.verificationPassed).toBeNull();
    expect(seenRequests.some((r) => r.prompt.includes("Line one.\nLine two."))).toBe(true);

    // Failed council (e.g., < 2 voices answered) maps cleanly to finish_reason: "error"
    const failingRunner: CouncilTurnRunner = {
      async runTurn() {
        throw new Error("All providers unavailable");
      },
    };
    const failingCouncil = new CouncilService({
      turnRunner: failingRunner,
      modelResolver: {
        getGroup: (id) => SAMPLE_GROUPS.find((g) => g.id === id) ?? null,
        getDefaultGroup: () => SAMPLE_GROUPS[0] ?? null,
        listGroups: () => SAMPLE_GROUPS,
        listAvailableModels: () => [VOICE_A, VOICE_B],
      },
      idGenerator: () => "gw-fail-1",
    });
    const failingGateway = await startGatewayServer(failingCouncil);
    const failRes = await fetch(`${failingGateway.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${VALID_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "uriel/quick-poll",
        messages: [{ role: "user", content: "Will this fail cleanly?" }],
      }),
    });
    expect(failRes.status).toBe(200);
    const failParsed = OpenAiChatResponseSchema.parse(await failRes.json());
    expect(failParsed.choices[0]?.finish_reason).toBe("error");
    expect(failParsed.uriel_meta?.agreement).toBeNull();
    expect(failParsed.uriel_meta?.confidence).toBeNull();
    expect(failParsed.uriel_meta?.voicesParticipated).toBe(0);
  });
});

describe("buildUrielMeta", () => {
  const verdict = (round: number, passed: boolean) => ({
    seatId: "s-v",
    round,
    rawText: "",
    block: { passed, winningLabel: "A", score: 50, checks: [], requiredFixes: [] },
    at: "2026-12-09T00:00:00.000Z",
  });
  const councilDecidedOn = (round: number, verifications: ReturnType<typeof verdict>[]) =>
    CouncilSchema.parse({
      id: "c-1",
      projectId: null,
      question: "WAL?",
      format: "fugu",
      status: "decided",
      round: 2,
      seats: [],
      verifications,
      decision: {
        seatId: "s-chair",
        round,
        rawText: "",
        block: { recommendation: "Yes", agreement: "unanimous", confidence: "high" },
        at: "2026-12-09T00:00:00.000Z",
      },
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
    });

  it("reports the verdict on the round the chair decided on", () => {
    const council = councilDecidedOn(1, [verdict(1, true), verdict(2, false)]);

    expect(buildUrielMeta(council).verificationPassed).toBe(true);
  });

  it("reports none when that round was never checked", () => {
    const council = councilDecidedOn(2, [verdict(1, false)]);

    expect(buildUrielMeta(council).verificationPassed).toBeNull();
  });
});
