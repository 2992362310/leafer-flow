import type Editor from "@leafer-flow/core/editor";
import type { DocumentNode } from "@leafer-flow/core";
import { ACTION_NAME, TOOL_NAME } from "@leafer-flow/core/constants";
import { toolDefinitions } from "@leafer-flow/core/tool-definitions";
import { getConnectorRouteType } from "@leafer-flow/core/core/drawing-settings";
import { getTemplateStyle, templateMap } from "../../../templates/defs";
import { insertTemplateFlow } from "../../../templates/insert";
import { TemplateRegistry } from "../../templates/registry";
import { getAgentSkills } from "./agent-skills";
import { validateUserAnswer, type AgentToolContext } from "./agent-question";
import { runScreenshotCheck } from "./screenshot-check";

function shapeAlias(tool: string): string {
  if (tool.startsWith("draw_") || tool.startsWith("flow_") || tool.startsWith("bpmn_") || tool.startsWith("arch_")) {
    return tool.startsWith("draw_") ? tool.slice("draw_".length) : tool;
  }
  return tool;
}

const SHAPE_TOOLS: Record<string, string> = Object.fromEntries(
  toolDefinitions.map((definition) => [shapeAlias(definition.tool), definition.tool]),
);

const TARGET_IDS_PARAMETER: ToolParameter = {
  type: "array",
  items: { type: "string" },
  minItems: 1,
  description: "目标文档 ID 列表，来自搜索或创建结果；省略时使用当前选区",
};

const REQUIRED_TARGET_IDS_PARAMETER: ToolParameter = {
  ...TARGET_IDS_PARAMETER,
  description: "目标文档 ID 列表，来自 get_canvas_info、search_elements 或创建结果",
};

const MAX_CANVAS_INFO_NODES = 80;
const MAX_CANVAS_INFO_EDGES = 100;
const MAX_OFFSET = 2000;
const MAX_SEARCH_LIMIT = 200;

function findNodeText(node: DocumentNode): string {
  if (typeof node.data.text === "string") return node.data.text;
  for (const child of node.children) {
    const text = findNodeText(child);
    if (text) return text;
  }
  return "";
}

function getDirectNodeText(node: DocumentNode): string {
  if (typeof node.data.text === "string") return node.data.text;
  return String(node.children.find((child) => child.type === "Text")?.data.text ?? "");
}

function matchesNodeQuery(node: DocumentNode, query: string): boolean {
  if (!query) return true;
  const name = String(node.data.name ?? "");
  return [node.type, String(node.data.kind ?? ""), name, getDirectNodeText(node)].some((value) =>
    String(value ?? "").toLowerCase().includes(query),
  );
}

interface CanvasNodeQuery {
  limit?: number;
  offset?: number;
  query?: string;
  ids?: string[];
}

function normalizeOffset(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(MAX_OFFSET, Math.max(0, Math.floor(value)))
    : 0;
}

/**
 * Breadth-first summary so a bounded snapshot reveals root structure before
 * deeply nested children; all matching nodes are counted for overview/pagination.
 */
function summarizeCanvasNodes(nodes: DocumentNode[], options: CanvasNodeQuery | number = {}) {
  const query = typeof options === "number" ? {} : options;
  const limit = query.limit ?? (typeof options === "number" ? options : MAX_CANVAS_INFO_NODES);
  const offset = normalizeOffset(query.offset);
  const keyword = String(query.query ?? "").trim().toLowerCase();
  const wantedIds = query.ids ? new Set(query.ids) : undefined;
  const summaries: Array<Record<string, unknown>> = [];
  let total = 0;
  let matched = 0;
  const labels = new Map<string, string>();
  const kinds: Record<string, number> = {};
  const groups: Array<{ id: string; name?: string; childCount: number }> = [];
  let groupCount = 0;
  const queue: Array<{ node: DocumentNode; parentId: string | null }> = nodes.map((node) => ({ node, parentId: null }));
  for (let index = 0; index < queue.length; index++) {
    const { node, parentId } = queue[index];
    if (node.label) {
      const label = findNodeText(node);
      if (label) labels.set(node.label.edgeId, label.slice(0, 100));
    }
    if ((!wantedIds || wantedIds.has(node.id)) && matchesNodeQuery(node, keyword)) {
      total++;
      const key = String(node.data.kind ?? node.type);
      kinds[key] = (kinds[key] ?? 0) + 1;
      if (node.children.length) {
        groupCount++;
        const name = String(node.data.name ?? "");
        if (groups.length < 20) groups.push({ id: node.id, ...(name ? { name } : {}), childCount: node.children.length });
      }
      if (matched >= offset && summaries.length < limit) {
        const { x, y, width, height, kind, name } = node.data;
        const text = findNodeText(node);
        summaries.push({
          id: node.id,
          parentId,
          type: node.type,
          ...(typeof kind === "string" ? { kind } : {}),
          ...(typeof name === "string" ? { name } : {}),
          ...(text ? { text: text.slice(0, 160) } : {}),
          ...(typeof x === "number" ? { x } : {}),
          ...(typeof y === "number" ? { y } : {}),
          ...(typeof width === "number" ? { width } : {}),
          ...(typeof height === "number" ? { height } : {}),
        });
      }
      matched++;
    }
    for (const child of node.children) queue.push({ node: child, parentId: node.id });
  }
  return { summaries, total, labels, kinds, groups, groupCount };
}

function getTargetIds(editor: Editor, args: Record<string, unknown>): string[] {
  if (args.ids === undefined) {
    return (editor.app.editor.list ?? []).map((element) => editor.renderer.getId(element));
  }
  if (
    !Array.isArray(args.ids) ||
    !args.ids.length ||
    args.ids.some((id) => typeof id !== "string" || !id)
  ) {
    throw new Error("ids 必须是非空文档 ID 数组");
  }
  const ids = [...new Set(args.ids as string[])];
  const edges = new Set(editor.document.snapshot().edges.map((edge) => edge.id));
  for (const id of ids) {
    if (!editor.document.getNode(id) && !edges.has(id)) throw new Error(`目标不存在: ${id}`);
  }
  return ids;
}

type ToolCategory =
  "file" | "edit" | "shape" | "layout" | "template" | "text" | "view" | "canvas" | "system" | "interaction";

interface ToolParameter {
  type: "string" | "number" | "integer" | "array" | "boolean";
  description?: string;
  enum?: string[];
  items?: ToolParameter;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  minLength?: number;
  maxLength?: number;
}

export interface AgentTool {
  name: string;
  description: string;
  parameters: { type: "object"; properties: Record<string, ToolParameter>; required?: string[] };
  execute: (editor: Editor, args: Record<string, unknown>, context?: AgentToolContext) => Promise<string> | string;
  category: ToolCategory;
  mcp?: { readOnly?: boolean; requiresIds?: boolean };
  confirmation?: (editor: Editor, args?: Record<string, unknown>) => import("./agent-question").UserQuestion | undefined;
  confirmationAction?: string;
  transaction?: boolean;
}

export function validateToolArguments(tool: AgentTool, args: Record<string, unknown>) {
  const validate = (name: string, value: unknown, rule: ToolParameter) => {
    if (rule.type === "array") {
      if (!Array.isArray(value) || value.length < (rule.minItems ?? 0) || value.length > (rule.maxItems ?? Infinity) || (rule.uniqueItems && new Set(value).size !== value.length))
        throw new Error(`无效的数组参数: ${name}`);
      const itemRule = rule.items;
      if (itemRule) value.forEach((item) => validate(name, item, itemRule));
    } else if (rule.type === "number" || rule.type === "integer") {
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        (rule.type === "integer" && !Number.isInteger(value)) ||
        value < (rule.minimum ?? -Infinity) ||
        value > (rule.maximum ?? Infinity)
      )
        throw new Error(`无效的数值参数: ${name}`);
    } else if (rule.type === "boolean") {
      if (typeof value !== "boolean") throw new Error(`无效的布尔参数: ${name}`);
    } else if (typeof value !== "string" || value.trim().length < (rule.minLength ?? 0) || value.length > (rule.maxLength ?? Infinity)) throw new Error(`无效的字符串参数: ${name}`);
    if (rule.enum && !rule.enum.includes(String(value))) throw new Error(`不支持的参数值: ${name}`);
  };
  for (const name of tool.parameters.required ?? []) {
    if (args[name] === undefined) throw new Error(`缺少参数: ${name}`);
  }
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(tool.parameters.properties, name))
      throw new Error(`未知参数: ${name}。允许参数: ${Object.keys(tool.parameters.properties).join(", ") || "无"}。请使用原始参数名，不要翻译。`);
    const rule = tool.parameters.properties[name]!;
    validate(name, value, rule);
  }
}

async function executeCommand(editor: Editor, id: string) {
  const result = await editor.commands.execute(id);
  if (!result.success) throw new Error(result.message);
  return result.message;
}

function commandTool(
  name: string,
  description: string,
  category: ToolCategory,
  id: string,
): AgentTool {
  return {
    name,
    description,
    category,
    parameters: { type: "object", properties: {} },
    execute: (editor) => executeCommand(editor, id),
  };
}

function selectedActionConfirmation(editor: Editor, action: string) {
  const selectedIds = [...new Set((editor.app.editor.list ?? []).map((element) => editor.renderer.getId(element)))];
  const document = editor.document.snapshot();
  if (selectedIds.length === 0) return undefined;
  const nodes = selectedIds.map((id) => editor.document.getNode(id)).filter(Boolean);
  const edges = selectedIds.filter((id) => document.edges.some((edge) => edge.id === id));
  const examples = nodes.slice(0, 3).map((node) => findNodeText(node!) || String(node!.data.name ?? node!.type));
  const remaining = selectedIds.length - nodes.length - edges.length;
  const targets = [
    ...examples,
    ...(edges.length ? [`${edges.length} 条连接线`] : []),
    ...(remaining > 0 ? [`另有 ${remaining} 个元素`] : []),
  ].filter(Boolean).join("、");
  return {
    question: `将${action}当前选中的 ${selectedIds.length} 个元素${targets ? `（${targets}）` : ""}？`,
    options: ["继续执行", "取消"],
    multiple: false,
  };
}

function targetIdsConfirmation(
  editor: Editor,
  args: Record<string, unknown> | undefined,
  action: string,
) {
  const rawIds = Array.isArray(args?.ids) ? args.ids : [];
  const ids = [...new Set(rawIds.filter((id): id is string => typeof id === "string" && id.length > 0))];
  if (!ids.length) return undefined;

  const document = editor.document.snapshot();
  const edges = new Map(document.edges.map((edge) => [edge.id, edge]));
  const { labels } = summarizeCanvasNodes(document.nodes);
  const nodes = ids.map((id) => editor.document.getNode(id)).filter(Boolean);
  const edgeCount = ids.filter((id) => edges.has(id)).length;
  const examples = nodes.slice(0, 3).map((node) =>
    findNodeText(node!) || String(node!.data.name ?? node!.type));
  if (edgeCount) examples.push(`${edgeCount} 条连接线${labels.size ? `（如 ${[...labels.values()][0]}）` : ""}`);
  const remaining = ids.length - nodes.length - edgeCount;
  if (remaining > 0) examples.push(`另有 ${remaining} 个元素`);

  return {
    question: `将${action} ${ids.length} 个指定文档元素${examples.length ? `（${examples.join("、")}）` : ""}？`,
    options: ["继续执行", "取消"],
    multiple: false,
  };
}

function canvasActionConfirmation(editor: Editor, action: "clear" | "load") {
  const document = editor.document.snapshot();
  const nodeCount = summarizeCanvasNodes(document.nodes).total;
  const edgeCount = document.edges.length;
  const impact = `${nodeCount} 个节点和 ${edgeCount} 条连接线`;
  return {
    question: action === "clear"
      ? `清空画布上的 ${impact}？`
      : `打开新文件会替换当前画布上的 ${impact}，要继续吗？`,
    options: ["继续执行", "取消"],
    multiple: false,
  };
}

function mediaCommandTool(name: string, label: string, action: string): AgentTool {
  return {
    ...commandTool(name, `通过文件选择器插入${label}；仅在用户明确要求插入媒体时使用。`, "file", action),
    transaction: false,
    confirmationAction: "打开文件选择器",
    confirmation: () => ({
      question: `请选择要插入的${label}文件。文件只会导入到当前画布，不会上传给模型。`,
      options: ["打开文件选择器", "取消"],
      multiple: false,
    }),
  };
}

const AGENT_TOOLS: AgentTool[] = [
  // 文件操作
  commandTool("save_file", "保存当前流程图文件", "file", ACTION_NAME.SAVE),
  {
    ...commandTool("load_file", "加载流程图文件（会替换当前画布）", "file", ACTION_NAME.LOAD),
    transaction: false,
    confirmation: (editor) => canvasActionConfirmation(editor, "load"),
  },
  mediaCommandTool("insert_image", "图片", ACTION_NAME.INSERT_IMAGE),
  mediaCommandTool("insert_video", "视频", ACTION_NAME.INSERT_VIDEO),
  mediaCommandTool("insert_audio", "音频", ACTION_NAME.INSERT_AUDIO),
  commandTool("export_png", "导出为 PNG 图片", "file", ACTION_NAME.EXPORT_PNG),
  commandTool("export_svg", "导出为 SVG 矢量图", "file", ACTION_NAME.EXPORT_SVG),

  // 编辑操作
  commandTool("undo", "撤销上一步操作", "edit", ACTION_NAME.UNDO),
  commandTool("redo", "重做上一步操作", "edit", ACTION_NAME.REDO),
  {
    ...commandTool("delete", "删除选中的元素（执行前会确认影响范围）", "edit", ACTION_NAME.DELETE),
    confirmation: (editor) => selectedActionConfirmation(editor, "删除"),
  },
  {
    name: "delete_elements",
    category: "edit",
    mcp: { requiresIds: true },
    description: "按稳定文档 ID 删除指定元素，包括单条连接线（执行前会确认影响范围）",
    parameters: {
      type: "object",
      properties: { ids: REQUIRED_TARGET_IDS_PARAMETER },
      required: ["ids"],
    },
    confirmation: (editor, args) => targetIdsConfirmation(editor, args, "删除"),
    execute: async (editor, args) => {
      const ids = getTargetIds(editor, args);
      const result = await editor.commands.execute("document.elements.delete", { ids });
      if (!result.success) throw new Error(result.message);
      return result.message;
    },
  },
  {
    name: "optimize_connectors",
    category: "edit",
    mcp: {},
    description: "将选中的连线（或指定文档 ID）恢复为自动端点，让运行时按真实布局、障碍物和已有连线重新选择最佳连接点与路径",
    parameters: {
      type: "object",
      properties: { ids: TARGET_IDS_PARAMETER },
      required: [],
    },
    confirmation: (editor, args) => args?.ids === undefined
      ? selectedActionConfirmation(editor, "重算端点")
      : targetIdsConfirmation(editor, args, "重算端点"),
    execute: async (editor, args) => {
      const edges = new Set(editor.document.snapshot().edges.map((edge) => edge.id));
      let ids: string[];
      if (args.ids === undefined) {
        ids = [...new Set((editor.app.editor.list ?? []).map((element) => editor.renderer.getId(element)))]
          .filter((id) => edges.has(id));
      } else {
        const requested = getTargetIds(editor, args);
        ids = requested.filter((id) => edges.has(id));
        if (ids.length !== requested.length) throw new Error("目标中包含非连接线元素");
      }
      if (!ids.length) throw new Error("请先选中要重算的连线");
      const result = await editor.commands.execute("document.connectors.resetPorts", { ids });
      if (!result.success) throw new Error(result.message);
      return result.message;
    },
  },
  commandTool("copy", "复制选中的元素", "edit", ACTION_NAME.COPY),
  {
    ...commandTool("cut", "剪切选中的元素（执行前会确认影响范围）", "edit", ACTION_NAME.CUT),
    confirmation: (editor) => selectedActionConfirmation(editor, "剪切"),
  },
  commandTool("paste", "粘贴复制的元素", "edit", ACTION_NAME.PASTE),
  commandTool("duplicate", "复制选中元素到偏移位置", "edit", ACTION_NAME.DUPLICATE),
  commandTool("select_all", "选中画布上所有元素", "edit", ACTION_NAME.SELECT_ALL),
  {
    name: "select_elements",
    category: "interaction",
    mcp: { readOnly: true, requiresIds: true },
    transaction: false,
    description: "按稳定文档 ID 选中节点或连接线；只改变选区，不修改文档",
    parameters: {
      type: "object",
      properties: { ids: REQUIRED_TARGET_IDS_PARAMETER },
      required: ["ids"],
    },
    execute: (editor, args) => {
      const ids = getTargetIds(editor, args);
      const elements = ids
        .map((id) => editor.renderer.getNode(id))
        .filter((element): element is NonNullable<typeof element> => Boolean(element));
      if (elements.length !== ids.length) throw new Error("无法定位部分目标元素，请先刷新画布状态");
      editor.app.editor.select(elements);
      return JSON.stringify({ selectedIds: ids, count: elements.length });
    },
  },

  // 布局操作
  {
    name: "align",
    category: "layout",
    description: "对齐选中的元素",
    parameters: {
      type: "object",
      properties: {
        direction: {
          type: "string",
          enum: ["left", "center", "right", "top", "middle", "bottom"],
          description: "对齐方向",
        },
      },
      required: ["direction"],
    },
    execute: async (editor, args) => {
      const direction = args.direction as string;
      const actionMap: Record<string, string> = {
        left: ACTION_NAME.ALIGN_LEFT,
        center: ACTION_NAME.ALIGN_CENTER,
        right: ACTION_NAME.ALIGN_RIGHT,
        top: ACTION_NAME.ALIGN_TOP,
        middle: ACTION_NAME.ALIGN_MIDDLE,
        bottom: ACTION_NAME.ALIGN_BOTTOM,
      };
      const action = actionMap[direction];
      if (!action) throw new Error(`不支持的对齐方向: ${direction}`);
      return executeCommand(editor, action);
    },
  },
  {
    name: "distribute",
    category: "layout",
    description: "均匀分布选中的元素",
    parameters: {
      type: "object",
      properties: {
        direction: {
          type: "string",
          enum: ["horizontal", "vertical"],
          description: "分布方向",
        },
      },
      required: ["direction"],
    },
    execute: async (editor, args) => {
      const direction = args.direction as string;
      const action =
        direction === "horizontal"
          ? ACTION_NAME.DISTRIBUTE_HORIZONTAL
          : ACTION_NAME.DISTRIBUTE_VERTICAL;
      return executeCommand(editor, action);
    },
  },
  commandTool("group", "将选中的元素编组", "layout", ACTION_NAME.GROUP),
  commandTool("ungroup", "取消选中的编组", "layout", ACTION_NAME.UNGROUP),

  // 图层操作
  commandTool("bring_forward", "将选中的元素上移一层", "layout", ACTION_NAME.BRING_FORWARD),
  commandTool("send_backward", "将选中的元素下移一层", "layout", ACTION_NAME.SEND_BACKWARD),
  commandTool("bring_to_front", "将选中的元素置于顶层", "layout", ACTION_NAME.BRING_TO_FRONT),
  commandTool("send_to_back", "将选中的元素置于底层", "layout", ACTION_NAME.SEND_TO_BACK),

  // 图形创建
  {
    name: "create_shape",
    category: "shape",
    mcp: {},
    description: "在画布上创建图形",
    parameters: {
      type: "object",
      properties: {
        shape_type: {
          type: "string",
          enum: Object.keys(SHAPE_TOOLS),
          description: "图形类型",
        },
        x: {
          type: "number",
          description: "X 坐标（可选，默认画布中心）",
        },
        y: {
          type: "number",
          description: "Y 坐标（可选，默认画布中心）",
        },
        width: {
          type: "number",
          description: "宽度（可选）",
        },
        height: {
          type: "number",
          description: "高度（可选）",
        },
        text: {
          type: "string",
          description: "图形内的文本（可选）",
        },
      },
      required: ["shape_type"],
    },
    execute: (editor, args) => {
      const shapeType = args.shape_type as string;
      const tool = SHAPE_TOOLS[shapeType];
      if (!Object.hasOwn(SHAPE_TOOLS, shapeType)) throw new Error(`不支持的图形类型: ${shapeType}`);

      const x = typeof args.x === "number" ? args.x : 200;
      const y = typeof args.y === "number" ? args.y : 200;
      const width = typeof args.width === "number" ? args.width : 120;
      const height = typeof args.height === "number" ? args.height : 72;

      const element = editor.createShape({
        tool,
        x,
        y,
        width,
        height,
        text: typeof args.text === "string" ? args.text : undefined,
      }, { select: false });
      if (element) {
        const id = editor.renderer.getId(element);
        return JSON.stringify({ message: `已创建 ${shapeType} 图形`, id });
      }
      throw new Error(`创建 ${shapeType} 图形失败`);
    },
  },

  // 批量创建图形
  {
    name: "batch_create_shapes",
    category: "shape",
    mcp: {},
    description: "按网格批量创建同类型图形，支持文本数组，自动按图形尺寸计算无重叠的排列步长。",
    parameters: {
      type: "object",
      properties: {
        shape_type: {
          type: "string",
          enum: Object.keys(SHAPE_TOOLS),
          description: "所有图形的类型",
        },
        count: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          description: "创建数量（1-20）",
        },
        texts: {
          type: "array",
          description: "可选的文本数组，对应每个图形。如果少于 count，剩余图形无文本",
          items: { type: "string" },
        },
        start_x: {
          type: "number",
          description: "起始 X 坐标（可选，默认 100）",
        },
        start_y: {
          type: "number",
          description: "起始 Y 坐标（可选，默认 100）",
        },
        width: {
          type: "number",
          minimum: 1,
          description: "每个图形的宽度（可选，默认 120）",
        },
        height: {
          type: "number",
          minimum: 1,
          description: "每个图形的高度（可选，默认 72）",
        },
        spacing_x: {
          type: "number",
          minimum: 0,
          description: "水平坐标步长，至少为宽度 + 30（可选，默认宽度 + 30）",
        },
        spacing_y: {
          type: "number",
          minimum: 0,
          description: "垂直坐标步长，至少为高度 + 28（可选，默认高度 + 28）",
        },
        columns: {
          type: "integer",
          minimum: 0,
          description: "网格列数。0 表示水平排列（可选，默认 5）",
        },
      },
      required: ["shape_type", "count"],
    },
    execute: (editor, args) => {
      const shapeType = args.shape_type as string;
      const count = args.count as number;
      const texts = Array.isArray(args.texts) ? (args.texts as string[]) : [];
      const startX = typeof args.start_x === "number" ? args.start_x : 100;
      const startY = typeof args.start_y === "number" ? args.start_y : 100;
      const width = typeof args.width === "number" ? args.width : 120;
      const height = typeof args.height === "number" ? args.height : 72;
      const spacingX = Math.max(width + 30, typeof args.spacing_x === "number" ? args.spacing_x : 0);
      const spacingY = Math.max(height + 28, typeof args.spacing_y === "number" ? args.spacing_y : 0);
      const columns =
        args.columns === 0 ? count : typeof args.columns === "number" ? args.columns : 5;

      const tool = SHAPE_TOOLS[shapeType];
      if (!Object.hasOwn(SHAPE_TOOLS, shapeType)) throw new Error(`不支持的图形类型: ${shapeType}`);

      let created = 0;
      const ids: string[] = [];
      const elements = editor.createShapes(Array.from({ length: count }, (_, i) => {
        const col = i % columns;
        const row = Math.floor(i / columns);
        return {
          tool,
          x: startX + col * spacingX,
          y: startY + row * spacingY,
          width,
          height,
          text: texts[i],
        };
      }), { select: false });
      for (const element of elements) {
        ids.push(editor.renderer.getId(element));
      }
      created = elements.length;
      return JSON.stringify({
        message: `已批量创建 ${created}/${count} 个 ${shapeType} 图形`,
        ids,
        layout: { columns, spacing_x: spacingX, spacing_y: spacingY },
      });
    },
  },

  // 模板插入
  {
    name: "insert_template",
    category: "template",
    description: "插入固定内容的预设模板，支持位置和缩放；仅在用户明确要求模板或已确认模板内容符合需求时使用，不能代替定制绘制",
    parameters: {
      type: "object",
      properties: {
        template_type: {
          type: "string",
          enum: Object.keys(templateMap),
          description: "模板类型",
        },
        offset_x: {
          type: "number",
          description: "水平位置偏移（可选，默认为 100）",
        },
        offset_y: {
          type: "number",
          description: "垂直位置偏移（可选，默认为 80）",
        },
        scale: {
          type: "number",
          description: "缩放因子（可选，默认为 1，范围 0.5-2）",
        },
      },
      required: ["template_type"],
    },
    execute: async (editor, args) => {
      const templateType = args.template_type as string;
      const offsetX = typeof args.offset_x === "number" ? args.offset_x : 100;
      const offsetY = typeof args.offset_y === "number" ? args.offset_y : 80;
      const scale = Math.max(0.5, Math.min(2, typeof args.scale === "number" ? args.scale : 1));

      if (!TemplateRegistry.isValidKind(templateType)) {
        throw new Error(`不支持的模板类型: ${templateType}`);
      }

      const data = templateMap[templateType]();

      // 应用位置偏移和缩放
      const transformedGraph = {
        nodes: data.graph.nodes.map((node) => ({
          ...node,
          x: node.x * scale + offsetX,
          y: node.y * scale + offsetY,
          width: node.width * scale,
          height: node.height * scale,
        })),
        edges: data.graph.edges.map((edge) => ({ ...edge })),
      };

      insertTemplateFlow(editor, transformedGraph, getTemplateStyle, data.settings);
      const scaleStr = scale !== 1 ? ` (缩放 ${Math.round(scale * 100)}%)` : "";
      return `已插入 ${templateType} 模板${scaleStr}`;
    },
  },

  // 属性修改
  {
    name: "set_style",
    category: "shape",
    mcp: { requiresIds: true },
    description:
      "按文档 ids 修改元素的样式、位置、尺寸和圆角；省略 ids 时修改当前选区。组合的样式自动应用到形状子元素。",
    parameters: {
      type: "object",
      properties: {
        ids: TARGET_IDS_PARAMETER,
        fill: {
          type: "string",
          description: "填充颜色（如 #ff0000 或 red）",
        },
        stroke: {
          type: "string",
          description: "边框颜色",
        },
        stroke_width: {
          type: "number",
          description: "边框宽度",
        },
        opacity: {
          type: "number",
          description: "透明度（0-1）",
        },
        x: {
          type: "number",
          description: "X 坐标位置（文档逻辑坐标，与缩放无关）",
        },
        y: {
          type: "number",
          description: "Y 坐标位置（文档逻辑坐标，与缩放无关）",
        },
        width: {
          type: "number",
          description: "宽度（最小值为 1）",
        },
        height: {
          type: "number",
          description: "高度（最小值为 1）",
        },
        rotation: {
          type: "number",
          description: "旋转角度（度数）",
        },
        corner_radius: {
          type: "number",
          description: "圆角半径",
        },
      },
      required: [],
    },
    execute: (editor, args) => {
      const ids = getTargetIds(editor, args);
      if (ids.length === 0) {
        throw new Error("请先选中要修改的元素");
      }
      const keys = [
        "x",
        "y",
        "width",
        "height",
        "rotation",
        "fill",
        "stroke",
        "stroke_width",
        "opacity",
        "corner_radius",
      ];
      const patch = Object.fromEntries(
        keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]),
      );
      if (!Object.keys(patch).length) throw new Error("未提供要修改的属性");
      return editor.commands
        .execute("document.presentation.update", {
          ids,
          patch,
        })
        .then((result) => {
          if (!result.success)
            throw new Error(
              `${result.message}。请核对当前快照或 search_elements 中的稳定文档 ID，属性适用于目标类型；文字颜色、字号请改用 modify_text。`,
            );
          return result.message;
        });
    },
  },

  // 文字修改
  {
    name: "modify_text",
    category: "text",
    mcp: { requiresIds: true },
    description:
      "按文档 ids 修改文字内容、字号和颜色；省略 ids 时使用当前选区。自动处理节点和组合内的文字。",
    parameters: {
      type: "object",
      properties: {
        ids: TARGET_IDS_PARAMETER,
        text: {
          type: "string",
          description: "文字内容",
        },
        font_size: {
          type: "number",
          description: "字号（如 14）",
        },
        text_color: {
          type: "string",
          description: "文字颜色（如 #000000）",
        },
      },
      required: [],
    },
    execute: (editor, args) => {
      const ids = getTargetIds(editor, args);
      if (ids.length === 0) {
        throw new Error("请先选中要修改文字的元素");
      }

      const keys = ["text", "font_size", "text_color"];
      const patch = Object.fromEntries(
        keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]),
      );
      if (!Object.keys(patch).length) throw new Error("未提供要修改的文字属性");
      return editor.commands
        .execute("document.presentation.update", {
          ids,
          patch,
        })
        .then((result) => {
          if (!result.success)
            throw new Error(
              `${result.message}。请核对当前快照或 search_elements 中的稳定文档 ID，目标是包含文字的元素。`,
            );
          return result.message;
        });
    },
  },

  // 视图控制
  commandTool("zoom_fit", "适应画布内容", "view", ACTION_NAME.VIEW_FIT),
  commandTool("zoom_in", "放大画布", "view", ACTION_NAME.ZOOM_IN),
  commandTool("zoom_out", "缩小画布", "view", ACTION_NAME.ZOOM_OUT),
  commandTool("zoom_reset", "重置缩放为 100%", "view", ACTION_NAME.ZOOM_RESET),

  // 画布操作
  {
    ...commandTool("clear_canvas", "清空画布上的所有元素（执行前会确认影响范围）", "canvas", ACTION_NAME.CLEAR_CANVAS),
    confirmation: (editor) => canvasActionConfirmation(editor, "clear"),
  },
  {
    name: "get_canvas_info",
    category: "canvas",
    mcp: { readOnly: true },
    description: "获取画布逻辑节点、文字、文档坐标、连线端点及当前选区，绘制或验证前使用。坐标不受视图缩放影响；支持按关键词/文档 ID/分页查询节点与连线，大画布用 offset_nodes/offset_edges 逐页遍历，用 related_node_ids 查指定节点的关联连线。",
    parameters: {
      type: "object",
      properties: {
        max_nodes: { type: "integer", minimum: 1, maximum: MAX_CANVAS_INFO_NODES, description: "最多返回多少节点，默认 80" },
        max_edges: { type: "integer", minimum: 1, maximum: MAX_CANVAS_INFO_EDGES, description: "最多返回多少连线，默认 100" },
        offset_nodes: { type: "integer", minimum: 0, maximum: MAX_OFFSET, description: "节点分页起点，默认 0" },
        offset_edges: { type: "integer", minimum: 0, maximum: MAX_OFFSET, description: "连线分页起点，默认 0" },
        query: { type: "string", description: "按文字、name、kind 或类型过滤节点" },
        ids: { type: "array", items: { type: "string" }, description: "只返回指定稳定文档 ID 的节点" },
        related_node_ids: { type: "array", items: { type: "string" }, description: "只返回端点连到这些节点 ID 的连接线" },
      },
      required: [],
    },
    execute: (editor, args) => {
      const document = editor.document.snapshot();
      const maxNodes = typeof args.max_nodes === "number" ? args.max_nodes : MAX_CANVAS_INFO_NODES;
      const maxEdges = typeof args.max_edges === "number" ? args.max_edges : MAX_CANVAS_INFO_EDGES;
      const offsetNodes = normalizeOffset(args.offset_nodes);
      const offsetEdges = normalizeOffset(args.offset_edges);
      const { summaries: nodes, total: nodeCount, labels, kinds, groups, groupCount } = summarizeCanvasNodes(document.nodes, {
        limit: maxNodes,
        offset: offsetNodes,
        query: typeof args.query === "string" ? args.query : undefined,
        ids: Array.isArray(args.ids) ? args.ids.filter((id): id is string => typeof id === "string") : undefined,
      });
      const scale = editor.app.tree.scaleX || 1;
      const zoomPercent = Math.round(scale * 100);
      const selectedIds = [...new Set((editor.app.editor.list ?? []).map((element) => editor.renderer.getId(element)))];
      const relatedIds = Array.isArray(args.related_node_ids)
        ? new Set(args.related_node_ids.filter((id): id is string => typeof id === "string"))
        : undefined;
      const endpointId = (endpoint: unknown): string =>
        endpoint && typeof endpoint === "object" && "nodeId" in endpoint && typeof endpoint.nodeId === "string"
          ? endpoint.nodeId
          : "";
      const matchingEdges = relatedIds
        ? document.edges.filter((edge) => relatedIds.has(endpointId(edge.from)) || relatedIds.has(endpointId(edge.to)))
        : document.edges;
      const edges = matchingEdges.slice(offsetEdges, offsetEdges + maxEdges).map((edge) => ({
        id: edge.id,
        parentId: edge.parentId,
        from: edge.from,
        to: edge.to,
        routeType: edge.data.routeType ?? document.settings.connectorRouteType ?? "orthogonal",
        ...(labels.has(edge.id) ? { label: labels.get(edge.id) } : {}),
      }));
      const truncatedNodes = nodeCount > offsetNodes + nodes.length;
      const truncatedEdges = matchingEdges.length > offsetEdges + edges.length;
      return JSON.stringify({
        documentId: document.id,
        rootNodeCount: document.nodes.length,
        nodeCount,
        edgeCount: document.edges.length,
        matchedEdgeCount: matchingEdges.length,
        zoomPercent,
        selectedIds,
        nodeKinds: kinds,
        groupCount,
        groups,
        nodes,
        edges,
        ...(truncatedNodes ? { nextOffsetNodes: offsetNodes + nodes.length } : {}),
        ...(truncatedEdges ? { nextOffsetEdges: offsetEdges + edges.length } : {}),
        truncated: truncatedNodes || truncatedEdges,
      });
    },
  },
  {
    name: "get_selection_info",
    category: "canvas",
    mcp: { readOnly: true },
    description: "获取当前选区的文档节点和连接线信息，不包含内部渲染子元素。最多返回 50 个目标。",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
    execute: (editor) => {
      const ids = [
        ...new Set((editor.app.editor.list ?? []).map((element) => editor.renderer.getId(element))),
      ];
      const edges = new Map(editor.document.snapshot().edges.map((edge) => [edge.id, edge]));
      // 投影到摘要字段，避免返回递归渲染子树和完整 data 撑爆工具结果与 context。
      const elements = ids.slice(0, 50).map((id) => {
        const edge = edges.get(id);
        if (edge) {
          return {
            id: edge.id,
            type: "connector",
            from: edge.from,
            to: edge.to,
            ...(edge.data.routeType ? { routeType: edge.data.routeType } : {}),
          };
        }
        const node = editor.document.getNode(id);
        if (!node) return undefined;
        const { x, y, width, height, kind, name } = node.data;
        const text = findNodeText(node);
        return {
          id: node.id,
          type: node.type,
          ...(typeof kind === "string" ? { kind } : {}),
          ...(typeof name === "string" ? { name } : {}),
          ...(text ? { text: text.slice(0, 160) } : {}),
          ...(typeof x === "number" ? { x } : {}),
          ...(typeof y === "number" ? { y } : {}),
          ...(typeof width === "number" ? { width } : {}),
          ...(typeof height === "number" ? { height } : {}),
        };
      }).filter(Boolean);
      return JSON.stringify({
        elements,
        total: ids.length,
        truncated: ids.length > 50,
      });
    },
  },

  {
    name: "screenshot_check",
    category: "canvas",
    mcp: { readOnly: true },
    description: "截取当前画布可见区域并做渲染态自校验：检查空白截图、节点重叠与异常坐标，返回结构化问题报告；截图在 AI 助手面板中展示，不修改画布。",
    parameters: { type: "object", properties: {}, required: [] },
    execute: async (editor, _args, context) => {
      const { report, capture } = await runScreenshotCheck(editor);
      if (capture) context?.onScreenshot?.(capture);
      return JSON.stringify(report);
    },
  },

  // 搜索与连接
  {
    name: "search_elements",
    category: "canvas",
    mcp: { readOnly: true },
    description:
      "按文字、节点类型、kind 或名称搜索文档逻辑节点，返回可用于修改和连接的稳定文档 ID；省略 query 时可按 offset/limit 分页遍历，支持 kind 过滤。",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "搜索关键词，匹配元素的文字内容、name、kind 或类型；省略时匹配全部节点",
        },
        kind: { type: "string", description: "按节点 kind 精确过滤" },
        offset: { type: "integer", minimum: 0, maximum: MAX_OFFSET, description: "分页起点，默认 0" },
        limit: { type: "integer", minimum: 1, maximum: MAX_SEARCH_LIMIT, description: "最多返回多少结果，默认 100" },
      },
      required: [],
    },
    execute: (editor, args) => {
      const query = String(args.query ?? "").trim().toLowerCase();
      const kind = String(args.kind ?? "").trim().toLowerCase();
      const offset = normalizeOffset(args.offset);
      const limit = typeof args.limit === "number" && Number.isFinite(args.limit)
        ? Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.floor(args.limit)))
        : 100;
      const matches: Array<Record<string, unknown>> = [];
      let total = 0;
      let seen = 0;
      const queue: Array<{ node: DocumentNode; parentId: string | null }> =
        editor.document.snapshot().nodes.map((node) => ({ node, parentId: null }));
      for (let index = 0; index < queue.length; index++) {
        const { node, parentId } = queue[index];
        if (
          (!kind || String(node.data.kind ?? "").toLowerCase() === kind) &&
          matchesNodeQuery(node, query)
        ) {
          const text = getDirectNodeText(node);
          const name = String(node.data.name ?? "");
          if (seen >= offset && matches.length < limit) {
            matches.push({
              id: node.id,
              parentId,
              type: node.type,
              name,
              text: text.slice(0, 100),
              x: node.data.x ?? 0,
              y: node.data.y ?? 0,
              width: node.data.width,
              height: node.data.height,
            });
          }
          seen++;
          total++;
        }
        for (const child of node.children) queue.push({ node: child, parentId: node.id });
      }
      const truncated = total > offset + matches.length;
      return JSON.stringify({
        matches,
        total,
        truncated,
        ...(truncated ? { nextOffset: offset + matches.length } : {}),
      });
    },
  },
  {
    name: "connect_elements",
    category: "canvas",
    mcp: {},
    description: "使用文档 ID 连接两个节点，按相对位置自动选择端口；节点重叠时需先调整布局。",
    parameters: {
      type: "object",
      properties: {
        from: {
          type: "string",
          description: "起始节点的文档 ID",
        },
        to: {
          type: "string",
          description: "目标节点的文档 ID",
        },
      },
      required: ["from", "to"],
    },
    execute: (editor, args) => {
      const fromId = String(args.from || "");
      const toId = String(args.to || "");
      if (!editor.document.getNode(fromId)) throw new Error(`起始节点不存在: ${fromId}`);
      if (!editor.document.getNode(toId)) throw new Error(`目标节点不存在: ${toId}`);
      if (fromId === toId) throw new Error("不能连接节点自身");

      const fromNode = editor.renderer.getNode(fromId);
      const toNode = editor.renderer.getNode(toId);
      if (!fromNode || !toNode) throw new Error("无法获取节点布局，请先查询画布确认节点状态。");
      const fromBounds = fromNode.getBounds("box", "page");
      const toBounds = toNode.getBounds("box", "page");
      if (
        fromBounds.x < toBounds.x + toBounds.width &&
        fromBounds.x + fromBounds.width > toBounds.x &&
        fromBounds.y < toBounds.y + toBounds.height &&
        fromBounds.y + fromBounds.height > toBounds.y
      ) throw new Error("两个节点的边界重叠，请先使用 set_style 调整位置后再连接。");
      const documentRouteType = editor.document.snapshot?.()?.settings?.connectorRouteType;
      const routeType = typeof documentRouteType === "string" ? documentRouteType : getConnectorRouteType();
      const edgeId = editor.documentCommands.connectNodes(fromId, toId, { routeType });
      return JSON.stringify({ id: edgeId, from: fromId, to: toId, routeType });
    },
  },

  // 工具查询与自省
  {
    name: "ask_user",
    category: "interaction",
    description: "向用户提出业务问题，提供单选/多选和补充回答；等待回答后继续。必须单独调用，禁止索取密钥等秘密信息。",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", minLength: 1, maxLength: 500, description: "需要用户确认的问题" },
        options: { type: "array", minItems: 2, maxItems: 6, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 120 }, description: "2-6 个不同的可选回答" },
        multiple: { type: "boolean", description: "是否允许多选，默认 false" },
      },
      required: ["question", "options"],
    },
    execute: async (_editor, args, context) => {
      if (!context?.askUser) throw new Error("当前环境不支持交互式提问");
      const question = { question: args.question as string, options: args.options as string[], multiple: args.multiple === true };
      const answer = validateUserAnswer(question, await context.askUser(question));
      return JSON.stringify(answer);
    },
  },
  {
    name: "list_skills",
    category: "system",
    description: "查询内置工作流 skill 目录，复杂任务先选择相关 skill。",
    parameters: { type: "object", properties: {} },
    execute: () => JSON.stringify(getAgentSkills().map(({ name, description }) => ({ name, description }))),
  },
  {
    name: "get_skill",
    category: "system",
    description: "读取指定工作流 skill 的推荐工具和执行步骤；读取本身不执行画布修改。",
    parameters: {
      type: "object",
      properties: { name: { type: "string", enum: getAgentSkills().map((skill) => skill.name) } },
      required: ["name"],
    },
    execute: (_editor, args) => {
      const skill = getAgentSkills().find((item) => item.name === args.name);
      if (!skill) throw new Error(`未知 skill: ${String(args.name)}`);
      return JSON.stringify(skill);
    },
  },
  {
    name: "list_tools",
    description: "列出所有可用的 Agent 工具及其简要描述。用于了解 Agent 的能力。",
    parameters: {
      type: "object",
      properties: {
        category: {
          type: "string",
          description:
            "可选：按分类筛选工具。可选值: file(文件), edit(编辑), shape(图形), layout(布局), template(模板), text(文字), view(视图), canvas(画布), system(系统), interaction(用户交互)",
        },
      },
      required: [],
    },
    category: "system",
    execute: (_editor, args) => {
      return JSON.stringify(
        AGENT_TOOLS.filter((tool) => !args.category || tool.category === args.category).map(
          ({ name, description, category }) => ({ name, description, category }),
        ),
      );
    },
  },
  {
    name: "get_tool_details",
    description: "获取指定工具的详细信息，包括参数说明和可选值。用于了解如何使用某个工具。",
    parameters: {
      type: "object",
      properties: {
        tool_name: {
          type: "string",
          description: "工具名称（如 'create_shape', 'insert_template'）",
        },
      },
      required: ["tool_name"],
    },
    category: "system",
    execute: (_editor, args) => {
      const tool = AGENT_TOOLS.find((item) => item.name === args.tool_name);
      if (!tool) throw new Error(`工具不存在: ${String(args.tool_name)}`);
      const { name, description, category, parameters } = tool;
      return JSON.stringify({ name, description, category, parameters, requires_confirmation: Boolean(tool.confirmation) });
    },
  },
];

export function getAgentTools(): readonly AgentTool[] {
  return AGENT_TOOLS;
}
