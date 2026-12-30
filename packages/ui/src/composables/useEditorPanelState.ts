import { onUnmounted, ref, watch, type Ref } from "vue";
import { Text, type IUI } from "leafer";
import { Connector } from "@leafer-flow/core/core/connector";
import {
  CONNECTOR_ARROW_SHAPES,
  type ConnectorArrowShape,
  type ConnectorRouteType,
  type ConnectorSide,
  type ConnectorState,
} from "@leafer-flow/core/core/connector";
import type { Editor } from "@leafer-flow/core";
import { applyStylePreset } from "@leafer-flow/core/core/style-presets";
import type { StylePresetId } from "@leafer-flow/core/core/style-presets";
import { getConnectorLabelTarget } from "@leafer-flow/core/core/connector-labels";
import { WHITEBOARD } from "@leafer-flow/core/core/whiteboard-palette";
import { useSelectionInspector } from "./useSelectionInspector";

interface EditorPanelStateOptions {
  editor: Ref<Editor | undefined>;
}

export function useEditorPanelState(options: EditorPanelStateOptions) {
  const inspector = useSelectionInspector(options);

  const x = ref(0);
  const y = ref(0);
  const width = ref(0);
  const height = ref(0);
  const fill = ref<string>(WHITEBOARD.paper);
  const stroke = ref<string>(WHITEBOARD.inkMuted);
  const strokeWidth = ref<number>(WHITEBOARD.strokeWidth);
  const opacity = ref(1);
  const textContent = ref("");
  const fontSize = ref(14);
  const textColor = ref<string>(WHITEBOARD.ink);
  const fontWeight = ref("normal");
  const fontStyle = ref("normal");
  const textAlign = ref("center");
  const cornerRadius = ref(0);
  const lockAspectRatio = ref(false);
  const lineDashed = ref(false);
  const arrowMode = ref<"none" | "end" | "both">("end");
  const arrowShape = ref<ConnectorArrowShape>("arrow");
  const routeType = ref<ConnectorRouteType>("orthogonal");
  const lineCornerRadius = ref(10);
  const fromSide = ref<ConnectorSide | "auto">("auto");
  const toSide = ref<ConnectorSide | "auto">("auto");
  const connectorDescription = ref("");
  const connectorLabelText = ref("");
  const hasConnectorLabel = ref(false);

  watch(
    () => inspector.selectedElement.value,
    () => updateState(),
  );

  // 画布拖拽/命令改动几何不会改变 selectedElement 引用，订阅文档变更以刷新面板字段。
  // updateState 只把运行时状态读回 ref，不写回文档，因此不会形成回环。
  let unsubscribeDocument: (() => void) | undefined;
  watch(
    () => options.editor.value,
    (editor) => {
      unsubscribeDocument?.();
      unsubscribeDocument = undefined;
      if (editor) unsubscribeDocument = editor.document.subscribe(() => updateState());
    },
    { immediate: true },
  );
  onUnmounted(() => {
    unsubscribeDocument?.();
    unsubscribeDocument = undefined;
  });

  function updateState() {
    const el = inspector.selectedElement.value;
    if (!el) {
      x.value = 0;
      y.value = 0;
      width.value = 0;
      height.value = 0;
      fill.value = WHITEBOARD.paper;
      stroke.value = WHITEBOARD.inkMuted;
      strokeWidth.value = WHITEBOARD.strokeWidth;
      opacity.value = 1;
      textContent.value = "";
      fontSize.value = 14;
      textColor.value = WHITEBOARD.ink;
      fontWeight.value = "normal";
      fontStyle.value = "normal";
      textAlign.value = "center";
      cornerRadius.value = 0;
      lineDashed.value = false;
      arrowMode.value = "end";
      routeType.value = "orthogonal";
      lineCornerRadius.value = 10;
      fromSide.value = "auto";
      toSide.value = "auto";
      connectorDescription.value = "";
      connectorLabelText.value = "";
      hasConnectorLabel.value = false;
      return;
    }

    x.value = Math.round(el.x || 0);
    y.value = Math.round(el.y || 0);
    width.value = Math.round(el.width || 0);
    height.value = Math.round(el.height || 0);

    const shape = inspector.selectedShape.value;
    if (shape) {
      fill.value = toHex(shape.fill, fill.value);
      stroke.value = toHex(shape.stroke, stroke.value);
      strokeWidth.value =
        typeof shape.strokeWidth === "number" ? shape.strokeWidth : strokeWidth.value;
      opacity.value = typeof shape.opacity === "number" ? shape.opacity : 1;
      cornerRadius.value =
        typeof (shape as unknown as { cornerRadius?: number }).cornerRadius === "number"
          ? (shape as unknown as { cornerRadius: number }).cornerRadius
          : 0;
    }

    const text = inspector.selectedText.value;
    if (text) {
      textContent.value = String(text.text ?? "");
      fontSize.value = typeof text.fontSize === "number" ? text.fontSize : 14;
      textColor.value = toHex(text.fill, textColor.value);
      fontWeight.value = String(
        (text as unknown as { fontWeight?: string }).fontWeight ?? "normal",
      );
      fontStyle.value = String((text as unknown as { fontStyle?: string }).fontStyle ?? "normal");
      textAlign.value = String((text as unknown as { textAlign?: string }).textAlign ?? "center");
    }

    const connector = inspector.selectedConnector.value;
    if (connector) {
      const state = connector.getState() as ConnectorState;
      routeType.value = state.routeType || "orthogonal";
      lineCornerRadius.value = state.cornerRadius ?? 10;
      lineDashed.value = Array.isArray(state.dashPattern) && state.dashPattern.length > 0;
      fromSide.value = state.opt1?.side || "auto";
      toSide.value = state.opt2?.side || "auto";
      const editor = options.editor.value;
      const edge = editor ? editor.document.getEdge(editor.renderer.getId(connector)) : undefined;
      connectorDescription.value = String(edge?.data.customData ?? "");
      const rawShape = typeof state.endArrow === "string"
        ? state.endArrow
        : state.endArrow && typeof state.endArrow === "object" && "type" in state.endArrow
          ? String(state.endArrow.type)
          : "arrow";
      if (CONNECTOR_ARROW_SHAPES.some((candidate) => candidate === rawShape)) {
        arrowShape.value = rawShape as ConnectorArrowShape;
      }
      if (state.startArrow && state.endArrow) arrowMode.value = "both";
      else if (state.endArrow) arrowMode.value = "end";
      else arrowMode.value = "none";

      const label = findConnectorLabel(connector);
      hasConnectorLabel.value = !!label;
      connectorLabelText.value = label ? String(label.text ?? "") : "";
    } else {
      hasConnectorLabel.value = false;
      connectorLabelText.value = "";
    }
  }

  function handleStylePreset(presetId: StylePresetId) {
    if (!options.editor.value) return;
    applyStylePreset(options.editor.value, presetId);
    updateState();
  }

  function updateX(value: number) {
    x.value = value;
    updateSelected({ x: value });
  }

  function updateY(value: number) {
    y.value = value;
    updateSelected({ y: value });
  }

  function updateWidth(value: number) {
    width.value = Math.max(1, value);
    updateSelected({ width: width.value, height: height.value });
  }

  function updateHeight(value: number) {
    height.value = Math.max(1, value);
    updateSelected({ width: width.value, height: height.value });
  }

  function updateFill(value: string) {
    fill.value = value;
    updateSelected({ fill: value });
  }

  function updateStroke(value: string) {
    stroke.value = value;
    updateSelected({ stroke: value });
  }

  function updateStrokeWidth(value: number) {
    strokeWidth.value = value;
    updateSelected({ stroke_width: value });
  }

  function updateOpacity(value: number) {
    opacity.value = value;
    updateSelected({ opacity: value });
  }

  function updateText(value: string) {
    textContent.value = value;
    updateSelected({ text: value });
  }

  function updateFontSize(value: number) {
    fontSize.value = value;
    updateSelected({ font_size: value });
  }

  function updateTextColor(value: string) {
    textColor.value = value;
    updateSelected({ text_color: value });
  }

  function updateFontWeight(value: string) {
    fontWeight.value = value;
    updateSelected({ font_weight: value });
  }

  function updateFontStyle(value: string) {
    fontStyle.value = value;
    updateSelected({ font_style: value });
  }

  function updateTextAlign(value: string) {
    textAlign.value = value;
    updateSelected({ text_align: value });
  }

  function updateCornerRadius(value: number) {
    cornerRadius.value = value;
    updateSelected({ corner_radius: value });
  }

  function updateLockAspectRatio(value: boolean) {
    lockAspectRatio.value = value;
  }

  function updateLineDashed(value: boolean) {
    lineDashed.value = value;
    updateSelected({ dash_pattern: value ? [8, 6] : [] });
  }

  function updateArrowMode(value: "none" | "end" | "both") {
    arrowMode.value = value;
    updateSelected({
      start_arrow: value === "both" ? arrowShape.value : null,
      end_arrow: value === "end" || value === "both" ? arrowShape.value : null,
    });
  }

  function updateArrowShape(value: ConnectorArrowShape) {
    arrowShape.value = value;
    updateSelected({
      start_arrow: arrowMode.value === "both" ? value : null,
      end_arrow: arrowMode.value === "end" || arrowMode.value === "both" ? value : null,
    });
  }

  function updateRouteType(value: ConnectorRouteType) {
    routeType.value = value;
    updateSelected({ route_type: value });
  }

  function updateLineCornerRadius(value: number) {
    lineCornerRadius.value = value;
    updateSelected({ route_corner_radius: value });
  }

  function updateConnectorSide(which: "from" | "to", value: ConnectorSide | "auto") {
    if (which === "from") fromSide.value = value;
    else toSide.value = value;

    updateSelected({
      from_side: fromSide.value,
      to_side: toSide.value,
    });
  }

  function updateConnectorDescription(value: string) {
    connectorDescription.value = value;
    updateSelected({ connector_description: value });
  }

  function findConnectorLabel(connector: Connector): Text | null {
    const editor = options.editor.value;
    if (!editor) return null;
    const connectorId = connector.innerId;
    const children = editor.app.tree.children as IUI[];
    for (const child of children) {
      if (child instanceof Text && getConnectorLabelTarget(child) === connectorId) {
        return child;
      }
    }
    return null;
  }

  function updateConnectorLabelText(value: string) {
    connectorLabelText.value = value;
    const connector = inspector.selectedConnector.value;
    const editor = options.editor.value;
    if (!connector || !editor) return;
    const label = findConnectorLabel(connector);
    if (!label) return;
    const id = editor.renderer.getId(label);
    editor.documentCommands.updatePresentation([id], { text: value });
  }

  function applyTextPreset(value: string) {
    updateText(value);
  }

  function updateSelected(patch: Parameters<Editor["documentCommands"]["updatePresentation"]>[1]) {
    const editor = options.editor.value;
    if (!editor) return;

    const runtimePatch = {} as Record<string, unknown>;
    if (typeof patch.x === "number") runtimePatch.x = patch.x;
    if (typeof patch.y === "number") runtimePatch.y = patch.y;
    if (typeof patch.width === "number") runtimePatch.width = patch.width;
    if (typeof patch.height === "number") runtimePatch.height = patch.height;
    if (typeof patch.rotation === "number") runtimePatch.rotation = patch.rotation;
    if (typeof patch.fill === "string") runtimePatch.fill = patch.fill;
    if (typeof patch.stroke === "string") runtimePatch.stroke = patch.stroke;
    if (typeof patch.stroke_width === "number") runtimePatch.strokeWidth = patch.stroke_width;
    if (typeof patch.opacity === "number") runtimePatch.opacity = patch.opacity;
    if (typeof patch.corner_radius === "number") runtimePatch.cornerRadius = patch.corner_radius;

    const selectedElement = inspector.selectedElement.value;
    if (selectedElement) {
      if (typeof runtimePatch.width === "number") {
        selectedElement.width = runtimePatch.width;
        const children = (selectedElement as unknown as { children?: Array<{ width?: number }> }).children;
        if (children?.[0]) children[0].width = runtimePatch.width;
      }
      if (typeof runtimePatch.height === "number") {
        selectedElement.height = runtimePatch.height;
        const children = (selectedElement as unknown as { children?: Array<{ height?: number }> }).children;
        if (children?.[0]) children[0].height = runtimePatch.height;
      }
      if (typeof runtimePatch.x === "number") selectedElement.x = runtimePatch.x;
      if (typeof runtimePatch.y === "number") selectedElement.y = runtimePatch.y;
      if (typeof runtimePatch.rotation === "number") selectedElement.rotation = runtimePatch.rotation;
    }

    const shape = inspector.selectedShape.value;
    if (shape) {
      if (typeof runtimePatch.fill === "string") shape.fill = runtimePatch.fill;
      if (typeof runtimePatch.stroke === "string") shape.stroke = runtimePatch.stroke;
      if (typeof runtimePatch.strokeWidth === "number") shape.strokeWidth = runtimePatch.strokeWidth;
      if (typeof runtimePatch.opacity === "number") shape.opacity = runtimePatch.opacity;
      if (typeof runtimePatch.cornerRadius === "number") {
        (shape as unknown as { cornerRadius?: number }).cornerRadius = runtimePatch.cornerRadius;
      }
    }

    const ids = inspector.selectedElements.value.map((element) => editor.renderer.getId(element));
    if (ids.length) {
      editor.documentCommands.updatePresentations(
        Object.fromEntries(ids.map((id) => [id, patch])),
      );
      updateState();
    }
  }

  return {
    ...inspector,
    x,
    y,
    width,
    height,
    fill,
    stroke,
    strokeWidth,
    opacity,
    textContent,
    fontSize,
    textColor,
    fontWeight,
    fontStyle,
    textAlign,
    cornerRadius,
    lockAspectRatio,
    lineDashed,
    arrowMode,
    arrowShape,
    routeType,
    lineCornerRadius,
    fromSide,
    toSide,
    connectorDescription,
    connectorLabelText,
    hasConnectorLabel,
    handleStylePreset,
    updateX,
    updateY,
    updateWidth,
    updateHeight,
    updateFill,
    updateStroke,
    updateStrokeWidth,
    updateOpacity,
    updateText,
    updateFontSize,
    updateTextColor,
    updateFontWeight,
    updateFontStyle,
    updateTextAlign,
    updateCornerRadius,
    updateLockAspectRatio,
    updateLineDashed,
    updateArrowMode,
    updateArrowShape,
    updateRouteType,
    updateLineCornerRadius,
    updateConnectorSide,
    updateConnectorDescription,
    updateConnectorLabelText,
    applyTextPreset,
  };
}

export type EditorPanelState = ReturnType<typeof useEditorPanelState>;

function toHex(value: unknown, fallback: string) {
  if (typeof value !== "string") return fallback;
  if (/^#[0-9a-fA-F]{6}$/.test(value)) return value;
  if (/^#[0-9a-fA-F]{8}$/.test(value)) return value.slice(0, 7);
  return fallback;
}
