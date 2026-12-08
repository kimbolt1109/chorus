import { readFile } from "node:fs/promises";
import path from "node:path";

import { ValidationError } from "@chorus/core";

import { BACKEND_CLI_IDS, type OfficialAccountSnapshot } from "@/domain/backends/backendModel.js";
import type { SwitchboardExport, SwitchboardSource } from "@/domain/backends/backendServicePort.js";

const SNAPSHOT_KEYS = [
  "claudeModel",
  "codexModel",
  "openCodeModel",
  "qwenModel",
  "qwenAuthType",
] as const;

/**
 * Reads the Switchboard app's saved state, `~/.switchboard/state.json`. This checks the shape of
 * the file only; each provider is validated and sealed by the backends service. The file holds
 * tokens in plaintext, so nothing here logs or echoes any of its content.
 */
export class FileSwitchboardSource implements SwitchboardSource {
  private readonly statePath: string;

  constructor(homeDir: string) {
    this.statePath = path.join(homeDir, ".switchboard", "state.json");
  }

  async read(): Promise<SwitchboardExport | null> {
    const text = await readTextOrNull(this.statePath);
    if (text === null) {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.startsWith("﻿") ? text.slice(1) : text);
    } catch {
      throw new ValidationError("The Switchboard state file is not valid JSON.");
    }
    if (!isRecord(parsed)) {
      throw new ValidationError("The Switchboard state file does not hold an object.");
    }

    const entries = Array.isArray(parsed["profiles"]) ? (parsed["profiles"] as unknown[]) : [];
    const profiles = entries.filter(isRecord);
    return {
      profiles,
      malformed: entries.length - profiles.length,
      selections: readSelections(parsed["selections"]),
      officialSnapshots: readSnapshots(parsed["officialSnapshots"]),
    };
  }
}

function readSelections(value: unknown): SwitchboardExport["selections"] {
  const selections: SwitchboardExport["selections"] = {};
  if (!isRecord(value)) {
    return selections;
  }
  for (const cli of BACKEND_CLI_IDS) {
    const item = value[cli];
    if (!isRecord(item)) {
      continue;
    }
    const mode = item["mode"];
    const profileId = item["profileId"];
    if (
      (mode === "official" || mode === "custom") &&
      (profileId === null || typeof profileId === "string")
    ) {
      selections[cli] = { mode, profileId };
    }
  }
  return selections;
}

function readSnapshots(value: unknown): OfficialAccountSnapshot {
  const snapshots: OfficialAccountSnapshot = {};
  if (!isRecord(value)) {
    return snapshots;
  }
  for (const key of SNAPSHOT_KEYS) {
    const item = value[key];
    if (item === null || typeof item === "string") {
      snapshots[key] = item;
    }
  }
  return snapshots;
}

async function readTextOrNull(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
