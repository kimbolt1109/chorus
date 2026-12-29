export interface ProcessRow {
  ProcessId: number;
  ParentProcessId: number;
  /** Start time in Unix milliseconds; null when Windows does not say. */
  StartedMs: number | null;
}

export const STARTED_MS_PROPERTY: string;

export function descendantsOf<Row extends ProcessRow>(rows: readonly Row[], rootPid: number): Row[];
