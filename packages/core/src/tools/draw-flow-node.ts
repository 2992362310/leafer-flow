import { Group, Text, type IPointData, type IUI } from "leafer";
import type { IDrawOptions, IDrawResult } from "../types";
import { makeGroupSelectionAtomic } from "../core/group-selection";
import { createFlowNodeShape, setFlowBoxSize, updateFlowNodeShape, type FlowNodeKind } from "../core/flow-node-shape";
import { DrawBase } from "./draw-base";
import { WHITEBOARD } from "../core/whiteboard-palette";

export type { FlowNodeKind };

interface FlowNodeOptions extends IDrawOptions {
  kind: FlowNodeKind;
  label: string;
}

export class DrawFlowNode extends DrawBase {
  private options: FlowNodeOptions;

  constructor(options: FlowNodeOptions) {
    super();
    this.options = {
      fill: WHITEBOARD.paper,
      stroke: WHITEBOARD.border,
      strokeWidth: WHITEBOARD.strokeWidth,
      opacity: 1,
      ...options,
    };
  }

  protected createElement(startPoint: IPointData): IUI {
    const shape = createFlowNodeShape(this.options.kind, {
      fill: this.options.fill,
      stroke: this.options.stroke,
      strokeWidth: this.options.strokeWidth,
      opacity: this.options.opacity,
      cornerRadius: this.options.cornerRadius,
    });
    // Size shape before parenting — Group({ children }) with empty geometry trips Layouter.
    updateFlowNodeShape(shape, this.options.kind, 1, 1);

    const text = new Text({
      draggable: false,
      editable: true,
      text: this.options.label,
      fill: WHITEBOARD.ink,
      fontSize: 13.5,
      fontWeight: "600",
      textAlign: "center",
      verticalAlign: "middle",
      x: 12,
      y: 10,
      width: 1,
      height: 1,
    });

    const group = new Group({
      editable: true,
      x: startPoint.x,
      y: startPoint.y,
      name: this.options.label,
    });
    group.add([shape, text]);
    makeGroupSelectionAtomic(group);
    return group;
  }

  protected updateElement(element: IUI, endPoint: IPointData): void {
    this.points[1] = endPoint;
    const startPoint = this.points[0];
    if (!startPoint) return;

    const group = element as Group;
    const bounds = this.calculateBounds(startPoint, endPoint);
    group.x = bounds.x;
    group.y = bounds.y;
    setFlowBoxSize(group, bounds.width, bounds.height);

    const children = group.children;
    if (!children || children.length < 2) return;

    updateFlowNodeShape(children[0] as IUI, this.options.kind, bounds.width, bounds.height);

    const text = children[1] as Text;
    text.x = 12;
    text.y = 10;
    text.width = Math.max(bounds.width - 24, 0);
    text.height = Math.max(bounds.height - 20, 0);
    text.visible = bounds.width > 52 && bounds.height > 34;
  }

  protected applyDefaultSizeOnClick(): boolean {
    return true;
  }

  protected getResult(): IDrawResult {
    return {
      action: this.options.kind,
      element: this.element,
    };
  }

  private calculateBounds(startPoint: IPointData, endPoint: IPointData) {
    const rawWidth = Math.abs(endPoint.x - startPoint.x);
    const rawHeight = Math.abs(endPoint.y - startPoint.y);
    const isClick = rawWidth < 1 && rawHeight < 1;
    return {
      x: Math.min(startPoint.x, endPoint.x),
      y: Math.min(startPoint.y, endPoint.y),
      width: isClick ? 120 : rawWidth,
      height: isClick ? 72 : rawHeight,
    };
  }
}
