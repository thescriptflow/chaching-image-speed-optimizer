import {
  ALT_MAX_LENGTH,
  DEFAULT_SETTINGS,
  QUALITY_MAX,
  QUALITY_MIN,
} from "./constants";
import { findUnknownVariables } from "./templates";

export interface SettingsInput {
  quality: number;
  lossless: boolean;
  autoOptimize: boolean;
  applyAltText: boolean;
  applyFilename: boolean;
  altTemplate: string;
  filenameTemplate: string;
  minBytes: number;
  maxDimension: number;
}

export type SettingsParseResult =
  | { ok: true; value: SettingsInput }
  | { ok: false; errors: Record<string, string> };

function int(raw: FormDataEntryValue | null, fallback: number): number {
  if (raw === null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n) : Number.NaN;
}

const bool = (raw: FormDataEntryValue | null) =>
  raw === "on" || raw === "true" || raw === "1";

/** Validate the settings form. Pure so it can be unit tested. */
export function parseSettingsForm(form: FormData): SettingsParseResult {
  const errors: Record<string, string> = {};

  const quality = int(form.get("quality"), DEFAULT_SETTINGS.quality);
  if (!(quality >= QUALITY_MIN && quality <= QUALITY_MAX)) {
    errors.quality = `Quality must be between ${QUALITY_MIN} and ${QUALITY_MAX}.`;
  }
  const minBytes = int(form.get("minBytes"), DEFAULT_SETTINGS.minBytes);
  if (!(minBytes >= 0 && minBytes <= 50_000_000)) {
    errors.minBytes = "Minimum size must be 0 or more bytes.";
  }
  const maxDimension = int(form.get("maxDimension"), DEFAULT_SETTINGS.maxDimension);
  if (!(maxDimension === 0 || (maxDimension >= 100 && maxDimension <= 10_000))) {
    errors.maxDimension = "Use 0 (no resizing) or a value between 100 and 10000 pixels.";
  }

  const altTemplate = String(form.get("altTemplate") ?? "").trim();
  const filenameTemplate = String(form.get("filenameTemplate") ?? "").trim();
  if (!altTemplate) errors.altTemplate = "Alt text template cannot be empty.";
  else if (altTemplate.length > ALT_MAX_LENGTH) errors.altTemplate = `Keep it under ${ALT_MAX_LENGTH} characters.`;
  else {
    const unknown = findUnknownVariables(altTemplate);
    if (unknown.length) errors.altTemplate = `Unknown variable: {${unknown.join("}, {")}}`;
  }
  if (!filenameTemplate) errors.filenameTemplate = "Filename template cannot be empty.";
  else if (filenameTemplate.length > 200) errors.filenameTemplate = "Keep it under 200 characters.";
  else {
    const unknown = findUnknownVariables(filenameTemplate);
    if (unknown.length) errors.filenameTemplate = `Unknown variable: {${unknown.join("}, {")}}`;
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      quality,
      lossless: bool(form.get("lossless")),
      autoOptimize: bool(form.get("autoOptimize")),
      applyAltText: bool(form.get("applyAltText")),
      applyFilename: bool(form.get("applyFilename")),
      altTemplate,
      filenameTemplate,
      minBytes,
      maxDimension,
    },
  };
}
