import { BRAND } from "../lib/constants";

/** Small branded banner shown at the top of each page. */
export function BrandHeader({ subtitle }: { subtitle: string }) {
  return (
    <div
      style={{
        background: BRAND.ink,
        color: "#fff",
        borderRadius: 12,
        padding: "16px 20px",
        marginBottom: 16,
        borderLeft: `6px solid ${BRAND.lime}`,
        display: "flex",
        alignItems: "center",
        gap: 16,
      }}
    >
      <div
        aria-hidden="true"
        style={{
          width: 40,
          height: 40,
          borderRadius: 10,
          background: BRAND.teal,
          color: BRAND.lime,
          display: "grid",
          placeItems: "center",
          fontWeight: 800,
          fontSize: 18,
        }}
      >
        CC
      </div>
      <div>
        <div style={{ fontWeight: 700, fontSize: 16 }}>{BRAND.name}</div>
        <div style={{ opacity: 0.8, fontSize: 13 }}>{subtitle}</div>
      </div>
    </div>
  );
}
