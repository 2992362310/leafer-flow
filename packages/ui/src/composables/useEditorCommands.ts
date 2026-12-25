import { ref, type Ref } from "vue";
import type { Editor } from "@leafer-flow/core";
import { useEditorShortcuts } from "../shortcuts";
import { TOOL_NAME } from "@leafer-flow/core/constants";
import type { CommandResult } from "@leafer-flow/core/api/command";
import type { IExecuteArg, IExecuteCommand } from "@leafer-flow/core/types";

type LogLevel = "info" | "success" | "warning" | "error";

const CONTINUOUS_DRAW_KEY = "leafer-flow-continuous-draw";

function readContinuousDraw(): boolean {
  try {
    return localStorage.getItem(CONTINUOUS_DRAW_KEY) !== "0";
  } catch {
    return true;
  }
}

/** Keep the active drawing tool armed after each shape so repeated drawing skips the library. */
export const continuousDrawEnabled = ref(readContinuousDraw());

export function setContinuousDrawEnabled(value: boolean): void {
  continuousDrawEnabled.value = value;
  try {
    localStorage.setItem(CONTINUOUS_DRAW_KEY, value ? "1" : "0");
  } catch {
    // Storage may be unavailable in private mode; the in-memory toggle still works.
  }
}

interface EditorLogRef {
  addLog(options: { message: string; level?: LogLevel; command?: string; panelId?: string }): void;
}

export interface PageCommands {
  activateTool(command: string, pre?: string): void;
  handleTool(evt: IExecuteCommand): void;
  handleAction(action: string): Promise<void>;
  resetToSelectTool(): void;
  setCurrentTool(tool: string): void;
}

interface UseEditorCommandsOptions {
  editor: Ref<Editor | undefined>;
  logRef: Ref<EditorLogRef | null>;
  activeTool: Ref<string>;
  toolShortcuts: Ref<Record<string, string>>;
  refreshEditorStats: (editor: Editor) => void;
}

export function useEditorCommands({
  editor,
  logRef,
  activeTool,
  toolShortcuts,
  refreshEditorStats,
}: UseEditorCommandsOptions): PageCommands {
  const { syncCurrentTool } = useEditorShortcuts({
    onTool: handleTool,
    onAction: handleAction,
    resolveToolShortcut: (key) => toolShortcuts.value[key],
  });

  function setCurrentTool(tool: string) {
    activeTool.value = tool;
    syncCurrentTool(tool);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("leafer-flow:tool-changed", { detail: { tool } }));
    }
  }

  function executeCallback<T>(arg: T) {
    const { action, tool, next } = arg as IExecuteArg;
    logRef.value?.addLog({
      message: `${tool} ${action}`,
      command: tool,
      level: next ? "error" : "success",
    });

    if (next) {
      setCurrentTool(next);
      return;
    }
    if (continuousDrawEnabled.value && tool && tool !== TOOL_NAME.SELECT) {
      setCurrentTool(tool);
      const currentEditor = editor.value;
      if (currentEditor && !currentEditor.isDisposed) {
        // Defer until DrawBase.onUp has unbound the finished tool's pointer listeners.
        queueMicrotask(() => {
          if (continuousDrawEnabled.value && editor.value === currentEditor && !currentEditor.isDisposed) {
            currentEditor.execute({ command: tool, pre: TOOL_NAME.SELECT }, executeCallback);
          }
        });
      }
      return;
    }
    setCurrentTool(TOOL_NAME.SELECT);
  }

  function handleTool(evt: IExecuteCommand) {
    if (!editor.value) return;
    // 已在绘制连接线时重复点击/按键不应中断当前笔画。
    if (evt.command === TOOL_NAME.DRAW_ARROW && activeTool.value === TOOL_NAME.DRAW_ARROW) return;
    setCurrentTool(evt.command);
    editor.value.execute(evt, executeCallback);
    logRef.value?.addLog({ message: `开始执行工具: ${evt.command}`, level: "info" });
  }

  function activateTool(command: string, pre?: string) {
    handleTool({
      command,
      pre: pre ?? activeTool.value,
    });
  }

  function logResult(result: CommandResult, warning = true, panelId?: string) {
    logRef.value?.addLog({
      message: result.message,
      level: result.success ? "success" : warning ? "warning" : "error",
      panelId,
    });
  }

  async function handleAction(action: string) {
    const currentEditor = editor.value;
    if (!currentEditor) return;

    // 命令如果控制某个面板，日志条目带上面板 id，方便从日志跳回面板。
    const panelId = currentEditor.commands.get(action)?.panelId;
    logRef.value?.addLog({ message: `执行操作: ${action}`, panelId });
    try {
      const result = await currentEditor.commands.execute(action);
      logResult(result, result.warning, panelId);
      if (result.refreshZoom) refreshEditorStats(currentEditor);
    } catch (error) {
      const reason = error instanceof Error ? error.message
        : error && typeof error === "object" && "message" in error
          ? String((error as { message?: unknown }).message)
          : "未知错误";
      logRef.value?.addLog({ message: `执行操作失败: ${reason}`, level: "error", panelId });
      console.error(`执行操作失败: ${action}`, error);
    }
  }

  function resetToSelectTool() {
    setCurrentTool(TOOL_NAME.SELECT);
  }

  return {
    activateTool,
    handleTool,
    handleAction,
    resetToSelectTool,
    setCurrentTool,
  };
}
