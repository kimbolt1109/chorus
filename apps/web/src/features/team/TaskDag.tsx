import type { ProviderEntry, TeamTask } from "@chorus/core";

import { Badge } from "@/ui/display/Badge";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";

import { taskStatusLabel } from "./board";

interface DagNode {
  task: TeamTask;
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DagEdge {
  from: string;
  to: string;
  path: string;
}

const NODE_W = 204;
const NODE_H = 74;
const COMPACT_W = 148;
const COMPACT_H = 56;
const COL_GAP = 56;
const ROW_GAP = 16;
const PAD = 12;

function statusTone(
  status: TeamTask["status"],
): "accent" | "success" | "warning" | "danger" | undefined {
  if (status === "merged") return "success";
  if (status === "running" || status === "merging") return "accent";
  if (status === "escalated" || status === "failed") return "danger";
  if (status === "in_review" || status === "awaiting_review" || status === "judging") {
    return "warning";
  }
  return undefined;
}

/** `Stage 2/3` for a pipeline task, counting the stage it is on, or is about to start. */
export function stageProgressLabel(task: TeamTask): string | null {
  const stages = task.planned.stages;
  if (task.planned.topology !== "pipeline" || stages === undefined || stages.length === 0) {
    return null;
  }
  const completed = task.pipeline?.completedStages.length ?? 0;
  return `Stage ${Math.min(completed + 1, stages.length)}/${stages.length}`;
}

/** Computes topological layers and SVG bezier edges for the task dependency graph. */
export function buildDagLayout(
  tasks: readonly TeamTask[],
  compact = false,
): { nodes: DagNode[]; edges: DagEdge[]; width: number; height: number } {
  const byPlannedId = new Map<string, TeamTask>();
  for (const task of tasks) byPlannedId.set(task.planned.id, task);

  const layers = new Map<string, number>();
  const visiting = new Set<string>();

  function layerOf(plannedId: string): number {
    const cached = layers.get(plannedId);
    if (cached !== undefined) return cached;
    if (visiting.has(plannedId)) return 0;
    visiting.add(plannedId);
    const task = byPlannedId.get(plannedId);
    let maxDep = -1;
    if (task !== undefined) {
      for (const dep of task.planned.dependsOn) {
        if (byPlannedId.has(dep)) maxDep = Math.max(maxDep, layerOf(dep));
      }
    }
    visiting.delete(plannedId);
    const level = maxDep + 1;
    layers.set(plannedId, level);
    return level;
  }

  const columns = new Map<number, TeamTask[]>();
  for (const task of tasks) {
    const level = layerOf(task.planned.id);
    const list = columns.get(level);
    if (list === undefined) columns.set(level, [task]);
    else list.push(task);
  }

  const nodeW = compact ? COMPACT_W : NODE_W;
  const nodeH = compact ? COMPACT_H : NODE_H;
  const colGap = compact ? 38 : COL_GAP;
  const rowGap = compact ? 12 : ROW_GAP;
  const maxLayer = Math.max(0, ...columns.keys());
  const maxRows = Math.max(1, ...[...columns.values()].map((list) => list.length));

  const height = PAD * 2 + maxRows * nodeH + Math.max(0, maxRows - 1) * rowGap;
  const width = PAD * 2 + (maxLayer + 1) * nodeW + maxLayer * colGap;

  const nodes: DagNode[] = [];
  const positionByPlannedId = new Map<string, DagNode>();

  for (let layer = 0; layer <= maxLayer; layer += 1) {
    const colTasks = columns.get(layer) ?? [];
    const colHeight = colTasks.length * nodeH + Math.max(0, colTasks.length - 1) * rowGap;
    const startY = Math.round((height - colHeight) / 2);
    const x = PAD + layer * (nodeW + colGap);
    colTasks.forEach((task, row) => {
      const node: DagNode = {
        task,
        layer,
        x,
        y: startY + row * (nodeH + rowGap),
        width: nodeW,
        height: nodeH,
      };
      nodes.push(node);
      positionByPlannedId.set(task.planned.id, node);
    });
  }

  const edges: DagEdge[] = [];
  for (const node of nodes) {
    for (const dep of node.task.planned.dependsOn) {
      const source = positionByPlannedId.get(dep);
      if (source === undefined) continue;
      const x1 = source.x + source.width;
      const y1 = source.y + source.height / 2;
      const x2 = node.x;
      const y2 = node.y + node.height / 2;
      const midX = x1 + (x2 - x1) / 2;
      edges.push({
        from: dep,
        to: node.task.planned.id,
        path: `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`,
      });
    }
  }

  return { nodes, edges, width, height };
}

/** Accessible SVG + keyboard-focusable task dependency graph. */
export function TaskDag({
  tasks,
  providers,
  compact = false,
  onOpenTask,
}: {
  tasks: readonly TeamTask[];
  providers: readonly ProviderEntry[];
  compact?: boolean;
  onOpenTask?(taskId: string): void;
}) {
  if (tasks.length === 0) {
    return <p className="col__empty faint">No tasks in this plan yet.</p>;
  }

  const { nodes, edges, width, height } = buildDagLayout(tasks, compact);
  const markerId = compact ? "dag-arrow-compact" : "dag-arrow";

  return (
    <div
      className={compact ? "dag-wrap dag-wrap--compact" : "dag-wrap"}
      role="region"
      aria-label="Task dependency graph"
    >
      <div className="dag-stage" style={{ width, height }}>
        <svg
          className="dag__svg"
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          aria-hidden="true"
        >
          <defs>
            <marker
              id={markerId}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" className="dag__arrow" />
            </marker>
          </defs>
          {edges.map((edge) => (
            <path
              key={`${edge.from}->${edge.to}`}
              className="dag__edge"
              d={edge.path}
              data-from={edge.from}
              data-to={edge.to}
              markerEnd={`url(#${markerId})`}
            />
          ))}
        </svg>

        {nodes.map(({ task, x, y, width: w, height: h }) => {
          const provider = providers.find((entry) => entry.profile.id === task.assignee?.profileId);
          const stageProgress = stageProgressLabel(task);
          const depsText =
            task.planned.dependsOn.length > 0
              ? `, depends on ${task.planned.dependsOn.join(", ")}`
              : "";
          const label = `${task.planned.id}: ${task.planned.title}, ${taskStatusLabel(task.status)}${stageProgress === null ? "" : `, ${stageProgress.toLowerCase()}`}${depsText}`;
          return (
            <button
              key={task.id}
              type="button"
              className="dag__node"
              data-status={task.status}
              style={{ left: x, top: y, width: w, height: h }}
              aria-label={label}
              onClick={() => onOpenTask?.(task.id)}
            >
              <span className="dag__node-top">
                <span className="task__id mono">{task.planned.id}</span>
                {stageProgress !== null && <Badge variant="accent">{stageProgress}</Badge>}
                {!compact && (
                  <Badge variant={statusTone(task.status)}>{taskStatusLabel(task.status)}</Badge>
                )}
                {provider && (
                  <ProviderBadge
                    provider={badgeForProfile(provider.profile).provider}
                    label={provider.profile.label}
                    markOnly
                  />
                )}
              </span>
              <span className="dag__node-title">{task.planned.title}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
