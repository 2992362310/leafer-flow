import type { Component } from "vue";
import type { Editor } from "@leafer-flow/core";
import type { PanelContribution, PanelId } from "@leafer-flow/core/api/panel";
import type { LintIssue } from "@leafer-flow/builtin-plugins/builtin/plugins/diagram-lint/types";

export interface PanelContext {
  editor: Editor | undefined;
  panelDock: {
    isPanelVisible: (id: PanelId) => boolean;
    closePanel: (id: PanelId) => void;
  };
  diagramLintIssues: LintIssue[];
  diagramLintGeneratedAt: number;
  onPluginMarketChanged: () => void;
}

export interface PanelDef {
  id: PanelId;
  component: Component;
  shouldMount: (ctx: PanelContext) => boolean;
  getBindings: (ctx: PanelContext) => Record<string, unknown>;
  getListeners?: (ctx: PanelContext) => Record<string, (...args: unknown[]) => void>;
}

function toPanelDef(contribution: PanelContribution): PanelDef {
  const { id, component, needsEditor = true, props: staticProps } = contribution;
  return {
    id,
    component,
    shouldMount: (ctx) => {
      // 注册后即挂载；显隐由 PanelShell 根据 panelDock 状态决定，隐藏时不销毁组件状态。
      return !(needsEditor && !ctx.editor);
    },
    getBindings: (ctx) => {
      // 面板自身通过 PanelShell 读取模式与显隐，这里只注入业务数据。
      const bindings: Record<string, unknown> = { ...(staticProps ?? {}) };
      if (needsEditor) bindings.editor = ctx.editor;
      return bindings;
    },
  };
}

function applyPanelExtensions(def: PanelDef): PanelDef {
  if (def.id === "plugin-market") {
    return {
      ...def,
      getListeners: (ctx) => ({
        changed: ctx.onPluginMarketChanged,
      }),
    };
  }

  if (def.id === "diagram-lint") {
    return {
      ...def,
      getBindings: (ctx) => ({
        editor: ctx.editor,
        issues: ctx.diagramLintIssues,
        generatedAt: ctx.diagramLintGeneratedAt,
      }),
    };
  }

  return def;
}

export function resolvePanelDefs(panels: PanelContribution[]): PanelDef[] {
  return panels.map((contribution) => applyPanelExtensions(toPanelDef(contribution)));
}
