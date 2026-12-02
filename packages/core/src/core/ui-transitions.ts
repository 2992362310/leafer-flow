import type { IUI } from "leafer";

type AnimatableUI = IUI & {
    opacity?: number;
    animate?: (to: JsonObject, options?: JsonObject) => unknown;
};

type JsonObject = Record<string, unknown>;

/**
 * Fade an element in after it appears on the canvas. Uses the built-in leafer
 * animate (color/number value interpolation is provided by @leafer-in/transition).
 * Falls back to a no-op when animation is unavailable (tests, disposed trees).
 */
export function fadeInUI(element: IUI, duration = 200): void {
    const ui = element as AnimatableUI;
    if (!ui || typeof ui.animate !== "function" || typeof ui.opacity !== "number") return;
    ui.opacity = 0;
    try {
        ui.animate({ opacity: 1 }, { duration });
    } catch {
        ui.opacity = 1;
    }
}
