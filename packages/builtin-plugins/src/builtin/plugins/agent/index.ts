import { defineAsyncComponent } from "vue";
import type { EditorPluginModule } from "@leafer-flow/core/api/plugin";
import { dispatchPanelToggle } from "@leafer-flow/core/api/panel-toggle";

const PLUGIN_ID = "leafer-flow.agent";

export const agentPlugin: EditorPluginModule = {
  manifest: {
    id: PLUGIN_ID,
    name: "AI 助手",
    version: "1.0.0",
    description: "通过自然语言指令快速编辑流程图",
    category: "utility",
    capabilities: ["command", "action-button", "panel"],
    enabledByDefault: true,
  },
  contributes: {
    commands: ["打开 AI 助手"],
    buttons: ["AI 助手"],
    panels: ["AI 助手"],
  },
  activate(ctx) {
    ctx.editor.panels.register({
      id: "agent-chat",
      label: "AI 助手",
      icon: "agent",
      pluginId: PLUGIN_ID,
      component: defineAsyncComponent(() => import("./AgentChatPanel.vue")),
      needsEditor: true,
      order: 40,
    });

    ctx.editor.commands.register({
      id: "openAgent",
      label: "打开 AI 助手",
      pluginId: PLUGIN_ID,
      panelId: "agent-chat",
      run: (editor) => {
        dispatchPanelToggle(editor, "agent-chat");
        return { success: true, message: "已执行" };
      },
    });

    ctx.editor.actionButtons.register({
      id: "agent",
      label: "AI 助手",
      icon: "agent",
      pluginId: PLUGIN_ID,
      kind: "button",
      surface: "panel",
      order: 50,
      items: [
        {
          id: "open-agent",
          label: "AI 助手",
          command: "openAgent",
          icon: "agent",
          panelId: "agent-chat",
          order: 10,
        },
      ],
    });
  },
};
