import type { ShellSnapshot } from "@chorus/core";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { demoFoldersCall } from "@/features/demo/demoFolders";
import { RpcProvider } from "@/features/sync/RpcProvider";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

export type CallHandler = (params: Record<string, unknown>) => unknown | Promise<unknown>;

export interface RecordedCall {
  method: string;
  params: Record<string, unknown>;
}

/**
 * A client whose shell holds the demo projects and whose `folders.*` calls answer from the demo
 * computer; `handlers` replaces any method, and every call is recorded.
 */
export function mountWithFolders(
  ui: ReactElement,
  handlers: Record<string, CallHandler> = {},
  shell: ShellSnapshot = createDemoData().shell,
) {
  const calls: RecordedCall[] = [];
  const client = {
    state: "open",
    onStateChange: () => () => undefined,
    setToken: () => undefined,
    close: () => undefined,
    subscribe: (
      topic: { kind: string },
      subscription: { snapshot(seq: number, data: unknown): void; synced(seq: number): void },
    ) => {
      if (topic.kind === "shell") {
        queueMicrotask(() => {
          subscription.snapshot(1, shell);
          subscription.synced(1);
        });
      }
      return () => undefined;
    },
    call: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      const handler = handlers[method];
      if (handler !== undefined) return handler(params);
      const demo = demoFoldersCall(method, params, shell);
      if (demo !== undefined) return demo;
      if (method === "projects.add") {
        const path = String(params.path);
        const name =
          typeof params.name === "string" ? params.name : (path.split(/[\\/]/).at(-1) ?? "");
        return { ...shell.projects[0], id: "new-project", name, path };
      }
      throw new Error(`No handler for ${method}`);
    }),
  } as unknown as RpcClient;
  const view = render(
    <RpcProvider client={client}>
      <ToastProvider>{ui}</ToastProvider>
    </RpcProvider>,
  );
  const callsTo = (method: string): RecordedCall[] =>
    calls.filter((call) => call.method === method);
  return { ...view, client, calls, callsTo, shell };
}

/** A promise settled from outside, to answer a request later than the one after it. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
