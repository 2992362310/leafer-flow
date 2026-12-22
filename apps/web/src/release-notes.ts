/** Bump `id` whenever a user-facing update ships. */
export const APP_RELEASE = {
  id: "2026-12-22.1",
  title: "连线端点与吸附更聪明",
  summary: "自动端点按完整路径择优，容器内节点可直接吸附，混合端点也参与联合打分。",
  highlights: [
    "自动连接端点不再只看方向，而是综合路径长度、转折、障碍和已有连线选最佳边；节点移动后会自动换边",
    "菱形/判断节点端点贴真实轮廓，显式锚点与 linkPoint 保持权威",
    "手动绘制和端点拖拽命中容器内子节点时直接绑定该子节点，不再上卷到外层容器",
    "一端显式、一端自动的连接也进入联合打分；节点与自由点混合连接同样会避障换边",
    "绘制预览命中的端口作为软偏好保留，松手不再突然跳边；取消绘制会清掉半截幽灵连线",
    "依赖更新到最新 LTS Node 兼容版本，并优化 Windows 下的 workspace 依赖安装方式",
  ],
} as const;

export type AppRelease = typeof APP_RELEASE;
