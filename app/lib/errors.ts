/** Human-readable message for anything thrown; never "[object Object]"/"[object Response]". */
export function describeError(err: unknown): string {
  if (typeof Response !== "undefined" && err instanceof Response) {
    return `Request failed (HTTP ${err.status}${err.statusText ? ` ${err.statusText}` : ""}). Please reload the app and try again.`;
  }
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  if (err && typeof err === "object") {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string" && m) return m;
    try {
      const json = JSON.stringify(err);
      if (json && json !== "{}") return json;
    } catch {
      /* fall through */
    }
  }
  return "Something went wrong. Please try again.";
}
