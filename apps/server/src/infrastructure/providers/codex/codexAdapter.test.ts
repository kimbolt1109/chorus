import { expect, it } from "vitest";

import { decodeModelPage } from "./codexAdapter.js";

it("keeps visible models and recognized efforts and skips malformed rows", () => {
  expect(
    decodeModelPage({
      data: [
        {
          id: "luna",
          displayName: "Luna",
          isDefault: true,
          defaultReasoningEffort: "ultra",
          supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "ultra" }],
        },
        { id: "hidden", hidden: true },
        { displayName: "missing id" },
      ],
      nextCursor: "page-2",
      futureField: true,
    }),
  ).toEqual({
    models: [
      {
        model: {
          id: "luna",
          label: "Luna",
          efforts: ["low"],
          defaultEffort: undefined,
          quotaPool: null,
        },
        isDefault: true,
      },
    ],
    nextCursor: "page-2",
  });
});
