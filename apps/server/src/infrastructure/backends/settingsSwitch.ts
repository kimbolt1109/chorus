import type { OfficialAccountSnapshot } from "@/domain/backends/backendModel.js";
import type { KeepOfficialSettings } from "@/domain/backends/backendPorts.js";

import { readTextOrNull, writeTextAtomic } from "./atomicFile.js";

export interface SettingsPatch {
  content: string;
  /** The owner's values this patch replaces; empty when they were kept by an earlier switch. */
  captured: OfficialAccountSnapshot;
}

/**
 * Switches a tool's settings file to a backend. The replaced values are kept first. Keeping them
 * takes a while, so the file is read again after it and written over as it is by then.
 */
export async function switchSettingsFile(
  filePath: string,
  patch: (raw: string | null) => SettingsPatch,
  keep: KeepOfficialSettings | undefined,
): Promise<OfficialAccountSnapshot> {
  let kept = JSON.stringify({});
  for (;;) {
    const { content, captured } = patch(await readTextOrNull(filePath));
    const values = JSON.stringify(captured);
    if (keep === undefined || values === kept) {
      await writeTextAtomic(filePath, content, { createInitialBackup: true });
      return captured;
    }
    await keep(captured);
    kept = values;
  }
}
