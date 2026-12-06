import { useMemo, type ReactNode } from "react";

import type { RpcClient } from "@/lib/rpc/createRpcClient";

import { createTopicStores } from "./topicStores";
import { RpcContext } from "./useRpc";

export function RpcProvider({ client, children }: { client: RpcClient; children: ReactNode }) {
  const context = useMemo(() => ({ client, stores: createTopicStores(client) }), [client]);
  return <RpcContext value={context}>{children}</RpcContext>;
}
