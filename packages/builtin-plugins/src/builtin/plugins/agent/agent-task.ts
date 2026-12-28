import type { ToolCallResult } from "./agent-service";

export interface TaskAnchor {
  documentId?: string;
  revision?: number;
}

export type AgentTaskStatus = "running" | "interrupted" | "completed";

export interface AgentTaskStep {
  title: string;
  status: "pending" | "done" | "failed";
}

export interface AgentTaskFailure {
  name: string;
  reason: string;
}

/**
 * Independent truth for one Agent task. It carries plan/progress/anchors only —
 * never a canvas copy — so an interrupted long task can resume from a compact
 * checkpoint instead of replaying the entire protocol transcript.
 */
export interface AgentTask {
  id: string;
  documentId?: string;
  goal: string;
  status: AgentTaskStatus;
  anchor: TaskAnchor;
  steps: AgentTaskStep[];
  completedToolIds: string[];
  failedTools: AgentTaskFailure[];
  keyEntityIds: string[];
  round: number;
  toolCount: number;
  updatedAt: number;
  interruptionReason?: string;
}

const MAX_STEPS = 10;
const MAX_KEY_IDS = 40;
const MAX_FAILURES = 8;
const MAX_COMPLETED_TOOL_IDS = 200;
const MAX_GOAL_CHARS = 160;

let taskSequence = 0;

function uniqueStrings(values: string[], limit: number): string[] {
  return [...new Set(values.filter(Boolean))].slice(-limit);
}

function shortText(value: string, limit: number): string {
  const clean = String(value ?? "").replace(/\s+/g, " ").trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

function readAnchor(result: ToolCallResult): TaskAnchor {
  return {
    ...(result.documentId ? { documentId: result.documentId } : {}),
    ...(typeof result.revision === "number" && Number.isFinite(result.revision)
      ? { revision: result.revision }
      : {}),
  };
}

export function createAgentTask(goal: string, anchor: TaskAnchor = {}): AgentTask {
  taskSequence++;
  return {
    id: `task-${Date.now().toString(36)}-${taskSequence}`,
    documentId: anchor.documentId,
    goal: shortText(goal, MAX_GOAL_CHARS),
    status: "running",
    anchor,
    steps: [],
    completedToolIds: [],
    failedTools: [],
    keyEntityIds: [],
    round: 0,
    toolCount: 0,
    updatedAt: Date.now(),
  };
}

/** Extract document IDs mentioned in tool results without storing any canvas data. */
function extractEntityIds(text: string): string[] {
  const ids: string[] = [];
  const patterns = [/"id"\s*:\s*"([^"]+)"/g, /\bnode-[A-Za-z0-9_-]+\b/g, /\bedge-[A-Za-z0-9_-]+\b/g];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      if (match[1]) ids.push(match[1]);
      else if (match[0]) ids.push(match[0]);
    }
  }
  return ids;
}

export function recordTaskStep(task: AgentTask, title: string): AgentTask {
  const steps = [...task.steps, { title: shortText(title, 80), status: "pending" as const }].slice(-MAX_STEPS);
  return { ...task, steps, updatedAt: Date.now() };
}

export function recordTaskRound(task: AgentTask): AgentTask {
  return { ...task, round: task.round + 1, updatedAt: Date.now() };
}

export function recordToolResult(
  task: AgentTask,
  toolCallId: string,
  result: ToolCallResult,
): AgentTask {
  const anchor = readAnchor(result);
  const nextAnchor = anchor.documentId || anchor.revision !== undefined ? anchor : task.anchor;
  const failedTools = result.success
    ? task.failedTools
    : [...task.failedTools, { name: result.name, reason: shortText(result.result, 100) }].slice(-MAX_FAILURES);
  const keyEntityIds = uniqueStrings(
    [...task.keyEntityIds, ...extractEntityIds(result.result)],
    MAX_KEY_IDS,
  );
  const steps = task.steps.map((step) => (
    step.status === "pending" ? { ...step, status: result.success ? "done" as const : "failed" as const } : step
  ));
  return {
    ...task,
    anchor: nextAnchor,
    documentId: nextAnchor.documentId ?? task.documentId,
    steps,
    completedToolIds: uniqueStrings([...task.completedToolIds, toolCallId], MAX_COMPLETED_TOOL_IDS),
    failedTools,
    keyEntityIds,
    toolCount: task.toolCount + 1,
    updatedAt: Date.now(),
  };
}

export function interruptTask(task: AgentTask, reason: string): AgentTask {
  return {
    ...task,
    status: "interrupted",
    interruptionReason: shortText(reason, 160),
    updatedAt: Date.now(),
  };
}

export function completeTask(task: AgentTask): AgentTask {
  return {
    ...task,
    status: "completed",
    interruptionReason: undefined,
    steps: task.steps.map((step) => (step.status === "pending" ? { ...step, status: "done" as const } : step)),
    updatedAt: Date.now(),
  };
}

/** Compact bounded state injected into protocol requests; never includes canvas copies. */
export function formatTaskContext(task: AgentTask): string {
  const anchor = [
    ...(task.anchor.documentId ? [`documentId=${task.anchor.documentId}`] : []),
    ...(task.anchor.revision !== undefined ? [`revision=${task.anchor.revision}`] : []),
  ].join(" ");
  const lines = [
    "[任务检查点]",
    `目标：${shortText(task.goal, MAX_GOAL_CHARS)}`,
    `状态：${task.status}；已完成 ${task.completedToolIds.length} 项工具调用，${task.round} 轮；锚点：${anchor || "未知"}`,
  ];
  if (task.steps.length) {
    lines.push(`步骤：${task.steps.map((step, index) => `${index + 1}.${step.status === "done" ? "✓" : step.status === "failed" ? "✗" : "·"}${step.title}`).join("；")}`);
  }
  if (task.keyEntityIds.length) {
    lines.push(`已涉及的文档 ID（不要重复创建）：${task.keyEntityIds.slice(-20).join("、")}`);
  }
  if (task.failedTools.length) {
    lines.push(`失败/避免重试：${task.failedTools.map((failure) => `${failure.name}: ${failure.reason}`).join("；")}`);
  }
  if (task.interruptionReason) {
    lines.push(`中断原因：${task.interruptionReason}；续跑时以最新画布快照与下列已完成 ID 为准，只补做未完成步骤。`);
  }
  return lines.join("\n").slice(0, 1600);
}

export function serializeAgentTask(task: AgentTask): string {
  return JSON.stringify(task);
}

export function restoreAgentTask(raw: string | null | undefined): AgentTask | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const value = parsed as Record<string, unknown>;
    if (typeof value.id !== "string" || typeof value.goal !== "string") return undefined;
    if (!["running", "interrupted", "completed"].includes(String(value.status))) return undefined;
    const anchor = value.anchor && typeof value.anchor === "object" ? value.anchor as Record<string, unknown> : {};
    return {
      id: value.id,
      documentId: typeof value.documentId === "string" ? value.documentId : undefined,
      goal: shortText(value.goal, MAX_GOAL_CHARS),
      status: value.status as AgentTaskStatus,
      anchor: {
        ...(typeof anchor.documentId === "string" ? { documentId: anchor.documentId } : {}),
        ...(typeof anchor.revision === "number" && Number.isFinite(anchor.revision)
          ? { revision: anchor.revision }
          : {}),
      },
      steps: Array.isArray(value.steps) ? value.steps.slice(-MAX_STEPS).map((step) => ({
        title: shortText(String((step as Record<string, unknown>)?.title ?? ""), 80),
        status: ["pending", "done", "failed"].includes(String((step as Record<string, unknown>)?.status))
          ? (step as AgentTaskStep).status
          : "pending",
      })) : [],
      completedToolIds: Array.isArray(value.completedToolIds)
        ? uniqueStrings(value.completedToolIds.filter((id): id is string => typeof id === "string"), MAX_COMPLETED_TOOL_IDS)
        : [],
      failedTools: Array.isArray(value.failedTools)
        ? value.failedTools.slice(-MAX_FAILURES).filter((item): item is AgentTaskFailure =>
          Boolean(item && typeof item === "object" && typeof (item as AgentTaskFailure).name === "string"))
        : [],
      keyEntityIds: Array.isArray(value.keyEntityIds)
        ? uniqueStrings(value.keyEntityIds.filter((id): id is string => typeof id === "string"), MAX_KEY_IDS)
        : [],
      round: typeof value.round === "number" && Number.isFinite(value.round) ? value.round : 0,
      toolCount: typeof value.toolCount === "number" && Number.isFinite(value.toolCount) ? value.toolCount : 0,
      updatedAt: typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? value.updatedAt : Date.now(),
      interruptionReason: typeof value.interruptionReason === "string"
        ? shortText(value.interruptionReason, 160)
        : undefined,
    };
  } catch {
    return undefined;
  }
}

export function getTaskStorageKey(documentId?: string): string {
  return documentId
    ? `leafer-flow.plugin.agent.task.${documentId}`
    : "leafer-flow.plugin.agent.task";
}
