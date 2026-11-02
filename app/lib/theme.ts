/**
 * ChaChing monochrome theme. Change colors here only.
 * Contrast on white (WCAG AA needs 4.5:1 for text, 3:1 for graphics):
 * ink 18.9:1, text 15.3:1 (#1F1F1F), muted 7.6:1 (#525252), subtle 4.7:1 (#737373), line 1.2:1 (decorative only).
 */
export const THEME = {
  ink: "#0A0A0A",
  text: "#1F1F1F",
  muted: "#525252",
  subtle: "#737373",
  /** Graphics only (>= 3:1 on white). */
  graphicLight: "#8A8A8A",
  line: "#E5E5E5",
  surface: "#FFFFFF",
  surfaceAlt: "#F5F5F5",
  onInk: "#FFFFFF",
  onInkMuted: "#D4D4D4",
  /** Health ring shades by state; the text label + Polaris badge carry the meaning too. */
  ring: { success: "#0A0A0A", warning: "#525252", critical: "#8A8A8A" },
  confetti: ["#0A0A0A", "#525252", "#8A8A8A", "#D4D4D4"],
} as const;
