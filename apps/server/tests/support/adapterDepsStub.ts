import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

const SILENT = (): void => undefined;

/** An AdapterDeps for unit tests: fixed clock, counting ids, a spawn that refuses to run anything. */
export function depsStub(overrides: Partial<AdapterDeps> = {}): AdapterDeps {
  let next = 0;
  return {
    env: {},
    dataDir: "",
    clock: () => "2026-12-05T20:00:00.000Z",
    newId: () => `id-${(next += 1)}`,
    spawn: () => {
      throw new Error("this test must not spawn a process");
    },
    logger: { debug: SILENT, info: SILENT, warn: SILENT, error: SILENT },
    ...overrides,
  };
}
