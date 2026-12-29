import { describe, expect, it } from "vitest";

import { spendEvenly } from "./accountOrder.js";
import {
  CAPABILITIES,
  CLAUDE,
  CODEX,
  modelRef,
  profile,
  routingContext,
  usageUntil,
} from "./team.fixtures.js";

describe("which of several accounts with the same model is used", () => {
  const SECOND = "claude-second";
  const [first, second] = [modelRef(CLAUDE, "opus"), modelRef(SECOND, "opus")];
  const other = modelRef(CODEX, "sol");
  const ctx = (quota: Record<string, ReturnType<typeof usageUntil>>) =>
    routingContext({
      quota,
      usageReserve: "auto",
      profiles: [
        { profile: profile(CLAUDE, "claude"), capabilities: CAPABILITIES },
        { profile: profile(SECOND, "claude"), capabilities: CAPABILITIES },
        { profile: profile(CODEX, "codex"), capabilities: CAPABILITIES },
      ],
    });
  /** Much is left on the second account, and its week is over tomorrow. */
  const quota = {
    [CLAUDE]: usageUntil(CLAUDE, { used: 40, hours: 100 }),
    [SECOND]: usageUntil(SECOND, { used: 40, hours: 24 }),
  };

  it("is the one with the most left for each hour until its reset", () => {
    expect(spendEvenly([first, second], ctx(quota))).toEqual([second, first]);
    const busier = { ...quota, [SECOND]: usageUntil(SECOND, { used: 95, hours: 24 }) };
    expect(spendEvenly([first, second], ctx(busier))).toEqual([first, second]);
  });

  it("counts the fullest window of an account, and a reset within minutes as a quarter of an hour", () => {
    const tight = usageUntil(SECOND, { used: 40, hours: 24 }, { used: 99, hours: 5 });
    expect(spendEvenly([first, second], ctx({ ...quota, [SECOND]: tight }))[0]).toBe(first);
    const [soon, sooner] = [
      usageUntil(CLAUDE, { used: 50, hours: 0.2 }),
      usageUntil(SECOND, { used: 51, hours: 0.01 }),
    ];
    expect(spendEvenly([first, second], ctx({ [CLAUDE]: soon, [SECOND]: sooner }))[0]).toBe(first);
  });

  it("leaves the owner's order between different models and different efforts", () => {
    const third = { ...modelRef(SECOND, "opus"), effort: "low" as const };
    expect(spendEvenly([first, other, second], ctx(quota))).toEqual([second, other, first]);
    expect(spendEvenly([other, first, third], ctx(quota))).toEqual([other, first, third]);
    const sonnet = modelRef(SECOND, "sonnet");
    expect(spendEvenly([first, sonnet], ctx(quota))).toEqual([first, sonnet]);
  });

  it("leaves it too when a reset time is missing, and in a run with a number of its own", () => {
    const unknown = { ...quota, [CLAUDE]: usageUntil(CLAUDE, { used: 40, hours: null }) };
    expect(spendEvenly([first, second], ctx(unknown))).toEqual([first, second]);
    expect(spendEvenly([first, second], ctx({ [SECOND]: quota[SECOND]! }))).toEqual([
      first,
      second,
    ]);
    const fixed = { ...ctx(quota), usageReserve: undefined };
    expect(spendEvenly([first, second], fixed)).toEqual([first, second]);
  });

  it("asks only the accounts that are open", () => {
    const closed = {
      ...quota,
      [CLAUDE]: usageUntil(CLAUDE, { used: 100, hours: null }),
    };
    expect(spendEvenly([first, second], ctx(closed))).toEqual([second, first]);
  });
});
