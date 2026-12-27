import { describeNoAnswer } from "@chorus/core";
import { expect, it } from "vitest";

import { RpcError } from "./createRpcClient";
import { describeFailure, isUnanswered } from "./requestFailure";

it("says what went wrong when the server refused", () => {
  const refusal = new RpcError("conflict", "There is nothing to commit");
  expect(isUnanswered(refusal)).toBe(false);
  expect(describeFailure("Commit failed", refusal)).toEqual({
    kind: "danger",
    title: "Commit failed",
    message: "There is nothing to commit",
  });
  expect(describeFailure("Commit failed", null).message).toBe("Try again.");
});

it("does not call a request failed when its answer never came", () => {
  const late = new RpcError("timeout", describeNoAnswer(180_000));
  expect(isUnanswered(late)).toBe(true);
  expect(describeFailure("Commit failed", late)).toEqual({
    kind: "warning",
    title: "No answer yet",
    message:
      "No answer after 3 minutes. Uriel may still be working on this, so check before you try again.",
  });
  const dropped = new RpcError("disconnected", "The connection dropped");
  expect(describeFailure("Commit failed", dropped)).toMatchObject({
    kind: "warning",
    message:
      "The connection dropped. Uriel may still be working on this, so check before you try again.",
  });
});

it("still calls it failed when it was never sent", () => {
  const offline = new RpcError("reconnecting", "The connection is not open");
  expect(describeFailure("Push failed", offline).title).toBe("Push failed");
});
