import { THEME } from "../lib/theme";
import { BRAND } from "../lib/constants";
import { LogoMark } from "./Brand";

/** Branded header: one logo mark beside the app name and a short subtitle. */
export function BrandHeader({ subtitle }: { subtitle: string; hero?: boolean }) {
  return (
    <div
      style={{
        background: THEME.ink,
        color: THEME.onInk,
        borderRadius: 12,
        padding: "14px 18px",
        marginBottom: 16,
        display: "flex",
        alignItems: "center",
        gap: 14,
      }}
    >
      <LogoMark size={40} />
      <div style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 800, fontSize: 17, lineHeight: 1.2 }}>{BRAND.name}</div>
        <div style={{ color: THEME.onInkMuted, fontSize: 13, marginTop: 2 }}>{subtitle}</div>
      </div>
    </div>
  );
}
