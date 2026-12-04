/** Bump `id` whenever a user-facing update ships. */
export const APP_RELEASE = {
  id: "2026-12-04.2",
  title: "面板与工具栏已统一",
  summary: "统一的面板浮动、收纳与弹出体验已上线，工具栏视图工具也更完整。",
  highlights: [
    "所有面板统一支持浮动、收纳到右侧槽和弹出，折叠状态与停靠顺序更稳定",
    "操作工具始终位于停靠栏第一个，图形库折叠效果与工具栏保持一致",
    "工具栏补齐自由移动与鼠标缩放工具，底部缩放控件保留原有功能",
    "元素、连线、布局与 AI 工作流继续增强",
  ],
} as const;

export type AppRelease = typeof APP_RELEASE;
