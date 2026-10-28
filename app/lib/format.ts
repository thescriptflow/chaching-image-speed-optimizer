export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "-";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
}

/** Percentage saved, e.g. 1000 -> 600 = 40. Returns 0 when not meaningful. */
export function percentSaved(original: number, optimized: number): number {
  if (!original || original <= 0 || optimized >= original) return 0;
  return Math.round(((original - optimized) / original) * 100);
}
