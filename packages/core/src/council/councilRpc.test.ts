import { describe, expect, expectTypeOf, it } from "vitest";

import { BackendRpc } from "../backends/backendContract.js";
import { RpcMethods, type RpcParams } from "../protocol/rpc.js";
import { TimerRpc } from "../timers/timerContract.js";
import { COUNCIL_PAGE_SIZE, CouncilRpc, CouncilStartParamsSchema } from "./councilRpc.js";

describe("CouncilStartParamsSchema", () => {
  it("accepts a bare question and trims it", () => {
    expect(CouncilStartParamsSchema.parse({ question: "  Which cache?  " })).toEqual({
      question: "Which cache?",
    });
  });

  it("rejects an empty question", () => {
    expect(CouncilStartParamsSchema.safeParse({ question: "   " }).success).toBe(false);
  });

  it("rejects more than eight voices", () => {
    const voice = { model: { profileId: "claude", model: "opus" } };
    const voices = Array.from({ length: 9 }, () => voice);
    expect(CouncilStartParamsSchema.safeParse({ question: "q", voices }).success).toBe(false);
  });

  it("caps verification rounds at four", () => {
    expect(
      CouncilStartParamsSchema.safeParse({ question: "q", maxVerificationRounds: 5 }).success,
    ).toBe(false);
  });
});

describe("councils.list", () => {
  const [params] = CouncilRpc["councils.list"];

  it("leaves it open whether the caller asked for a page, which 0.2.11 never does", () => {
    expect(params.parse({ projectId: "p1" })).toEqual({ projectId: "p1" });
    expect(params.parse({ cursor: "c1" })).toEqual({ cursor: "c1" });
  });

  it("gives at most fifty councils a page", () => {
    expect(params.parse({ limit: COUNCIL_PAGE_SIZE })).toEqual({ limit: 50 });
    expect(params.safeParse({ limit: 51 }).success).toBe(false);
  });
});

describe("feature tables in RpcMethods", () => {
  it("registers every council, backend and timer method with its own schemas", () => {
    const methods: Record<string, { params: unknown; result: unknown }> = RpcMethods;
    for (const table of [CouncilRpc, BackendRpc, TimerRpc]) {
      for (const [name, [params, result]] of Object.entries(table)) {
        expect(methods[name], name).toEqual({ params, result });
      }
    }
  });

  it("keeps typed params for table methods", () => {
    expectTypeOf<RpcParams<"councils.followUp">>().toEqualTypeOf<{
      councilId: string;
      question: string;
    }>();
  });
});
