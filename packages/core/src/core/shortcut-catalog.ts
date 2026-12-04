import { ACTION_NAME, TOOL_NAME } from "../constants";

export interface ShortcutCatalogEntry {
  /** 面板中显示的动作名。 */
  label: string;
  /** 面板中的分组名。 */
  group: string;
}

/** 快捷键面板的分组顺序，目录里出现的新分组排到末尾。 */
export const SHORTCUT_GROUP_ORDER: string[] = [
  "通用",
  "剪贴板",
  "选择",
  "布局与图层",
  "视图工具",
  "绘图工具",
  "流程图节点",
  "其他",
];

/**
 * 动作 → 展示名 + 分组。
 * 快捷键帮助面板由这张目录派生，新增带快捷键的动作只需在这里登记一条。
 */
export const SHORTCUT_CATALOG: Record<string, ShortcutCatalogEntry> = {
  // 通用
  [ACTION_NAME.UNDO]: { label: "撤销", group: "通用" },
  [ACTION_NAME.REDO]: { label: "重做", group: "通用" },
  [ACTION_NAME.SAVE]: { label: "保存文件", group: "通用" },
  [ACTION_NAME.FIND]: { label: "搜索元素", group: "通用" },
  "toggleShortcutHelp": { label: "快捷键帮助", group: "通用" },
  "openAgent": { label: "AI 助手", group: "通用" },

  // 剪贴板
  [ACTION_NAME.COPY]: { label: "复制", group: "剪贴板" },
  [ACTION_NAME.CUT]: { label: "剪切", group: "剪贴板" },
  [ACTION_NAME.PASTE]: { label: "粘贴", group: "剪贴板" },
  [ACTION_NAME.DUPLICATE]: { label: "原位复制", group: "剪贴板" },
  [ACTION_NAME.REPEAT_DUPLICATE]: { label: "重复上次操作", group: "剪贴板" },
  [ACTION_NAME.FORMAT_PAINTER_COPY]: { label: "复制样式", group: "剪贴板" },
  [ACTION_NAME.FORMAT_PAINTER_APPLY]: { label: "应用样式", group: "剪贴板" },

  // 选择
  [ACTION_NAME.SELECT_ALL]: { label: "全选", group: "选择" },
  [ACTION_NAME.DELETE]: { label: "删除选中", group: "选择" },

  // 布局与图层
  [ACTION_NAME.GROUP]: { label: "编组", group: "布局与图层" },
  [ACTION_NAME.UNGROUP]: { label: "取消编组", group: "布局与图层" },
  [ACTION_NAME.BRING_FORWARD]: { label: "上移一层", group: "布局与图层" },
  [ACTION_NAME.SEND_BACKWARD]: { label: "下移一层", group: "布局与图层" },
  [ACTION_NAME.BRING_TO_FRONT]: { label: "置于顶层", group: "布局与图层" },
  [ACTION_NAME.SEND_TO_BACK]: { label: "置于底层", group: "布局与图层" },
  [ACTION_NAME.LOCK_SELECTED]: { label: "锁定选中", group: "布局与图层" },
  [ACTION_NAME.UNLOCK_SELECTED]: { label: "解锁选中", group: "布局与图层" },
  [ACTION_NAME.UNLOCK_ALL]: { label: "解锁所有元素", group: "布局与图层" },
  [ACTION_NAME.TOGGLE_VISIBLE]: { label: "切换显示/隐藏", group: "布局与图层" },

  // 视图工具
  [TOOL_NAME.SELECT]: { label: "切换到选择工具", group: "视图工具" },
  [TOOL_NAME.PAN]: { label: "自由移动", group: "视图工具" },
  [TOOL_NAME.ZOOM]: { label: "鼠标缩放", group: "视图工具" },

  // 绘图工具
  [TOOL_NAME.DRAW_RECT]: { label: "矩形", group: "绘图工具" },
  [TOOL_NAME.DRAW_CIRCLE]: { label: "圆形", group: "绘图工具" },
  [TOOL_NAME.DRAW_DIAMOND]: { label: "菱形", group: "绘图工具" },
  [TOOL_NAME.DRAW_TRIANGLE]: { label: "三角形", group: "绘图工具" },
  [TOOL_NAME.DRAW_PARALLELOGRAM]: { label: "平行四边形", group: "绘图工具" },
  [TOOL_NAME.DRAW_HEXAGON]: { label: "六边形", group: "绘图工具" },
  [TOOL_NAME.DRAW_STAR]: { label: "星形", group: "绘图工具" },
  [TOOL_NAME.DRAW_NOTE]: { label: "便签", group: "绘图工具" },
  [TOOL_NAME.DRAW_CYLINDER]: { label: "圆柱体", group: "绘图工具" },
  [TOOL_NAME.DRAW_ARROW]: { label: "连接线", group: "绘图工具" },
  [TOOL_NAME.DRAW_TEXT]: { label: "文本", group: "绘图工具" },
  [TOOL_NAME.DRAW_FREEHAND]: { label: "自由绘制", group: "绘图工具" },

  // 流程图节点
  [TOOL_NAME.FLOW_START_END]: { label: "开始/结束", group: "流程图节点" },
  [TOOL_NAME.FLOW_PROCESS]: { label: "处理", group: "流程图节点" },
  [TOOL_NAME.FLOW_DECISION]: { label: "判断", group: "流程图节点" },
  [TOOL_NAME.FLOW_IO]: { label: "输入/输出", group: "流程图节点" },
  [TOOL_NAME.FLOW_DOCUMENT]: { label: "文档", group: "流程图节点" },
  [TOOL_NAME.FLOW_DATABASE]: { label: "数据库", group: "流程图节点" },
  [TOOL_NAME.FLOW_SUBPROCESS]: { label: "子流程", group: "流程图节点" },
  [TOOL_NAME.FLOW_CONNECTOR]: { label: "连接点", group: "流程图节点" },
  [TOOL_NAME.FLOW_SWIMLANE]: { label: "泳道", group: "流程图节点" },
};

/** 取动作的展示信息；目录里没有的动作落到「其他」分组。 */
export function getShortcutCatalogEntry(action: string): ShortcutCatalogEntry {
  return SHORTCUT_CATALOG[action] ?? { label: action, group: "其他" };
}

/** 按目录顺序排好分组，目录外的分组追加到末尾。 */
export function sortShortcutGroups(groups: string[]): string[] {
  const known = SHORTCUT_GROUP_ORDER.filter((group) => groups.includes(group));
  const extra = groups.filter((group) => !SHORTCUT_GROUP_ORDER.includes(group)).sort();
  return [...known, ...extra];
}
