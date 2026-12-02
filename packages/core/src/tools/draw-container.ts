import { type IPointData, type IUI } from "leafer";
import { Flow } from "@leafer-in/flow";
import type { IDrawOptions, IDrawResult } from "../types";
import { DrawBase } from "./draw-base";

export interface ContainerOptions extends IDrawOptions {
  flow?: "x" | "y";
  gap?: number;
  padding?: number;
}

/**
 * Auto-layout container backed by the leafer Flow element: children dropped
 * inside are arranged automatically (direction/gap configurable per node).
 */
export class DrawContainer extends DrawBase {
  private options: ContainerOptions;

  constructor(options?: ContainerOptions) {
    super();
    this.options = {
      fill: "#f8fafcdd",
      stroke: "#94a3b8",
      strokeWidth: 1.5,
      opacity: 1,
      cornerRadius: 12,
      flow: "y",
      gap: 12,
      padding: 16,
      ...options,
    };
  }

  protected createElement(startPoint: IPointData): IUI {
    return new Flow({
      editable: true,
      x: startPoint.x,
      y: startPoint.y,
      width: 1,
      height: 1,
      name: "容器",
      fill: this.options.fill,
      stroke: this.options.stroke,
      strokeWidth: this.options.strokeWidth,
      cornerRadius: this.options.cornerRadius,
      opacity: this.options.opacity,
      flow: this.options.flow,
      gap: this.options.gap,
      padding: this.options.padding,
    });
  }

  protected updateElement(element: IUI, endPoint: IPointData) {
    this.points[1] = endPoint;
    const startPoint = this.points[0];
    if (!startPoint) return;

    const bounds = this.calculateBounds(startPoint, endPoint);
    const container = element as IUI & { x: number; y: number; width: number; height: number };
    container.x = bounds.x;
    container.y = bounds.y;
    container.width = Math.max(bounds.width, 8);
    container.height = Math.max(bounds.height, 8);
  }

  protected getResult(): IDrawResult {
    return {
      action: "container",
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
