import { COUNCIL_PAGE_SIZE, CouncilSchema } from "@chorus/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { aCouncil } from "@tests/support/councils.js";

import { CouncilService, InMemoryCouncilStore } from "./councilService.js";

function serviceWith(count: number): CouncilService {
  const store = new InMemoryCouncilStore();
  for (let n = 1; n <= count; n += 1) {
    const createdAt = new Date(Date.UTC(2026, 11, 9, 10, n)).toISOString();
    const projectId = n === 1 ? "p1" : null;
    const council = aCouncil({ id: `c${n}`, createdAt, projectId, context: "the context" });
    store.appendEvent(council.id, { type: "council.created", council }, council);
  }
  const runTurn = () => Promise.reject(new Error("this test asks no model"));
  return new CouncilService({ store, turnRunner: { runTurn } });
}

describe("the council list", () => {
  it("is whole and in one piece for a caller that asks for no page, as clients up to 0.2.11", () => {
    const service = serviceWith(COUNCIL_PAGE_SIZE + 1);

    const { councils, nextCursor } = service.list({});

    expect(z.array(CouncilSchema).parse(councils)).toHaveLength(COUNCIL_PAGE_SIZE + 1);
    expect(councils[0]).toEqual(service.get("c51"));
    expect(nextCursor).toBeNull();
    expect(service.list({ projectId: "p1" }).councils).toEqual([service.get("c1")]);
  });

  it("is a page of short lines for a caller that names a limit or a cursor", () => {
    const service = serviceWith(COUNCIL_PAGE_SIZE + 2);

    const first = service.list({ limit: 1 });
    const second = service.list({ cursor: "c52" });

    expect(first.councils.map(({ id }) => id)).toEqual(["c52"]);
    expect(first.councils[0]).not.toHaveProperty("context");
    expect(first.nextCursor).toBe("c52");
    expect(second.councils).toHaveLength(COUNCIL_PAGE_SIZE);
    expect(second.nextCursor).toBe("c2");
  });
});
