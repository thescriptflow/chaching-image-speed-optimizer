/** Human readable explanation for a skip reason. Client-safe. */
export function describeSkipReason(reason: string): string {
  switch (reason) {
    case "already-webp":
      return "Already WebP";
    case "animated":
      return "Animated image";
    case "too-small":
      return "Already tiny";
    case "no-savings":
      return "No size savings";
    case "unsupported-format":
      return "Unsupported format";
    case "invalid-image":
      return "Could not read image";
    case "no-credits":
      return "Out of credits";
    default:
      return reason || "Skipped";
  }
}
