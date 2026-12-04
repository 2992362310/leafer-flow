/** Bump `id` whenever a user-facing update ships. */
export const APP_RELEASE = {
  id: "2026-12-04.1",
  title: "新版画布能力已上线",
  summary: "元素、连线、布局与 AI 工作流全面增强，刷新后即可使用最新能力。",
  highlights: [
    "新增元素集合、泳道、布局容器、弧形文字和更完整的图形库分类与搜索",
    "连线绕障更可靠，支持共用连接点、穿模标记及直线、曲线、肘形、圆弧和自定义样式",
    "AI 助手支持上下文精炼、语义校验、取消超时与按文档隔离的对话历史",
    "资源包、媒体管理、面板状态与画布交互体验同步完善",
  ],
} as const;

export type AppRelease = typeof APP_RELEASE;
