import type { IUI } from "leafer";
import type Editor from "../editor";
import type { DocumentNode, EditorDocument } from "../document/model";

function collectNodeIds(nodes: DocumentNode[] | undefined, ids: Set<string>) {
  for (const node of nodes ?? []) {
    ids.add(node.id);
    collectNodeIds(node.children, ids);
  }
}

export function getDocumentNodeIds(document: EditorDocument): Set<string> {
  const ids = new Set<string>();
  collectNodeIds(document.nodes, ids);
  return ids;
}

export function getDocumentEdgeIds(document: EditorDocument): Set<string> {
  return new Set(document.edges.map((edge) => edge.id));
}

export function getDocumentIds(document: EditorDocument): Set<string> {
  const ids = getDocumentNodeIds(document);
  for (const id of getDocumentEdgeIds(document)) ids.add(id);
  return ids;
}

export function clearEditorSelection(editor: Editor) {
  const selection = editor.app.editor as typeof editor.app.editor & {
    cancel?: () => void;
    select?: (target: IUI[]) => void;
  };
  if (typeof selection.cancel === "function") selection.cancel();
  else if (typeof selection.select === "function") selection.select([]);
  else selection.target = undefined;
}

export function doDelete(editor: Editor): { success: boolean; message: string } {
  try {
    const list = (editor.app.editor.list ?? []) as IUI[];
    if (!list.length) {
      return {
        success: false,
        message: "未选择元素",
      };
    }

    // `renderer.getId()` creates a fresh id for unknown runtime elements, so
    // only ids that exist in the document may be passed to the delete command.
    const knownIds = getDocumentIds(editor.document.snapshot());
    const ids = Array.from(new Set(
      list
        .map((element) => editor.renderer.getId(element))
        .filter((id) => knownIds.has(id)),
    ));
    if (!ids.length) {
      clearEditorSelection(editor);
      return {
        success: false,
        message: "未选择元素",
      };
    }

    const count = editor.documentCommands.remove(ids);
    clearEditorSelection(editor);
    if (count === 0) {
      return {
        success: false,
        message: "未选择元素",
      };
    }

    return {
      success: true,
      message: `已删除 ${count} 个元素`,
    };
  } catch (error) {
    console.error("执行删除操作时发生错误", error);
    return {
      success: false,
      message: "删除操作失败",
    };
  }
}
