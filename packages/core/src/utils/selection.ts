import type { App, IPointData, IUI } from "leafer";

/** Screen client coordinates -> Leafer page/document coordinates (zoom/pan/DPR aware). */
export function clientToPagePoint(app: App, clientX: number, clientY: number): IPointData {
  return app.tree.getPagePointByClient({ clientX, clientY });
}

/** Canvas world/viewport coordinates -> Leafer page/document coordinates. */
export function worldToPagePoint(app: App, point: IPointData): IPointData {
  return app.tree.getPagePoint(point);
}

/** Leafer page/document coordinates -> canvas world/viewport coordinates. */
export function pageToWorldPoint(app: App, point: IPointData): IPointData {
  return app.tree.getWorldPointByPage(point);
}

/** Tag of Leafer's internal multi-select helper injected into the zoom layer. */
export const INTERNAL_SIMULATE_TAG = "SimulateElement";

export function isInternalEditorElement(node: IUI): boolean {
  return node.tag === INTERNAL_SIMULATE_TAG
    || (node as IUI & { skipJSON?: boolean }).skipJSON === true;
}

/** Top-level document elements that are safe to select, hit test or transform. */
export function collectSelectableItems(items: IUI[]): IUI[] {
  return items.filter((item) => !isInternalEditorElement(item));
}
