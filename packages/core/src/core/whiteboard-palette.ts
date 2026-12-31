/**
 * Monochrome ink-on-paper design tokens shared by canvas nodes, shapes and default styles.
 * White fills + a single deep-ink stroke keep dense diagrams disciplined; one muted
 * terracotta accent is reserved for explicit emphasis instead of per-node rainbow colors.
 */
export const WHITEBOARD = {
  canvas: "#fbfaf7",
  paper: "#ffffff",
  ink: "#1f1d1a",
  inkMuted: "#57534c",
  accent: "#a44a2a",
  /** Heavier node ink so elements read clearly above connector lines. */
  strokeWidth: 1.9,
  /** Lighter, quieter connector ink. */
  connectorStrokeWidth: 1.25,
  /** Subtle paper lift applied to composite flow node shapes. */
  nodeShadow: { color: "rgba(31, 29, 26, 0.10)", blur: 6, offsetX: 0, offsetY: 2 },
  families: {
    neutral: { fill: "#ffffff", stroke: "#1f1d1a" },
    terracotta: { fill: "#ffffff", stroke: "#a44a2a" },
    sage: { fill: "#ffffff", stroke: "#57534c" },
    dustyBlue: { fill: "#ffffff", stroke: "#57534c" },
    honey: { fill: "#ffffff", stroke: "#57534c" },
    mauve: { fill: "#ffffff", stroke: "#57534c" },
    teal: { fill: "#ffffff", stroke: "#57534c" },
    rose: { fill: "#ffffff", stroke: "#57534c" },
  },
} as const;

/** Collapse legacy Tailwind palette entries onto the monochrome ink line-art style. */
export function warmNodeStyle(_fill: string, _stroke: string): { fill: string; stroke: string } {
  return WHITEBOARD.families.neutral;
}
