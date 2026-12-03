import { type IPointData, type IUI } from "leafer";
import type { IDrawOptions, IDrawResult } from "../types";
import { makeGroupSelectionAtomic } from "../core/group-selection";
import {
  SWIMLANE_DEFAULT_HEADER_SIZE,
  SWIMLANE_DEFAULT_LANES,
  Swimlane,
  createSwimlaneVisuals,
  layoutSwimlane,
} from "../core/swimlane-shape";
import { DrawBase } from "./draw-base";

/**
 * Swimlane tool: drag out a titled lane container. Lanes are generated visual
 * children of the group and redistribute on resize; lane titles are document
 * Text nodes so they survive persistence.
 */
export class DrawSwimlane extends DrawBase {
  private readonly stroke: string | undefined;

  constructor(options: IDrawOptions = {}) {
    super();
    this.stroke = options.stroke;
  }

  protected createElement(startPoint: IPointData): IUI {
    const group = new Swimlane({
      editable: true,
      x: startPoint.x,
      y: startPoint.y,
      width: 1,
      height: 1,
      name: "泳道",
      swimlaneDirection: "x",
      swimlaneHeaderSize: SWIMLANE_DEFAULT_HEADER_SIZE,
    });
    group.add(createSwimlaneVisuals({
      width: 1,
      height: 1,
      laneCount: SWIMLANE_DEFAULT_LANES,
      direction: "x",
      headerSize: SWIMLANE_DEFAULT_HEADER_SIZE,
      stroke: this.stroke,
    }));
    makeGroupSelectionAtomic(group);
    return group;
  }

  protected updateElement(element: IUI, endPoint: IPointData): void {
    this.points[1] = endPoint;
    const startPoint = this.points[0];
    if (!startPoint) return;

    const bounds = this.calculateBounds(startPoint, endPoint);
    const group = element as unknown as { x: number; y: number; width: number; height: number };
    group.x = bounds.x;
    group.y = bounds.y;
    group.width = Math.max(bounds.width, 120);
    group.height = Math.max(bounds.height, 90);
    layoutSwimlane(element);
  }

  protected getResult(): IDrawResult {
    return {
      action: "swimlane",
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
