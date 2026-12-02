import { Group, Path, Text, type IPointData, type IUI } from "leafer";
import type { IDrawOptions, IDrawResult } from "../types";
import { DrawBase } from "./draw-base";

export interface CurvedTextOptions extends IDrawOptions {
  text?: string;
  /** -1 (bows down) .. 1 (bows up), 0 = straight baseline. */
  curvature?: number;
}

/** Quadratic arc spanning the element box; sign of curvature flips the bow. */
function buildArcPath(width: number, height: number, curvature: number): string {
  const w = Math.max(width, 24);
  const h = Math.max(height, 16);
  const baseline = h * 0.62;
  const bow = curvature * h * 0.55;
  return `M 6 ${baseline} Q ${w / 2} ${baseline - 2 * bow} ${w - 6} ${baseline}`;
}

/**
 * Motion text: characters are laid out along a hidden sibling arc path
 * (@leafer-in/motion-text). Persists as a generic Group whose children keep
 * their `motionPath` / `motionText` attributes.
 */
export class DrawCurvedText extends DrawBase {
  private options: CurvedTextOptions;

  constructor(options?: CurvedTextOptions) {
    super();
    this.options = {
      fill: "#1f2937",
      opacity: 1,
      text: "弧形文字",
      curvature: 0.6,
      ...options,
    };
  }

  protected createElement(startPoint: IPointData): IUI {
    const path = new Path({
      draggable: false,
      editable: false,
      hittable: false,
      width: 1,
      height: 1,
      motionPath: true,
    });
    const text = new Text({
      draggable: false,
      editable: true,
      text: this.options.text,
      fill: this.options.fill,
      fontSize: 20,
      fontWeight: "bold",
      motionText: true,
      x: 0,
      y: 0,
    });
    const group = new Group({
      editable: true,
      x: startPoint.x,
      y: startPoint.y,
      width: 1,
      height: 1,
      name: "弧形文字",
    });
    group.add([path, text]);
    return group;
  }

  protected updateElement(element: IUI, endPoint: IPointData) {
    this.points[1] = endPoint;
    const startPoint = this.points[0];
    if (!startPoint) return;

    const bounds = this.calculateBounds(startPoint, endPoint);
    const group = element as Group;
    group.x = bounds.x;
    group.y = bounds.y;
    group.width = Math.max(bounds.width, 40);
    group.height = Math.max(bounds.height, 20);

    const children = group.children;
    if (!children || children.length < 2) return;

    const width = Math.max(bounds.width, 40);
    const height = Math.max(bounds.height, 20);
    const path = children[0] as Path;
    path.width = width;
    path.height = height;
    path.path = buildArcPath(width, height, this.options.curvature ?? 0.6);

    const text = children[1] as Text;
    text.fontSize = Math.round(Math.min(Math.max(height * 0.45, 12), 48));
  }

  protected getResult(): IDrawResult {
    return {
      action: "curved_text",
      element: this.element,
    };
  }

  private calculateBounds(startPoint: IPointData, endPoint: IPointData) {
    return {
      x: Math.min(startPoint.x, endPoint.x),
      y: Math.min(startPoint.y, endPoint.y),
      width: Math.abs(endPoint.x - startPoint.x),
      height: Math.abs(endPoint.y - startPoint.y),
    };
  }
}
