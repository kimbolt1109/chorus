import type { ProviderProfile } from "@chorus/core";
import { useContext, useMemo } from "react";

import { RpcContext } from "@/features/sync/useRpc";

/**
 * Turns a tool on from a model picker. Null where no server is connected (the component gallery,
 * a test without one): the picker then points to Settings instead of offering the button.
 */
export function useTurnOnTool(): ((profile: ProviderProfile) => Promise<void>) | null {
  const rpc = useContext(RpcContext);
  return useMemo(() => {
    if (rpc === null) return null;
    return async (profile: ProviderProfile) => {
      await rpc.client.call("providers.saveProfile", { profile: { ...profile, enabled: true } });
    };
  }, [rpc]);
}
