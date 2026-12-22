import type Editor from "../editor";
import type { DocumentEdge, JsonObject } from "../document/model";
import type { ElementStatePatch, LayerOrderAction, ElementPlacement, AlignAction } from "../document/element-operations";
import type { PresentationPatch } from "../document/commands";
import {
  clearEditorSelection,
  getDocumentEdgeIds,
  getDocumentIds,
  getDocumentNodeIds,
} from "./do-delete";

type DocumentIdScope = "any" | "node" | "edge";

function getKnownDocumentIds(editor: Editor, scope: DocumentIdScope): Set<string> {
  const document = editor.document.snapshot();
  if (scope === "node") return getDocumentNodeIds(document);
  if (scope === "edge") return getDocumentEdgeIds(document);
  return getDocumentIds(document);
}

/** Keep command boundaries from accepting stale, invented or wrong-type ids. */
function resolveDocumentIds(editor: Editor, ids: unknown, scope: DocumentIdScope = "any"): string[] {
  if (!Array.isArray(ids)) return [];
  const known = getKnownDocumentIds(editor, scope);
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && known.has(id)))];
}

function resolveDocumentId(editor: Editor, id: unknown, scope: DocumentIdScope): string | undefined {
  if (typeof id !== "string") return undefined;
  return getKnownDocumentIds(editor, scope).has(id) ? id : undefined;
}

function resolveDocumentPatches<T>(
  editor: Editor,
  patches: unknown,
  scope: DocumentIdScope,
): Record<string, T> {
  if (!patches || typeof patches !== "object" || Array.isArray(patches)) return {};
  const known = getKnownDocumentIds(editor, scope);
  return Object.fromEntries(
    Object.entries(patches).filter(([id]) => known.has(id)),
  ) as Record<string, T>;
}

function invalidIds(scope: DocumentIdScope = "any") {
  return {
    success: false,
    message: scope === "edge" ? "未找到有效连线" : "未找到有效文档元素",
  };
}

export function registerDocumentCommands(editor: Editor) {
  editor.commands.register<{ edgeId: string }>({
    id: "document.connector.label.add",
    label: "Add connector label",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Connector id is required");
      const edgeId = resolveDocumentId(editor, payload.edgeId, "edge");
      if (!edgeId) return invalidIds("edge");
      editor.documentCommands.addConnectorLabel(edgeId);
      return { success: true, message: "Connector label added" };
    },
  });
  editor.commands.register<{ edgeId: string; point: { x: number; y: number } }>({
    id: "document.connector.waypoint.add",
    label: "Add connector waypoint",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Waypoint payload is required");
      const edgeId = resolveDocumentId(editor, payload.edgeId, "edge");
      if (!edgeId) return invalidIds("edge");
      editor.documentCommands.addConnectorWaypoint(edgeId, payload.point);
      return { success: true, message: "Connector waypoint added" };
    },
  });
  editor.commands.register<{ edgeId: string }>({
    id: "document.connector.waypoints.remove",
    label: "Remove connector waypoints",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Connector id is required");
      const edgeId = resolveDocumentId(editor, payload.edgeId, "edge");
      if (!edgeId) return invalidIds("edge");
      const count = editor.documentCommands.removeConnectorWaypoints(edgeId);
      return { success: count > 0, message: `Removed ${count} waypoints` };
    },
  });
  editor.commands.register<{ ids: string[]; action: AlignAction }>({
    id: "document.elements.align",
    label: "Align document elements",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Alignment payload is required");
      const ids = resolveDocumentIds(editor, payload.ids);
      if (!ids.length) return invalidIds();
      const count = editor.documentCommands.alignElements(ids, payload.action);
      return { success: count > 0, message: `Aligned ${count} elements` };
    },
  });
  editor.commands.register<{ ids: string[]; patch: PresentationPatch }>({
    id: "document.presentation.update",
    label: "Update document presentation",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Presentation payload is required");
      const ids = resolveDocumentIds(editor, payload.ids);
      if (!ids.length) return invalidIds();
      const count = editor.documentCommands.updatePresentation(ids, payload.patch);
      // A zero count usually means values already match or the attribute does
      // not apply to the target type; that is a harmless no-op, not a failure.
      return {
        success: true,
        message: count > 0
          ? `Updated ${count} elements`
          : "No visible change (values may already match, or the attributes do not apply to the target type)",
      };
    },
  });
  editor.commands.register<{ patches: Record<string, PresentationPatch> }>({
    id: "document.presentations.update",
    label: "Update document presentations",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Presentation patches are required");
      const patches = resolveDocumentPatches<PresentationPatch>(editor, payload.patches, "any");
      if (!Object.keys(patches).length) return invalidIds();
      const count = editor.documentCommands.updatePresentations(patches);
      return { success: count > 0, message: `Updated ${count} presentations` };
    },
  });
  editor.commands.register<{ ids: string[] }>({
    id: "document.elements.group",
    label: "Group document elements",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Group selection is required");
      const ids = resolveDocumentIds(editor, payload.ids, "node");
      if (!ids.length) return invalidIds("node");
      const result = editor.documentCommands.groupElements(ids);
      return { success: true, message: `Grouped ${result.count} elements` };
    },
  });
  editor.commands.register<{ ids: string[] }>({
    id: "document.elements.ungroup",
    label: "Ungroup document elements",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Group selection is required");
      const ids = resolveDocumentIds(editor, payload.ids, "node");
      if (!ids.length) return invalidIds("node");
      const result = editor.documentCommands.ungroupElements(ids);
      return { success: true, message: `Ungrouped ${result.count} elements` };
    },
  });
  editor.commands.register<{ ids: string[] }>({
    id: "document.clipboard.copy",
    label: "Copy document elements",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Clipboard selection is required");
      const ids = resolveDocumentIds(editor, payload.ids);
      if (!ids.length) return invalidIds();
      const count = editor.documentCommands.copyElements(ids);
      return { success: true, message: `Copied ${count} elements` };
    },
  });
  editor.commands.register<{ ids: string[] }>({
    id: "document.clipboard.cut",
    label: "Cut document elements",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Clipboard selection is required");
      const ids = resolveDocumentIds(editor, payload.ids);
      if (!ids.length) return invalidIds();
      const count = editor.documentCommands.cutElements(ids);
      return { success: true, message: `Cut ${count} elements` };
    },
  });
  editor.commands.register({
    id: "document.clipboard.paste",
    label: "Paste document elements",
    run: () => {
      const ids = editor.documentCommands.pasteElements();
      return { success: ids.length > 0, message: `Pasted ${ids.length} elements` };
    },
  });
  editor.commands.register<{ ids: string[] }>({
    id: "document.clipboard.duplicate",
    label: "Duplicate document elements",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Clipboard selection is required");
      const ids = resolveDocumentIds(editor, payload.ids);
      if (!ids.length) return invalidIds();
      const duplicated = editor.documentCommands.duplicateElements(ids);
      return { success: duplicated.length > 0, message: `Duplicated ${duplicated.length} elements` };
    },
  });
  editor.commands.register<{ id: string; targetId: string; placement: ElementPlacement }>({
    id: "document.elements.place",
    label: "Place document element",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Placement payload is required");
      const id = resolveDocumentId(editor, payload.id, "any");
      const targetId = resolveDocumentId(editor, payload.targetId, "node");
      if (!id || !targetId) return invalidIds();
      editor.documentCommands.placeElement(id, targetId, payload.placement);
      return { success: true, message: "Element placed" };
    },
  });
  editor.commands.register<{ ids: string[]; dx: number; dy: number }>({
    id: "document.elements.move",
    label: "Move document elements",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Movement payload is required");
      const ids = resolveDocumentIds(editor, payload.ids);
      if (!ids.length) return invalidIds();
      const count = editor.documentCommands.moveElements(ids, payload.dx, payload.dy);
      return { success: count > 0, message: `Moved ${count} elements` };
    },
  });
  editor.commands.register<{ ids: string[]; patch: ElementStatePatch }>({
    id: "document.elements.state",
    label: "Set document element state",
    run: (_editor, payload) => {
      if (!payload) throw new Error("State payload is required");
      const ids = resolveDocumentIds(editor, payload.ids);
      if (!ids.length) return invalidIds();
      const count = editor.documentCommands.setElementState(ids, payload.patch);
      return { success: true, message: `Updated ${count} elements` };
    },
  });
  editor.commands.register<{ ids: string[]; action: LayerOrderAction }>({
    id: "document.elements.reorder",
    label: "Reorder document elements",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Layer order payload is required");
      const ids = resolveDocumentIds(editor, payload.ids);
      if (!ids.length) return invalidIds();
      const count = editor.documentCommands.reorderElements(ids, payload.action);
      return { success: count > 0, message: `Reordered ${count} elements` };
    },
  });
  editor.commands.register({
    id: "document.resources.prune",
    label: "Remove unused document resources",
    run: () => {
      const count = editor.resources.pruneUnused();
      return { success: true, message: `Removed ${count} unused resources` };
    },
  });
  editor.commands.register<{ type: string; data: JsonObject; parentId?: string }>({
    id: "document.node.create",
    label: "Create document node",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Node payload is required");
      const parentId = payload.parentId === undefined
        ? undefined
        : resolveDocumentId(editor, payload.parentId, "node");
      if (payload.parentId !== undefined && !parentId) return invalidIds("node");
      editor.documentCommands.createNode(payload.type, payload.data, parentId);
      return { success: true, message: "Node created" };
    },
  });
  editor.commands.register<{ id: string; patch: JsonObject }>({
    id: "document.node.update",
    label: "Update document node",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Node payload is required");
      const id = resolveDocumentId(editor, payload.id, "node");
      if (!id) return invalidIds("node");
      editor.documentCommands.updateNode(id, payload.patch);
      return { success: true, message: "Node updated" };
    },
  });
  editor.commands.register<{ patches: Record<string, JsonObject> }>({
    id: "document.nodes.update",
    label: "Update document nodes",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Node patches are required");
      const patches = resolveDocumentPatches<JsonObject>(editor, payload.patches, "node");
      if (!Object.keys(patches).length) return invalidIds("node");
      const count = editor.documentCommands.updateNodes(patches);
      return { success: true, message: `Updated ${count} nodes` };
    },
  });
  editor.commands.register<DocumentEdge>({
    id: "document.edge.create",
    label: "Create document edge",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Edge payload is required");
      for (const endpoint of [payload.from, payload.to]) {
        if ("nodeId" in endpoint && !resolveDocumentId(editor, endpoint.nodeId, "node")) {
          return invalidIds("node");
        }
      }
      editor.documentCommands.insertEdge(payload);
      return { success: true, message: "Edge created" };
    },
  });
  editor.commands.register<{ ids: string[] }>({
    id: "document.elements.delete",
    label: "Delete document elements",
    run: (_editor, payload) => {
      if (!payload || !Array.isArray(payload.ids) || !payload.ids.length) {
        return { success: false, message: "元素 ID 列表无效" };
      }
      const ids = resolveDocumentIds(editor, payload.ids);
      if (!ids.length) {
        clearEditorSelection(editor);
        return { success: false, message: "未找到可删除元素" };
      }
      const count = editor.documentCommands.remove(ids);
      clearEditorSelection(editor);
      return {
        success: count > 0,
        message: count > 0 ? `Deleted ${count} elements` : "未找到可删除元素",
      };
    },
  });
  editor.commands.register<{ ids: string[] }>({
    id: "document.connectors.resetPorts",
    label: "Recalculate connector ports",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Connector ids are required");
      const ids = resolveDocumentIds(editor, payload.ids, "edge");
      if (!ids.length) return invalidIds("edge");
      const count = editor.documentCommands.resetConnectorPorts(ids);
      return {
        success: count > 0,
        message: count > 0 ? `已重算 ${count} 条连线的端点` : "未找到可重算的连线",
      };
    },
  });
  editor.commands.register({
    id: "document.clear",
    label: "Clear document",
    run: () => {
      editor.documentCommands.clear();
      return { success: true, message: "Document cleared" };
    },
  });
  editor.commands.register<JsonObject>({
    id: "document.settings.update",
    label: "Update document settings",
    run: (_editor, payload) => {
      if (!payload) throw new Error("Settings payload is required");
      editor.documentCommands.updateSettings(payload);
      return { success: true, message: "Settings updated" };
    },
  });
}
