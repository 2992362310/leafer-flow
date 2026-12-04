import { Group, Text, UICreator, type IPointData, type IUI } from "leafer";
import type { IDrawOptions, IDrawResult } from "../types";
import { DrawBase } from "./draw-base";

export const CURVED_TEXT_DOCUMENT_TYPE = "CurvedText";
export const CURVED_TEXT_ROLE_ATTR = "curvedTextRole";
export const CURVED_TEXT_TEXT_ATTR = "curvedText";
export const CURVED_TEXT_CURVATURE_ATTR = "curvedTextCurvature";
export const CURVED_TEXT_FONT_SIZE_ATTR = "curvedTextFontSize";
export const CURVED_TEXT_FILL_ATTR = "curvedTextFill";
export const CURVED_TEXT_FONT_WEIGHT_ATTR = "curvedTextFontWeight";
export const CURVED_TEXT_LETTER_SPACING_ATTR = "curvedTextLetterSpacing";

export interface CurvedTextOptions extends IDrawOptions {
  text?: string;
  curvature?: number;
  fontSize?: number;
  letterSpacing?: number;
}

export class CurvedText extends Group { }

Object.defineProperty(CurvedText.prototype, "__tag", {
  get: () => CURVED_TEXT_DOCUMENT_TYPE,
  configurable: true,
});
const curvedTextRegistrationKey = "__leaferFlowRegisteredCurvedText";
const registry = globalThis as typeof globalThis & Record<string, unknown>;
if (!registry[curvedTextRegistrationKey]) {
  UICreator.register(CurvedText);
  registry[curvedTextRegistrationKey] = true;
}

function finiteNumber(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function getCurvedTextData(group: IUI) {
  const attrs = group as unknown as Record<string, unknown>;
  return {
    text: typeof attrs[CURVED_TEXT_TEXT_ATTR] === "string"
      ? String(attrs[CURVED_TEXT_TEXT_ATTR])
      : "弧形文字",
    curvature: Math.min(1, Math.max(-1, finiteNumber(attrs[CURVED_TEXT_CURVATURE_ATTR], 0.6))),
    fontSize: Math.min(72, Math.max(8, finiteNumber(attrs[CURVED_TEXT_FONT_SIZE_ATTR], 20))),
    fill: typeof attrs[CURVED_TEXT_FILL_ATTR] === "string"
      ? String(attrs[CURVED_TEXT_FILL_ATTR])
      : "#1f2937",
    fontWeight: typeof attrs[CURVED_TEXT_FONT_WEIGHT_ATTR] === "string"
      ? String(attrs[CURVED_TEXT_FONT_WEIGHT_ATTR])
      : "bold",
    letterSpacing: Math.min(24, Math.max(-4, finiteNumber(attrs[CURVED_TEXT_LETTER_SPACING_ATTR], 0))),
  };
}

function clearVisualChars(group: IUI) {
  const children = (group as unknown as { children?: IUI[] }).children ?? [];
  for (const child of [...children]) {
    if ((child as unknown as Record<string, unknown>)[CURVED_TEXT_ROLE_ATTR] === "char") {
      child.remove();
    }
  }
}

/** Lay real Text nodes along a quadratic Bezier. No motion-plugin state is used. */
export function layoutCurvedText(group: IUI) {
  const width = Math.max(finiteNumber((group as unknown as { width?: number }).width, 40), 40);
  const height = Math.max(finiteNumber((group as unknown as { height?: number }).height, 20), 20);
  const data = getCurvedTextData(group);
  const text = Array.from(data.text);

  clearVisualChars(group);
  if (text.length === 0) return;

  const charWidths = text.map((char) => {
    if (/\s/.test(char)) return data.fontSize * 0.42;
    if (char.codePointAt(0)! > 127) return data.fontSize * 0.92;
    return data.fontSize * 0.58;
  });
  const charAdvance = charWidths.map((charWidth) => charWidth + data.letterSpacing);
  const totalWidth = charAdvance.reduce((sum, advance) => sum + advance, 0);
  const scale = width >= totalWidth + 12 ? 1 : (width - 12) / Math.max(totalWidth, 1);

  let cursor = -totalWidth / 2;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const advance = charAdvance[index] * scale;
    cursor += advance / 2;
    const t = totalWidth > 0
      ? Math.min(1, Math.max(0, (cursor + totalWidth / 2) / Math.max(totalWidth, 1)))
      : 0.5;

    const x = 6 + t * Math.max(width - 12, 24);
    const baseline = height * 0.68;
    const bow = data.curvature * height * 0.48;
    const y = baseline - 2 * bow * t * (1 - t);

    const nextT = Math.min(1, t + 0.01);
    const prevT = Math.max(0, t - 0.01);
    const nextX = 6 + nextT * Math.max(width - 12, 24);
    const prevX = 6 + prevT * Math.max(width - 12, 24);
    const nextY = height * 0.68 - 2 * bow * nextT * (1 - nextT);
    const prevY = height * 0.68 - 2 * bow * prevT * (1 - prevT);
    const angle = Math.atan2(nextY - prevY, nextX - prevX) * 180 / Math.PI;

    const charNode = new Text({
      [CURVED_TEXT_ROLE_ATTR]: "char",
      draggable: true,
      editable: false,
      hittable: true,
      text: char,
      x: x - (charWidths[index] * scale) / 2,
      y: y - data.fontSize / 2,
      width: Math.max(charWidths[index] * scale, 1),
      height: data.fontSize,
      fontSize: data.fontSize,
      fontWeight: data.fontWeight,
      fill: data.fill,
      textAlign: "center",
      verticalAlign: "middle",
      rotation: angle,
    });
    (group as unknown as { add: (item: IUI) => void }).add(charNode);
    cursor += advance / 2;
  }

}

export class DrawCurvedText extends DrawBase {
  private options: CurvedTextOptions;

  constructor(options?: CurvedTextOptions) {
    super();
    this.options = {
      fill: "#1f2937",
      opacity: 1,
      text: "弧形文字",
      curvature: 0.6,
      fontSize: 20,
      letterSpacing: 0,
      ...options,
    };
  }

  protected createElement(startPoint: IPointData): IUI {
    const group = new CurvedText({
      editable: true,
      x: startPoint.x,
      y: startPoint.y,
      width: 40,
      height: 20,
      name: "弧形文字",
      [CURVED_TEXT_TEXT_ATTR]: this.options.text,
      [CURVED_TEXT_CURVATURE_ATTR]: this.options.curvature,
      [CURVED_TEXT_FONT_SIZE_ATTR]: this.options.fontSize,
      [CURVED_TEXT_FILL_ATTR]: this.options.fill,
      [CURVED_TEXT_FONT_WEIGHT_ATTR]: "bold",
      [CURVED_TEXT_LETTER_SPACING_ATTR]: this.options.letterSpacing,
      opacity: this.options.opacity,
    });
    layoutCurvedText(group);
    return group;
  }

  protected updateElement(element: IUI, endPoint: IPointData) {
    this.points[1] = endPoint;
    const startPoint = this.points[0];
    if (!startPoint) return;

    const bounds = this.calculateBounds(startPoint, endPoint);
    const group = element as CurvedText;
    group.x = bounds.x;
    group.y = bounds.y;
    group.width = Math.max(bounds.width, 40);
    group.height = Math.max(bounds.height, 20);
    layoutCurvedText(group);
  }

  protected getResult(): IDrawResult {
    return { action: "curved_text", element: this.element };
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
