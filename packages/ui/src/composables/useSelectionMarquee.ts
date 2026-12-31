import { ref, type Ref } from "vue";
import type { IUI } from "leafer";
import type { Editor } from "@leafer-flow/core";
import { TOOL_NAME } from "@leafer-flow/core/constants";
import { clientToPagePoint, collectSelectableItems } from "@leafer-flow/core/utils/selection";

const MARQUEE_MIN_SIZE = 6;

type MarqueeLogLevel = "info" | "success" | "warning" | "error";

interface MarqueeState {
  active: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type SelectionMarqueeState = MarqueeState;

interface UseSelectionMarqueeOptions {
  editor: Ref<Editor | undefined>;
  selectedTool: Ref<string | undefined>;
  marquee?: Ref<MarqueeState>;
  addCleanup: (cleanup: () => void) => void;
  onLog?: (message: string, level: MarqueeLogLevel) => void;
}

export function useSelectionMarquee({
  editor,
  selectedTool,
  marquee: externalMarquee,
  addCleanup,
  onLog,
}: UseSelectionMarqueeOptions) {
  const marquee = externalMarquee ?? ref<MarqueeState>({ active: false, x: 0, y: 0, width: 0, height: 0 });
  let marqueeStart: CanvasPoint = { x: 0, y: 0, clientX: 0, clientY: 0 };
  let marqueeDragging = false;
  let spaceHeld = false;

  function bind(currentEditor: Editor) {
    const container = currentEditor.app.view as HTMLElement;
    if (!container) return;

    const onDown = (evt: PointerEvent) => handleMarqueeDown(evt, container);
    const onMove = (evt: PointerEvent) => handleMarqueeMove(evt, container);
    const onUp = (evt: PointerEvent) => handleMarqueeUp(evt, container);
    const onKeyDown = (evt: KeyboardEvent) => {
      if (evt.code === "Space") spaceHeld = true;
    };
    const onKeyUp = (evt: KeyboardEvent) => {
      if (evt.code === "Space") spaceHeld = false;
    };
    const onBlur = () => {
      spaceHeld = false;
    };

    container.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    addCleanup(() => {
      container.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    });
  }

  interface CanvasPoint {
    x: number;
    y: number;
    clientX: number;
    clientY: number;
  }

  function getCanvasPoint(evt: PointerEvent, container: HTMLElement): CanvasPoint {
    const rect = container.getBoundingClientRect();
    return {
      x: evt.clientX - rect.left,
      y: evt.clientY - rect.top,
      clientX: evt.clientX,
      clientY: evt.clientY,
    };
  }

  function handleMarqueeDown(evt: PointerEvent, container: HTMLElement) {
    const currentEditor = editor.value;
    if (!currentEditor || evt.button !== 0) return;
    // Space+drag pans the viewport; the marquee must not steal that gesture.
    const interaction = currentEditor.app.interaction as { isHoldSpaceKey?: boolean } | undefined;
    if (spaceHeld || interaction?.isHoldSpaceKey) return;
    if (selectedTool.value && selectedTool.value !== TOOL_NAME.SELECT) return;
    if (evt.target !== container) return;

    const point = getCanvasPoint(evt, container);
    if (isPointOnSelectableItem(point, currentEditor)) return;

    marqueeStart = point;
    marqueeDragging = true;
    marquee.value = { active: true, x: point.x, y: point.y, width: 0, height: 0 };
  }

  function handleMarqueeMove(evt: PointerEvent, container: HTMLElement) {
    if (!marqueeDragging) return;
    const point = getCanvasPoint(evt, container);
    const x = Math.min(marqueeStart.x, point.x);
    const y = Math.min(marqueeStart.y, point.y);
    const width = Math.abs(point.x - marqueeStart.x);
    const height = Math.abs(point.y - marqueeStart.y);
    marquee.value = { active: true, x, y, width, height };
  }

  function handleMarqueeUp(evt: PointerEvent, container: HTMLElement) {
    if (!marqueeDragging || !editor.value) return;
    marqueeDragging = false;

    const point = getCanvasPoint(evt, container);
    const width = Math.abs(point.x - marqueeStart.x);
    const height = Math.abs(point.y - marqueeStart.y);
    marquee.value.active = false;

    if (width < MARQUEE_MIN_SIZE && height < MARQUEE_MIN_SIZE) return;
    // The visual overlay uses viewport pixels; hit testing uses page/document space.
    selectWithinBounds(viewportRectToPageBounds(editor.value, marqueeStart, point), editor.value);
  }

  function toPagePoint(currentEditor: Editor, point: CanvasPoint) {
    return clientToPagePoint(currentEditor.app, point.clientX, point.clientY);
  }

  function viewportRectToPageBounds(
    currentEditor: Editor,
    start: CanvasPoint,
    end: CanvasPoint,
  ) {
    const from = toPagePoint(currentEditor, start);
    const to = toPagePoint(currentEditor, end);
    return {
      x: Math.min(from.x, to.x),
      y: Math.min(from.y, to.y),
      width: Math.abs(to.x - from.x),
      height: Math.abs(to.y - from.y),
    };
  }

  /** Connectors span across nodes; their bounding boxes must not block box selection. */
  function isConnectorItem(item: IUI, currentEditor: Editor) {
    const id = currentEditor.renderer?.getId?.(item);
    return Boolean(id && currentEditor.document?.index?.getEdge?.(id));
  }

  function marqueeItems(currentEditor: Editor) {
    return collectSelectableItems((currentEditor.app.tree.children || []) as IUI[])
      .filter((item) => !isConnectorItem(item, currentEditor));
  }

  function isPointOnSelectableItem(point: CanvasPoint, currentEditor: Editor) {
    const pagePoint = toPagePoint(currentEditor, point);
    return marqueeItems(currentEditor).some((item) => {
      const box = item.getBounds("box", "page");
      return (
        pagePoint.x >= box.x &&
        pagePoint.x <= box.x + box.width &&
        pagePoint.y >= box.y &&
        pagePoint.y <= box.y + box.height
      );
    });
  }

  function selectWithinBounds(
    bounds: { x: number; y: number; width: number; height: number },
    currentEditor: Editor,
  ) {
    const items = marqueeItems(currentEditor);
    const selected = items.filter((item) => {
      const box = item.getBounds("box", "page");
      return (
        box.x < bounds.x + bounds.width &&
        box.x + box.width > bounds.x &&
        box.y < bounds.y + bounds.height &&
        box.y + box.height > bounds.y
      );
    });

    if (!selected.length) return;
    currentEditor.app.editor.select(selected);
    onLog?.(`框选 ${selected.length} 个元素`, "info");
  }

  return { marquee, bind };
}
