/**
 * Warm whiteboard design tokens shared by canvas nodes, shapes and default styles.
 * Muted paper fills + warm ink strokes keep dense diagrams calm and legible.
 */
export const WHITEBOARD = {
  canvas: "#faf8f3",
  paper: "#fffdf8",
  ink: "#3a352e",
  inkMuted: "#6f6558",
  strokeWidth: 1.5,
  families: {
    neutral: { fill: "#fffdf8", stroke: "#6f6558" },
    terracotta: { fill: "#fbece3", stroke: "#b4643f" },
    sage: { fill: "#eef2e8", stroke: "#6b8264" },
    dustyBlue: { fill: "#e9eff2", stroke: "#5f7b8c" },
    honey: { fill: "#f9f0dc", stroke: "#b5853e" },
    mauve: { fill: "#f1eaf0", stroke: "#8a6d86" },
    teal: { fill: "#e8f0f1", stroke: "#5b7d82" },
    rose: { fill: "#f6e9e8", stroke: "#a86c72" },
  },
} as const;

/** Map legacy Tailwind palette entries onto warm whiteboard families. */
export function warmNodeStyle(fill: string, stroke: string): { fill: string; stroke: string } {
  const key = stroke.toLowerCase();
  if (key === "#2563eb" || key === "#4f46e5") return WHITEBOARD.families.dustyBlue;
  if (key === "#059669" || key === "#16a34a") return WHITEBOARD.families.sage;
  if (key === "#d97706" || key === "#ca8a04") return WHITEBOARD.families.honey;
  if (key === "#7c3aed" || key === "#db2777") return WHITEBOARD.families.mauve;
  if (key === "#ea580c" || key === "#dc2626") return WHITEBOARD.families.terracotta;
  if (key === "#0891b2" || key === "#0284c7") return WHITEBOARD.families.teal;
  if (fill.toLowerCase() === "#fdf2f8") return WHITEBOARD.families.rose;
  return WHITEBOARD.families.neutral;
}
