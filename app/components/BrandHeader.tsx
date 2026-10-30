import { BRAND } from "../lib/constants";
import { HeroArt } from "./Brand";

/** Branded banner shown at the top of each page. */
export function BrandHeader({ subtitle, hero = false }: { subtitle: string; hero?: boolean }) {
  return (
    <div
      style={{
        background: `linear-gradient(120deg, ${BRAND.ink} 0%, ${BRAND.teal} 100%)`,
        color: "#fff",
        borderRadius: 12,
        padding: hero ? "20px 24px" : "14px 20px",
        marginBottom: 16,
        borderLeft: `6px solid ${BRAND.gold}`,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 16,
        flexWrap: "wrap",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <div
          aria-hidden="true"
          style={{ width: 40, height: 40, borderRadius: "50%", background: BRAND.gold, color: "#78350F", display: "grid", placeItems: "center", fontWeight: 900, fontSize: 20, border: "2px solid #B45309" }}
        >
          $
        </div>
        <div>
          <div style={{ fontWeight: 800, fontSize: hero ? 20 : 16 }}>{BRAND.name}</div>
          <div style={{ opacity: 0.9, fontSize: 13 }}>{subtitle}</div>
        </div>
      </div>
      {hero && <HeroArt size={96} />}
    </div>
  );
}
