/** Bump `id` whenever a user-facing update ships. */
export const APP_RELEASE = {
  id: "2026-11-30.1",
  title: "网站已更新",
  summary: "连接线、视图工具与 AI 助手体验已升级，刷新后即可使用最新能力。",
  highlights: [
    "连接线支持自动选择合适连接点，拖动节点时锚点会跟随更新",
    "顶部工具栏新增自由移动、鼠标缩放",
    "AI 助手可展示思考过程与工具调用进度",
  ],
} as const;

export type AppRelease = typeof APP_RELEASE;
