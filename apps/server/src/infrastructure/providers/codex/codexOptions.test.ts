import { describe, expect, it } from "vitest";

import { codexCapabilities, modelSettings, permissionSettings, turnInput } from "./codexOptions.js";

describe("Codex options", () => {
  // Its lean mode turns hooks and MCP servers off for the user and the project alike.
  it("offers light threads without the project's setup, unless the profile is lean anyway", () => {
    expect(codexCapabilities({ lean: false }).lightThreads).toBe("leavesProjectOut");
    expect(codexCapabilities({ lean: true }).lightThreads).toBeUndefined();
  });

  it("uses the four native permission presets and requires user approval review", () => {
    expect(codexCapabilities().permissionModes).toEqual(["plan", "ask", "edits", "full"]);
    expect(permissionSettings("plan", "codex")).toEqual({
      approvalPolicy: "never",
      approvalsReviewer: "user",
      sandbox: "read-only",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
    });
    expect(permissionSettings("ask", "codex")).toMatchObject({
      approvalPolicy: "untrusted",
      sandbox: "read-only",
      sandboxPolicy: { type: "readOnly" },
    });
    expect(permissionSettings("edits", "codex")).toMatchObject({
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
      sandboxPolicy: { type: "workspaceWrite", networkAccess: false },
    });
    expect(permissionSettings("full", "codex")).toEqual({
      approvalsReviewer: "user",
      sandbox: "danger-full-access",
      sandboxPolicy: { type: "dangerFullAccess" },
      approvalPolicy: {
        granular: {
          sandbox_approval: false,
          rules: false,
          skill_approval: false,
          request_permissions: false,
          mcp_elicitations: true,
        },
      },
    });
    expect(() => permissionSettings("auto", "codex")).toThrow(
      expect.objectContaining({ code: "unsupported" }),
    );
  });

  it("always supplies a reasoning effort and preserves an explicit selection", () => {
    expect(modelSettings({ model: "luna" })).toEqual({ model: "luna", effort: "low" });
    expect(modelSettings({ model: "sol", effort: "xhigh" })).toEqual({
      model: "sol",
      effort: "xhigh",
    });
  });

  it("encodes local image attachments and refuses unsupported file attachments", () => {
    const image = {
      id: "photo",
      name: "photo.png",
      path: "C:/project/photo.png",
      bytes: 42,
      mime: "image/png",
    };
    expect(turnInput({ text: "Describe it", attachments: [{ ...image, kind: "image" }] })).toEqual([
      { type: "text", text: "Describe it", text_elements: [] },
      { type: "localImage", path: image.path },
    ]);
    expect(() => turnInput({ text: "Read it", attachments: [{ ...image, kind: "file" }] })).toThrow(
      expect.objectContaining({ code: "validation" }),
    );
  });
});
