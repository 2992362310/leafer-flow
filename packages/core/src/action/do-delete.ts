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

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return "未知错误";
}

/** Resolve the current Leafer selection to stable document ids, dropping internal/runtime-only elements. */
export function getSelectedDocumentIds(editor: Editor): string[] {
  const list = (editor.app.editor.list ?? []) as IUI[];
  if (!list.length) return [];
  const index = editor.document.index;
  const knownIds = index
    ? new Set([...index.getNodeMap().keys(), ...index.getEdgeMap().keys()])
    : getDocumentIds(editor.document.snapshot());
  return Array.from(new Set(
    list
      .map((element) => editor.renderer.getId(element))
      .filter((id) => knownIds.has(id)),
  ));
}

/** Selection cleanup is best-effort: a stale Leafer selection must not turn a committed delete into a failure. */
export function tryClearEditorSelection(editor: Editor) {
  try {
    clearEditorSelection(editor);
  } catch (error) {
    console.error("清理删除后的选区失败", error);
  }
}

/**
 * Single canonical deletion entry for both keyboard/menu actions and commands.
 *
 * Every deletion follows the same order:
 * 1. Resolve stable document IDs before touching the runtime tree.
 * 2. Release Leafer selection, hover state and emphasis opacity while runtimes
 *    are still alive (EditBox / endpoint handles / hover stroker must never
 *    outlive their target).
 * 3. Commit the cascade removal to DocumentStore (the only mutation point).
 * 4. Clear any residual selection state and restore the selector.
 */
export function deleteDocumentElements(
  editor: Editor,
  ids?: readonly string[],
): { success: boolean; message: string; count: number } {
  try {
    const resolved = ids ? Array.from(new Set(ids.filter(Boolean))) : getSelectedDocumentIds(editor);
    if (!resolved.length) {
      tryClearEditorSelection(editor);
      return { success: false, message: "未选择元素", count: 0 };
    }

    tryClearEditorSelection(editor);
    editor.clearHoverState();
    const count = editor.documentCommands.remove(resolved);
    tryClearEditorSelection(editor);
    editor.clearHoverState();
    if (editor.app.editor?.config) editor.app.editor.config.selector = true;
    if (count === 0) {
      return { success: false, message: "未找到可删除元素", count: 0 };
    }

    return { success: true, message: `已删除 ${count} 个元素`, count };
  } catch (error) {
    console.error("执行删除操作时发生错误", error);
    tryClearEditorSelection(editor);
    return { success: false, message: `删除操作失败: ${describeError(error)}`, count: 0 };
  }
}

export function doDelete(editor: Editor): { success: boolean; message: string } {
  const { success, message } = deleteDocumentElements(editor);
  return { success, message };
}
