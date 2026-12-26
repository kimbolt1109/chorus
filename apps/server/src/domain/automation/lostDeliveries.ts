import type { ScheduleDelivery } from "@chorus/core";

import type { StoreReader } from "@/domain/persistence/store.js";

/** Only prompts still queued when the server stopped are lost, and those are recent. */
const DELIVERIES_CHECKED = 200;

export const LOST_DELIVERY_NOTE = "The server restarted before this run began";

/**
 * The task's deliveries the log calls started although their prompt never ran: it was still queued
 * when the server stopped. Each comes back with the result it should have.
 */
export function lostDeliveries(store: StoreReader, taskId: string): ScheduleDelivery[] {
  return store
    .listScheduleDeliveries({ taskId, limit: DELIVERIES_CHECKED })
    .filter((delivery) => {
      if (delivery.status !== "started" || delivery.runId === null) return false;
      const run = store.getRun(delivery.runId);
      return (
        run?.status === "interrupted" &&
        run.startedAt === null &&
        run.failure?.code === "server_restarted"
      );
    })
    .map((delivery) => ({ ...delivery, status: "failed", note: LOST_DELIVERY_NOTE }));
}
