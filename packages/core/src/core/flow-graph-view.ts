import { Group, Text, type IUI } from "leafer";
import { createFlowNodeShape, setFlowBoxSize, updateFlowNodeShape } from "./flow-node-shape";
import type { FlowGraphNode, FlowGraphNodeStyle } from "./flow-graph";
import { makeGroupSelectionAtomic } from "./group-selection";
import { WHITEBOARD } from "./whiteboard-palette";

const DEFAULT_NODE_STYLE: FlowGraphNodeStyle = {
  fill: WHITEBOARD.paper,
  stroke: WHITEBOARD.border,
  strokeWidth: WHITEBOARD.strokeWidth,
};

/** Create the Leafer view for a flow-node document value. */
export function createFlowGraphNode(node: FlowGraphNode): IUI {
  const style = node.style ?? DEFAULT_NODE_STYLE;
  const shape = createFlowNodeShape(node.kind, {
    fill: style.fill,
    stroke: style.stroke,
    strokeWidth: style.strokeWidth ?? WHITEBOARD.strokeWidth,
  });
  updateFlowNodeShape(shape, node.kind, node.width, node.height);

  const text = new Text({
    draggable: false,
    editable: true,
    text: node.text,
    fill: WHITEBOARD.ink,
    fontFamily: "Inter, 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif",
    fontSize: 13.5,
    fontWeight: "600",
    textAlign: "center",
    verticalAlign: "middle",
    x: 12,
    y: 10,
    width: Math.max(node.width - 24, 0),
    height: Math.max(node.height - 20, 0),
  });

  const group = new Group({ editable: true, x: node.x, y: node.y, name: node.text });
  group.add([shape, text]);
  makeGroupSelectionAtomic(group);
  setFlowBoxSize(group, node.width, node.height);
  return group;
}
