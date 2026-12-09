import { NOOP_HANDOFF_TICKET } from "@/domain/teams/teamHandoffs.js";
import type {
  HandoffRecorderPort,
  HandoffTicket,
  TeamHandoffRequest,
} from "@/domain/teams/teamPorts.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import type { OrchestrationService } from "./orchestrationService.js";

type RecorderService = Pick<OrchestrationService, "isEnabled" | "recordHandoff" | "finishHandoff">;

/**
 * Turns each team-engine dispatch into a GrokBot handoff from the Chief of Staff to a specialist and
 * completes it when the specialist settles. A boundary violation is stored on the finished handoff,
 * and nothing here ever throws into the team engine.
 */
export class OrchestrationHandoffRecorder implements HandoffRecorderPort {
  private readonly logger: Logger;

  constructor(
    private readonly service: RecorderService,
    logger?: Logger,
  ) {
    this.logger = logger ?? getLogger("orchestration.teamHandoffs");
  }

  open(request: TeamHandoffRequest): HandoffTicket {
    let handoffId: string;
    try {
      if (!this.service.isEnabled()) return NOOP_HANDOFF_TICKET;
      handoffId = this.service.recordHandoff({
        fromLayer: "chief",
        toLayer: "specialist",
        fromRole: "chief",
        toRole: request.toRole,
        assignee: request.assignee,
        objective: request.objective,
        acceptanceChecks: [...request.acceptanceChecks],
        writeBoundary: request.writeBoundary,
      }).id;
    } catch (error) {
      this.logger.warn("could not record a team handoff", { error });
      return NOOP_HANDOFF_TICKET;
    }
    return { complete: (touchedPaths) => this.complete(handoffId, touchedPaths) };
  }

  private async complete(
    handoffId: string,
    touchedPaths: () => Promise<readonly string[]>,
  ): Promise<void> {
    try {
      let paths: readonly string[] = [];
      if (this.service.isEnabled()) {
        try {
          paths = await touchedPaths();
        } catch (error) {
          this.logger.warn("could not measure the paths a specialist changed", {
            handoffId,
            error,
          });
        }
      }
      this.service.finishHandoff(handoffId, paths);
    } catch (error) {
      this.logger.warn("could not complete a team handoff", { handoffId, error });
    }
  }
}
