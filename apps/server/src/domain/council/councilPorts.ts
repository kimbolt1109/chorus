import type {
  Council,
  CouncilEvent,
  CouncilFormat,
  CouncilSeatRole,
  CouncilSummary,
  Group,
  ModelRef,
} from "@chorus/core";

/** Request to execute one isolated read-only prompt on a single model seat. */
export interface CouncilTurnRequest {
  readonly councilId: string;
  readonly seatId: string;
  readonly role: CouncilSeatRole;
  readonly projectId: string | null;
  readonly model: ModelRef;
  readonly prompt: string;
  /** Optional prior thread id for continuing a seat across rounds or repair retries. */
  readonly threadId?: string | null;
  readonly signal?: AbortSignal;
  /** Asked for by a paired device that may not write, so all the owner's hooks have to run. */
  readonly withoutWriteAccess?: boolean;
}

/** Output returned from a single isolated read-only council turn. */
export interface CouncilTurnResult {
  readonly rawText: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly threadId: string | null;
}

/** Port implemented in infrastructure to run one isolated read-only prompt on a ModelRef. */
export interface CouncilTurnRunner {
  runTurn(request: CouncilTurnRequest): Promise<CouncilTurnResult>;
  /**
   * Whether a turn given an earlier `threadId` on this model continues that session, history and
   * all. A runner that does not say is taken to start fresh.
   */
  canResume?(model: ModelRef): boolean;
}

export interface CouncilPageRequest {
  /** Every council when left out; null for those without a project. */
  readonly projectId?: string | null;
  readonly limit: number;
  /** The `nextCursor` of the page before. */
  readonly cursor?: string;
}

/** Without `limit` and `cursor` it asks for no page but for every council, whole. */
export type CouncilListRequest = Omit<CouncilPageRequest, "limit"> &
  Partial<Pick<CouncilPageRequest, "limit">>;

export interface CouncilPage {
  /** Newest first. */
  readonly councils: CouncilSummary[];
  /** Null on the last page. */
  readonly nextCursor: string | null;
}

/** Persistence port storing council event streams and their reduced projections. */
export interface CouncilStore {
  appendEvent(councilId: string, event: CouncilEvent, nextState: Council): void;
  getCouncil(councilId: string): Council | null;
  listCouncils(projectId?: string | null): Council[];
  /** What a list shows of each council, read without its answers. */
  listCouncilSummaries(page: CouncilPageRequest): CouncilPage;
  listEvents(councilId: string): CouncilEvent[];
}

/** Publishes committed council events to live stream subscribers. */
export interface CouncilEventSink {
  emit(councilId: string, event: CouncilEvent, state: Council): void;
}

/** Resolves saved model groups and available fallback models without coupling domain to config. */
export interface CouncilModelResolver {
  getGroup(groupId: string): Group | null;
  getDefaultGroup(): Group | null;
  listGroups(): Group[];
  listAvailableModels(): ModelRef[];
}

export interface CreateCouncilVoiceSpec {
  readonly model: ModelRef;
  readonly lens?: string | null;
}

export interface CreateCouncilInput {
  readonly question: string;
  readonly context?: string | null;
  readonly projectId?: string | null;
  readonly groupId?: string | null;
  readonly format?: CouncilFormat;
  readonly maxVerificationRounds?: number;
  readonly voices?: readonly CreateCouncilVoiceSpec[];
  readonly chair?: ModelRef;
  readonly thinker?: ModelRef;
  readonly verifier?: ModelRef;
}

export interface CouncilTokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
}

export interface CouncilRunOptions {
  readonly signal?: AbortSignal;
  /** Asked for by a paired device that may not write; counts for the round it starts. */
  readonly withoutWriteAccess?: boolean;
  readonly onEvent?: (event: CouncilEvent, state: Council) => void;
}

export interface CouncilRunResult {
  readonly council: Council;
  readonly usage: CouncilTokenUsage;
}

/** Application service port consumed by API routes and RPC handlers. */
export interface CouncilServicePort {
  start(input: CreateCouncilInput, options?: CouncilRunOptions): Council;
  run(input: CreateCouncilInput, options?: CouncilRunOptions): Promise<CouncilRunResult>;
  waitFor(councilId: string): Promise<CouncilRunResult>;
  /** Starts the next round and returns at once, like `start`. */
  startFollowUp(councilId: string, question: string, options?: CouncilRunOptions): Council;
  /** `startFollowUp`, resolved once the new round has been decided. */
  followUp(councilId: string, question: string, options?: CouncilRunOptions): Promise<Council>;
  cancel(councilId: string): Promise<Council>;
  get(councilId: string): Council | null;
  list(request: CouncilListRequest): CouncilPage;
  listEvents(councilId: string): CouncilEvent[];
  listGroups(): Group[];
  subscribe(councilId: string, listener: (event: CouncilEvent, state: Council) => void): () => void;
  shutdown(): Promise<void>;
}
