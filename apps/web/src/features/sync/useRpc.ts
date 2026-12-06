import { createContext, useContext } from "react";

import type { RpcClient } from "@/lib/rpc/createRpcClient";

import type { createTopicStores } from "./topicStores";

export const RpcContext = createContext<{
  client: RpcClient;
  stores: ReturnType<typeof createTopicStores>;
} | null>(null);

export function useRpc() {
  const context = useContext(RpcContext);
  if (context === null) throw new Error("An RpcProvider is required");
  return context;
}
