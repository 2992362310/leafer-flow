import type { Component } from "vue";
import type { Editor } from "@leafer-flow/core";
import type { PanelContribution, PanelId } from "@leafer-flow/core/api/panel";
import type { LintIssue } from "@leafer-flow/builtin-plugins/builtin/plugins/diagram-lint/types";

export interface PanelContext {
  editor: Editor | undefined;
  panelDock: {
    getPanelMode: (id: PanelId) => "float" | "flyout" | "hidden";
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
      if (needsEditor && !ctx.editor) return false;
      return ctx.panelDock.getPanelMode(id) !== "hidden";
    },
    getBindings: (ctx) => {
      const bindings: Record<string, unknown> = {
        open: ctx.panelDock.getPanelMode(id) !== "hidden",
        ...(staticProps ?? {}),
      };
      if (needsEditor) bindings.editor = ctx.editor;
      return bindings;
    },
    getListeners: (ctx) => ({
      close: () => ctx.panelDock.closePanel(id),
    }),
  };
}

function applyPanelExtensions(def: PanelDef): PanelDef {
  if (def.id === "plugin-market") {
    return {
      ...def,
      getListeners: (ctx) => ({
        close: () => ctx.panelDock.closePanel("plugin-market"),
        changed: ctx.onPluginMarketChanged,
      }),
    };
  }

  if (def.id === "diagram-lint") {
    return {
      ...def,
      getBindings: (ctx) => ({
        open: ctx.panelDock.getPanelMode("diagram-lint") !== "hidden",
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
