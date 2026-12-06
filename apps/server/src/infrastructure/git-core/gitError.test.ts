import { AppError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { GitError, GitOutputTooLargeError, MAX_STDERR_CHARS, tailOf } from "./gitError.js";

describe("GitError", () => {
  it("is an AppError that carries git's message", () => {
    const error = new GitError("git push failed (exit 1)", {
      stderr: "  fatal: rejected\n",
      exitCode: 1,
    });
    expect(error).toBeInstanceOf(AppError);
    expect(error.code).toBe("internal");
    expect(error.message).toBe("git push failed (exit 1): fatal: rejected");
    expect(error.stderr).toBe("fatal: rejected");
    expect(error.exitCode).toBe(1);
    expect(error.name).toBe("GitError");
  });

  it("uses the message alone when git printed nothing, and accepts another code", () => {
    const error = new GitError("git was not found on PATH", { code: "not_found" });
    expect(error.message).toBe("git was not found on PATH");
    expect(error.code).toBe("not_found");
    expect(error.exitCode).toBeNull();
  });

  it("keeps only the last 2000 characters of stderr", () => {
    const error = new GitError("failed", { stderr: `${"a".repeat(3000)}tail` });
    expect(error.stderr).toHaveLength(MAX_STDERR_CHARS);
    expect(error.stderr.endsWith("tail")).toBe(true);
  });

  it("has a subclass for output over the buffer", () => {
    expect(new GitOutputTooLargeError("big")).toBeInstanceOf(GitError);
  });
});

describe("tailOf", () => {
  it("trims short text and leaves it whole", () => {
    expect(tailOf("\n  hello \n")).toBe("hello");
  });
});
