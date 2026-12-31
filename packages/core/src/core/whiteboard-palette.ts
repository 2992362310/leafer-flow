/**
 * Modern product-diagram design tokens shared by canvas nodes, connectors and defaults.
 * Cool white card surfaces, hairline slate borders, layered elevation and a single
 * indigo accent give diagrams a crisp Figma/Linear-like feel without rainbow noise.
 */
export const WHITEBOARD = {
  canvas: "#f5f7fa",
  paper: "#ffffff",
  surface: "#f8fafc",
  ink: "#111827",
  inkMuted: "#64748b",
  border: "#cbd5e1",
  borderStrong: "#94a3b8",
  accent: "#4f46e5",
  accentSoft: "#eef2ff",
  /** Hairline node border; elevation and typography carry the hierarchy. */
  strokeWidth: 1.25,
  /** Quiet connector ink so nodes stay visually dominant. */
  connectorStroke: "#94a3b8",
  connectorStrokeWidth: 1.5,
  cornerRadius: 10,
  /** Layered soft elevation that lifts cards off the canvas. */
  nodeShadow: { color: "rgba(15, 23, 42, 0.09)", blur: 10, offsetX: 0, offsetY: 3 },
  families: {
    neutral: { fill: "#ffffff", stroke: "#cbd5e1" },
    terracotta: { fill: "#eef2ff", stroke: "#a5b4fc" },
    sage: { fill: "#f8fafc", stroke: "#cbd5e1" },
    dustyBlue: { fill: "#ffffff", stroke: "#cbd5e1" },
    honey: { fill: "#fffdf7", stroke: "#e2d9c8" },
    mauve: { fill: "#faf9ff", stroke: "#d7d3eb" },
    teal: { fill: "#f7fcfc", stroke: "#c8dedf" },
    rose: { fill: "#fffafb", stroke: "#ecd4db" },
  },
} as const;

/** Collapse inherited palette entries onto the modern neutral card style. */
export function warmNodeStyle(_fill: string, _stroke: string): { fill: string; stroke: string } {
  return WHITEBOARD.families.neutral;
}
