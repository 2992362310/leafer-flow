import type Editor from "../editor";

export type ViewAction = "fit" | "center" | "zoomIn" | "zoomOut" | "reset";

type TransformableTree = {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  animate?: (to: Record<string, number>, options?: Record<string, number>) => unknown;
};

const VIEW_TRANSITION_DURATION = 260;

type ViewAnimation = { stop?: () => void };

/**
 * Animate the view transition between the pre-zoom transform and the target
 * computed by `app.zoom`. Falls back to the instant jump when animation is
 * unavailable (tests, disposed trees).
 */
function animatedZoom(
  app: Editor["app"],
  target: Parameters<Editor["app"]["zoom"]>[0],
  options: Record<string, unknown>,
): void {
  const tree = app.tree as unknown as TransformableTree;
  const before = { x: tree.x, y: tree.y, scaleX: tree.scaleX, scaleY: tree.scaleY };
  app.zoom(target, options as never);
  const after = { x: tree.x, y: tree.y, scaleX: tree.scaleX, scaleY: tree.scaleY };
  const moved = (Object.keys(after) as Array<keyof typeof after>)
    .some((key) => !Object.is(before[key], after[key]));
  if (!moved || typeof tree.animate !== "function") return;
  tree.x = before.x;
  tree.y = before.y;
  tree.scaleX = before.scaleX;
  tree.scaleY = before.scaleY;
  try {
    const animation = tree.animate(
      { x: after.x, y: after.y, scaleX: after.scaleX, scaleY: after.scaleY },
      { duration: VIEW_TRANSITION_DURATION },
    ) as ViewAnimation | undefined;
    // A user interaction during the transition takes over immediately instead
    // of fighting the animation for up to its full duration.
    const cancel = () => {
      if (typeof animation?.stop === "function") animation.stop();
      window.removeEventListener("wheel", cancel);
      window.removeEventListener("pointerdown", cancel);
    };
    window.addEventListener("wheel", cancel, { passive: true });
    window.addEventListener("pointerdown", cancel);
    window.setTimeout(() => {
      window.removeEventListener("wheel", cancel);
      window.removeEventListener("pointerdown", cancel);
    }, VIEW_TRANSITION_DURATION + 80);
  } catch {
    tree.x = after.x;
    tree.y = after.y;
    tree.scaleX = after.scaleX;
    tree.scaleY = after.scaleY;
  }
}

export function doViewAction(
  editor: Editor,
  action: ViewAction,
): { success: boolean; message: string } {
  if (editor.app.tree.children.length === 0) {
    return { success: false, message: "画布为空，暂无可定位内容" };
  }

  if (action === "fit") {
    animatedZoom(editor.app, "fit", { padding: [96, 96, 96, 96] });
    return { success: true, message: "已适应全部内容" };
  }

  if (action === "center") {
    animatedZoom(editor.app, editor.app.tree.children, { padding: [96, 96, 96, 96], scroll: true });
    return { success: true, message: "已居中显示内容" };
  }

  if (action === "zoomIn") {
    editor.app.zoom("in");
    return { success: true, message: "已放大画布" };
  }

  if (action === "zoomOut") {
    editor.app.zoom("out");
    return { success: true, message: "已缩小画布" };
  }

  editor.app.zoom(1);
  return { success: true, message: "已恢复 100% 缩放" };
}

export function getZoomPercent(editor?: Editor): number {
  const scale = editor?.app.tree.scaleX || 1;
  return Math.round(scale * 100);
}
