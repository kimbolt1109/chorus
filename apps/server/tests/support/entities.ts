import {
  HumanQuestionSchema,
  ProjectSchema,
  ProviderCapabilitiesSchema,
  ProviderEntrySchema,
  ProviderProfileSchema,
  RequestStateSchema,
  RunSchema,
  ScheduleDeliverySchema,
  ScheduledTaskSchema,
  TeamMessageSchema,
  TeamRunSchema,
  TeamTaskSchema,
  ThreadSchema,
  TurnItemSchema,
  WorkflowDefinitionSchema,
  WorkflowRunSchema,
  type HumanQuestion,
  type ProviderEntry,
  type Project,
  type RequestState,
  type Run,
  type ScheduleDelivery,
  type ScheduledTask,
  type TeamMessage,
  type TeamRun,
  type TeamTask,
  type Thread,
  type TurnItem,
  type WorkflowDefinition,
  type WorkflowRun,
} from "@chorus/core";

const T0 = "2026-12-06T10:00:00.000Z";
const MODEL = { profileId: "claude-main", model: "opus" };

/** Builders parse through the core schema, so a fixture can never drift from the contract. */

export function aProject(overrides: Partial<Project> = {}): Project {
  return ProjectSchema.parse({
    id: "project-1",
    name: "Demo",
    path: "C:/work/demo",
    checkCommand: null,
    defaultModel: null,
    defaultMode: "ask",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
}

export function aThread(overrides: Partial<Thread> = {}): Thread {
  return ThreadSchema.parse({
    id: "thread-1",
    projectId: "project-1",
    title: "Fix the build",
    profileId: "claude-main",
    model: { model: "opus" },
    mode: "ask",
    status: "idle",
    worktree: null,
    nativeSessionId: null,
    parent: null,
    team: null,
    archived: false,
    pinned: false,
    queuedCount: 0,
    tokens: null,
    lastError: null,
    lastRunId: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
}

export function aRun(overrides: Partial<Run> = {}): Run {
  return RunSchema.parse({
    id: "run-1",
    threadId: "thread-1",
    ordinal: 1,
    status: "completed",
    input: { text: "hello", attachments: [] },
    model: { model: "opus" },
    mode: "ask",
    checkpointRef: null,
    failure: null,
    tokens: null,
    queuedAt: T0,
    startedAt: T0,
    endedAt: T0,
    ...overrides,
  });
}

export function anAssistantItem(id: string, text = "done", streaming = false): TurnItem {
  return TurnItemSchema.parse({
    type: "assistant_message",
    id,
    status: "completed",
    text,
    streaming,
  });
}

export function aRequest(overrides: Partial<RequestState> = {}): RequestState {
  return RequestStateSchema.parse({
    threadId: "thread-1",
    runId: "run-1",
    request: {
      kind: "approval",
      id: "req-1",
      subject: "command",
      title: "Run tests",
      detail: "pnpm test",
      options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
      openedAt: T0,
    },
    status: "open",
    decision: null,
    resolvedAt: null,
    ...overrides,
  });
}

export function aRequestWithId(
  requestId: string,
  overrides: Partial<RequestState> = {},
): RequestState {
  const base = aRequest(overrides);
  return { ...base, request: { ...base.request, id: requestId } };
}

export function aTeamRun(overrides: Partial<TeamRun> = {}): TeamRun {
  const refs = [MODEL];
  return TeamRunSchema.parse({
    id: "team-1",
    projectId: "project-1",
    goal: "Ship the feature",
    status: "running",
    options: {
      conductor: MODEL,
      routing: {
        easy: refs,
        medium: refs,
        hard: refs,
        hardest: refs,
        reviewers: refs,
        judges: refs,
      },
      maxParallel: 2,
      reviewersPerTask: 1,
      maxReviewRounds: 2,
      passScore: 80,
      requirePlanApproval: true,
      requireFinalApproval: true,
      checkCommand: null,
      usageCutoffPercent: 90,
    },
    plan: null,
    feedback: [],
    conductorThreadId: null,
    baseRef: null,
    baseBranch: null,
    integrationBranch: null,
    summary: null,
    failure: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
}

export function aTeamTask(overrides: Partial<TeamTask> = {}): TeamTask {
  return TeamTaskSchema.parse({
    runId: "team-1",
    id: "task-1",
    planned: {
      id: "task-1",
      title: "Add the endpoint",
      brief: "Add GET /health",
      dependsOn: [],
      area: ["apps/server"],
      kind: "implement",
      difficulty: "easy",
      topology: "solo",
      acceptance: ["The endpoint answers 200"],
    },
    status: "pending",
    assignee: null,
    workerThreadIds: [],
    activeThreadId: null,
    branch: null,
    attempts: 0,
    reviewRound: 0,
    result: null,
    verdicts: [],
    escalation: null,
    updatedAt: T0,
    ...overrides,
  });
}

export function aTeamMessage(overrides: Partial<TeamMessage> = {}): TeamMessage {
  return TeamMessageSchema.parse({
    id: "message-1",
    runId: "team-1",
    from: { role: "conductor", label: "Conductor", threadId: null },
    to: "all",
    text: "Start with task-1",
    at: T0,
    ...overrides,
  });
}

export function aProviderEntry(profileId = "claude-main"): ProviderEntry {
  return ProviderEntrySchema.parse({
    profile: ProviderProfileSchema.parse({
      id: profileId,
      kind: "claude",
      label: "Claude",
      binaryPath: null,
      enabled: true,
    }),
    capabilities: ProviderCapabilitiesSchema.parse({
      permissionModes: ["ask"],
      supportsInterrupt: true,
      supportsResume: true,
      supportsFork: false,
      supportsSteer: false,
      supportsModelSwitch: true,
      supportsModeSwitch: true,
      supportsApprovals: true,
      supportsQuestions: true,
      supportsSystemPromptAppend: true,
      supportsMcpInjection: true,
      supportsImages: true,
      streamsCommandOutput: true,
      hasBackgroundWork: false,
      reportsQuota: false,
    }),
    status: null,
    quota: null,
  });
}

export function aWorkflow(overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return WorkflowDefinitionSchema.parse({
    id: "workflow-1",
    name: "Nightly checks",
    description: "",
    projectId: "project-1",
    enabled: true,
    steps: [
      {
        id: "check",
        title: "Run the checks",
        kind: "command",
        command: "exit 0",
      },
    ],
    triggers: [{ kind: "manual" }],
    concurrencyCap: 1,
    tags: [],
    nextRunAt: null,
    lastRunAt: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
}

export function aWorkflowRun(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return WorkflowRunSchema.parse({
    id: "workflow-run-1",
    workflowId: "workflow-1",
    workflowName: "Nightly checks",
    projectId: "project-1",
    status: "running",
    triggerKind: "manual",
    stepIndex: 0,
    stepStates: [
      {
        stepId: "check",
        status: "pending",
        attempts: 0,
        threadId: null,
        questionId: null,
        output: null,
        nextRetryAt: null,
        failure: null,
        startedAt: null,
        endedAt: null,
      },
    ],
    subject: null,
    input: "",
    tags: [],
    failure: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
}

export function aHumanQuestion(overrides: Partial<HumanQuestion> = {}): HumanQuestion {
  return HumanQuestionSchema.parse({
    id: "question-1",
    workflowRunId: "workflow-run-1",
    workflowId: "workflow-1",
    workflowName: "Nightly checks",
    stepId: "approve",
    title: "Ship it",
    prompt: "Approve the release",
    kind: "approval",
    choices: ["Approve", "Reject"],
    requireReason: false,
    status: "open",
    answer: null,
    reason: null,
    createdAt: T0,
    resolvedAt: null,
    ...overrides,
  });
}

export function aScheduledTask(overrides: Partial<ScheduledTask> = {}): ScheduledTask {
  return ScheduledTaskSchema.parse({
    id: "task-1",
    name: "Daily standup",
    projectId: "project-1",
    prompt: "Summarise the changes",
    modelRef: MODEL,
    mode: "auto",
    schedule: { kind: "interval", everyMinutes: 60 },
    destination: "new_thread",
    targetThreadId: null,
    enabled: true,
    nextRunAt: null,
    lastRunAt: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
}

export function aScheduleDelivery(overrides: Partial<ScheduleDelivery> = {}): ScheduleDelivery {
  return ScheduleDeliverySchema.parse({
    id: "delivery-1",
    taskId: "task-1",
    triggerKind: "timer",
    status: "started",
    threadId: "thread-1",
    runId: "run-1",
    note: null,
    at: T0,
    ...overrides,
  });
}
