/** Bump `id` whenever a user-facing update ships. */
export const APP_RELEASE = {
  id: "2026-12-01.1",
  title: "网站已更新",
  summary: "连线、AI 助手与画布体验全面升级，刷新后即可使用最新能力。",
  highlights: [
    "连线绕障更可靠，多条连线自动错开连接点；新增肘形、圆弧、平滑曲线和自定义路径与更多箭头样式",
    "AI 助手对话不再静默丢失：历史按文档保存、恢复损坏记录，并可按 token 预算精炼上下文",
    "AI 助手精炼上下文时自动核对文档 ID，手动精炼附带语义自校验报告",
    "修复工具条折叠后再次点击无响应的问题",
  ],
} as const;

export type AppRelease = typeof APP_RELEASE;
