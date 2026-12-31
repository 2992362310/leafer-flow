import type Editor from "@leafer-flow/core/editor";
import { collectSelectableItems } from "@leafer-flow/core/utils/selection";
import { MIN_NODE_GAP, OVERLAP_RATIO_THRESHOLD, TIGHT_GAP_THRESHOLD } from "@leafer-flow/core/core/layout-rules";
import type { IUI } from "leafer";

export interface VisualIssue {
  severity: "error" | "warning";
  code: "empty_canvas" | "blank_screenshot" | "invalid_bounds" | "overlap" | "tight_spacing";
  ids: string[];
  message: string;
  suggestion: string;
}

export interface ScreenshotCapture {
  dataUrl: string;
  width: number;
  height: number;
  inkRatio?: number;
}

export interface ScreenshotCheckResult {
  documentId?: string;
  checked: number;
  passed: boolean;
  errorCount: number;
  warningCount: number;
  issues: VisualIssue[];
  screenshot: { width: number; height: number; inkRatio?: number } | null;
}

interface RenderedElement {
  id: string;
  item: IUI;
  bounds: { x: number; y: number; width: number; height: number };
}

const MAX_ISSUES = 20;
const MAX_ABS_COORDINATE = 1_000_000;
const MAX_CANVAS_PIXELS = 100_000_000;
const INK_SAMPLE_GRID = 96;
const SCREENSHOT_PIXEL_RATIO = 2;
const MAX_SCREENSHOT_PIXELS = 16_000_000;

/** Keep preview crisp on HiDPI screens without allocating huge export canvases. */
function resolveScreenshotPixelRatio(editor: Editor): number {
  const viewport = editor.app?.canvas?.bounds as { width?: number; height?: number } | undefined;
  const area = viewport?.width && viewport?.height
    ? Math.max(1, viewport.width) * Math.max(1, viewport.height)
    : 0;
  if (area <= 0) return SCREENSHOT_PIXEL_RATIO;
  return Math.max(1, Math.min(SCREENSHOT_PIXEL_RATIO, Math.sqrt(MAX_SCREENSHOT_PIXELS / area)));
}

function isAncestor(ancestor: IUI, node: IUI): boolean {
  let parent = node.parent;
  while (parent) {
    if (parent === ancestor) return true;
    parent = parent.parent;
  }
  return false;
}

function readBounds(item: IUI): { x: number; y: number; width: number; height: number } | undefined {
  const bounds = item.getBounds?.("box", "page");
  if (!bounds) return undefined;
  return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
}

/** Pure rendered-geometry checks; works even when PNG export is unavailable. */
export function checkRenderedCanvas(editor: Editor): { checked: number; issues: VisualIssue[] } {
  const items = collectSelectableItems(editor.app?.tree?.children ?? []);
  const visible: RenderedElement[] = [];
  const issues: VisualIssue[] = [];
  const invalid: string[] = [];
  for (const item of items) {
    if (item.visible === false) continue;
    const bounds = readBounds(item);
    if (!bounds) continue;
    const id = editor.renderer.getId(item);
    // Only document nodes participate in overlap checks; connector bounding
    // boxes naturally span across their endpoint nodes.
    if (!id || !editor.document.getNode?.(id)) continue;
    if (
      !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y) ||
      !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height) ||
      Math.abs(bounds.x) > MAX_ABS_COORDINATE || Math.abs(bounds.y) > MAX_ABS_COORDINATE
    ) {
      invalid.push(id);
      continue;
    }
    if (bounds.width > 0 && bounds.height > 0) visible.push({ id, item, bounds });
  }
  if (invalid.length) {
    issues.push({
      severity: "error",
      code: "invalid_bounds",
      ids: invalid,
      message: `${invalid.length} 个元素坐标异常或超出合理范围：${invalid.slice(0, 6).join("、")}`,
      suggestion: "用 set_style 将这些元素的 x/y 修正到画布合理范围，或删除无效元素。",
    });
  }
  if (!visible.length) {
    issues.push({
      severity: "error",
      code: "empty_canvas",
      ids: [],
      message: "画布没有可见元素",
      suggestion: "先按用户需求创建节点；若元素被隐藏，先用 set_style 恢复 visible。",
    });
    return { checked: 0, issues };
  }
  const sorted = [...visible].sort((a, b) => a.bounds.x - b.bounds.x);
  for (let index = 0; index < sorted.length && issues.length < MAX_ISSUES; index++) {
    const a = sorted[index];
    const aRight = a.bounds.x + a.bounds.width;
    for (let other = index + 1; other < sorted.length && issues.length < MAX_ISSUES; other++) {
      const b = sorted[other];
      // Nodes are sorted by x; once b starts beyond the tight-spacing window,
      // no later node can be close to a on either axis.
      if (b.bounds.x > aRight + TIGHT_GAP_THRESHOLD) break;
      const overlapW = Math.min(aRight, b.bounds.x + b.bounds.width)
        - Math.max(a.bounds.x, b.bounds.x);
      const overlapH = Math.min(a.bounds.y + a.bounds.height, b.bounds.y + b.bounds.height)
        - Math.max(a.bounds.y, b.bounds.y);
      const gapX = Math.max(a.bounds.x - (b.bounds.x + b.bounds.width), b.bounds.x - aRight);
      const gapY = Math.max(a.bounds.y - (b.bounds.y + b.bounds.height), b.bounds.y - (a.bounds.y + a.bounds.height));
      const gap = Math.max(gapX, gapY);
      if (overlapW <= 0 || overlapH <= 0) {
        if (gap >= TIGHT_GAP_THRESHOLD) continue;
        issues.push({
          severity: "error",
          code: "tight_spacing",
          ids: [a.id, b.id],
          message: `元素 ${a.id} 与 ${b.id} ${gapX >= gapY ? "横向" : "纵向"}间距仅 ${Math.max(0, Math.round(gap))}px`,
          suggestion: `调用 fix_layout 自动拉开到至少 ${MIN_NODE_GAP}px，或用 set_style 调整 x/y。`,
        });
        continue;
      }
      const small = Math.min(a.bounds.width * a.bounds.height, b.bounds.width * b.bounds.height);
      const ratio = small > 0 ? (overlapW * overlapH) / small : 0;
      // Parent/child containment is rare; only walk the ancestor chain for real overlaps.
      if (isAncestor(a.item, b.item) || isAncestor(b.item, a.item)) continue;
      if (ratio >= OVERLAP_RATIO_THRESHOLD) {
        issues.push({
          severity: "error",
          code: "overlap",
          ids: [a.id, b.id],
          message: `元素 ${a.id} 与 ${b.id} 重叠约 ${Math.round(ratio * 100)}%`,
          suggestion: `调用 fix_layout 自动错开（最小间距 ${MIN_NODE_GAP}px），或用 set_style 逐个调整 x/y。`,
        });
        continue;
      }
      if (gap >= TIGHT_GAP_THRESHOLD) continue;
      issues.push({
        severity: "error",
        code: "tight_spacing",
        ids: [a.id, b.id],
        message: `元素 ${a.id} 与 ${b.id} ${gapX >= gapY ? "横向" : "纵向"}间距仅 ${Math.max(0, Math.round(gap))}px`,
        suggestion: `调用 fix_layout 自动拉开到至少 ${MIN_NODE_GAP}px，或用 set_style 调整 x/y。`,
      });
    }
  }
  return { checked: visible.length, issues };
}

/** Sample the exported canvas to detect a visually blank screenshot. */
function measureCanvasInk(canvas: unknown): number | undefined {
  const target = canvas as {
    context?: CanvasRenderingContext2D;
    pixelWidth?: number;
    pixelHeight?: number;
  } | undefined;
  const width = target?.pixelWidth ?? 0;
  const height = target?.pixelHeight ?? 0;
  const context = target?.context;
  if (!context || typeof context.getImageData !== "function" || !width || !height) return undefined;
  if (width * height > MAX_CANVAS_PIXELS) return undefined;
  const sampleWidth = Math.min(width, INK_SAMPLE_GRID);
  const sampleHeight = Math.min(height, INK_SAMPLE_GRID);
  const isInked = (data: Uint8ClampedArray, offset: number) =>
    data[offset] < 240 || data[offset + 1] < 240 || data[offset + 2] < 240;

  // Downsample on the GPU/native canvas first so only a tiny 96x96 buffer is
  // read back instead of the full-resolution screenshot.
  const source = (context as CanvasRenderingContext2D & { canvas?: HTMLCanvasElement }).canvas;
  if (source && typeof document !== "undefined" && typeof document.createElement === "function") {
    try {
      const small = document.createElement("canvas");
      small.width = sampleWidth;
      small.height = sampleHeight;
      const smallContext = small.getContext?.("2d");
      if (smallContext && typeof smallContext.drawImage === "function") {
        smallContext.drawImage(source, 0, 0, width, height, 0, 0, sampleWidth, sampleHeight);
        const data = smallContext.getImageData(0, 0, sampleWidth, sampleHeight).data;
        let ink = 0;
        for (let index = 0; index < sampleWidth * sampleHeight; index++) {
          if (isInked(data, index * 4)) ink++;
        }
        return Number((ink / (sampleWidth * sampleHeight)).toFixed(4));
      }
    } catch {
      // Fall through to strip sampling when offscreen downsampling is unavailable.
    }
  }

  // Fallback: read one pixel row per sampled Y instead of the whole canvas.
  let ink = 0;
  let total = 0;
  for (let row = 0; row < sampleHeight; row++) {
    const y = Math.min(height - 1, Math.floor(row * height / sampleHeight));
    let data: Uint8ClampedArray;
    try {
      data = context.getImageData(0, y, width, 1).data;
    } catch {
      return undefined;
    }
    for (let col = 0; col < sampleWidth; col++) {
      const x = Math.min(width - 1, Math.floor(col * width / sampleWidth));
      if (isInked(data, x * 4)) ink++;
      total++;
    }
  }
  return total ? Number((ink / total).toFixed(4)) : 0;
}

type ExportResultLike = string | Blob | { data?: string | Blob; url?: string; width?: number; height?: number };

async function blobToDataUrl(blob: Blob): Promise<string> {
  if (typeof FileReader !== "undefined") {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(reader.error ?? new Error("读取截图失败"));
      reader.readAsDataURL(blob);
    });
  }
  return URL.createObjectURL(blob);
}

async function resolveDataUrl(result: ExportResultLike): Promise<{ dataUrl: string; width?: number; height?: number } | undefined> {
  if (typeof result === "string") return { dataUrl: result };
  if (result && typeof result === "object" && !("size" in result)) {
    if (result.data !== undefined) {
      const inner = await resolveDataUrl(result.data);
      return inner ? { ...inner, width: inner.width ?? result.width, height: inner.height ?? result.height } : undefined;
    }
    if (typeof result.url === "string") return { dataUrl: result.url, width: result.width, height: result.height };
  }
  if (typeof Blob !== "undefined" && result instanceof Blob) return { dataUrl: await blobToDataUrl(result) };
  return undefined;
}

/** Capture the visible canvas viewport as PNG without sending base64 to the model. */
export async function captureCanvasScreenshot(editor: Editor): Promise<ScreenshotCapture | undefined> {
  const tree = editor.app?.tree as (typeof editor.app.tree & {
    export?: (format: string, options?: Record<string, unknown>) => Promise<ExportResultLike> | ExportResultLike;
  }) | undefined;
  if (!tree || typeof tree.export !== "function") return undefined;
  let inkRatio: number | undefined;
  const result = await tree.export("png", {
    screenshot: true,
    scale: 1,
    pixelRatio: resolveScreenshotPixelRatio(editor),
    fill: "#FFFFFF",
    onCanvas: (canvas: unknown) => { inkRatio = measureCanvasInk(canvas); },
  });
  const resolved = await resolveDataUrl(result);
  if (!resolved?.dataUrl) return undefined;
  const width = resolved.width ?? (result && typeof result === "object" ? result.width : undefined) ?? 0;
  const height = resolved.height ?? (result && typeof result === "object" ? result.height : undefined) ?? 0;
  return { dataUrl: resolved.dataUrl, width, height, inkRatio };
}

/** Run a screenshot + rendered-geometry self-check and return a compact report. */
export async function runScreenshotCheck(editor: Editor): Promise<{
  report: ScreenshotCheckResult;
  capture?: ScreenshotCapture;
}> {
  const { checked, issues } = checkRenderedCanvas(editor);
  let capture: ScreenshotCapture | undefined;
  try {
    capture = await captureCanvasScreenshot(editor);
  } catch {
    // Visual geometry checks still report issues when image export is unavailable.
  }
  if (capture?.inkRatio !== undefined && capture.inkRatio < 0.001) {
    issues.unshift({
      severity: "error",
      code: "blank_screenshot",
      ids: [],
      message: `截图几乎为空白（有效像素占比 ${(capture.inkRatio * 100).toFixed(2)}%）`,
      suggestion: "核对节点是否在可视区域内、是否被白色填充覆盖，或调用 zoom_fit 后复查。",
    });
  }
  const errorCount = issues.filter((issue) => issue.severity === "error").length;
  return {
    capture,
    report: {
      documentId: editor.document?.snapshot?.()?.id,
      checked,
      passed: issues.length === 0,
      errorCount,
      warningCount: issues.length - errorCount,
      issues: issues.slice(0, MAX_ISSUES),
      screenshot: capture
        ? { width: capture.width, height: capture.height, ...(capture.inkRatio !== undefined ? { inkRatio: capture.inkRatio } : {}) }
        : null,
    },
  };
}
