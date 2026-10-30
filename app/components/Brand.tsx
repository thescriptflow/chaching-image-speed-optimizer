import type { ReactNode } from "react";
import { BRAND } from "../lib/constants";
import { sparklinePoints, type HealthTone } from "../lib/health";

const TONE_COLOR: Record<HealthTone, string> = { success: BRAND.green, warning: BRAND.gold, critical: BRAND.red };

/** Big circular score gauge (inline SVG, no dependencies). */
export function HealthRing({ score, tone, label, size = 148 }: { score: number; tone: HealthTone; label: string; size?: number }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, score)) / 100;
  const color = TONE_COLOR[tone];
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" role="img" aria-label={`Store health ${score} out of 100: ${label}`}>
      <circle cx="60" cy="60" r={r} fill="none" stroke="#E5E7EB" strokeWidth="12" />
      <circle
        cx="60"
        cy="60"
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="12"
        strokeLinecap="round"
        strokeDasharray={`${c * pct} ${c}`}
        transform="rotate(-90 60 60)"
        style={{ transition: "stroke-dasharray 600ms ease" }}
      />
      <text x="60" y="62" textAnchor="middle" fontSize="32" fontWeight="800" fill={BRAND.ink}>
        {score}
      </text>
      <text x="60" y="82" textAnchor="middle" fontSize="11" fill="#4B5563">
        {label}
      </text>
    </svg>
  );
}

/** The single ChaChing logo mark: gold coin with a lightning bolt. Decorative. */
export function LogoMark({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" focusable="false" style={{ flexShrink: 0 }}>
      <circle cx="20" cy="20" r="18" fill={BRAND.gold} stroke="#B45309" strokeWidth="2.5" />
      <path d="M22.5 8 L13 22 H19 L17 32 L27 17 H21 Z" fill={BRAND.ink} />
    </svg>
  );
}

/** Tiny score trend line (oldest first). */
export function Sparkline({ scores, width = 160, height = 40 }: { scores: number[]; width?: number; height?: number }) {
  const pts = sparklinePoints(scores, width, height);
  if (!pts) return null;
  const last = pts.split(" ").at(-1)!.split(",");
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Score trend: ${scores.join(", ")}`}>
      <line x1="0" x2={width} y1={height / 2} y2={height / 2} stroke="#E5E7EB" strokeDasharray="3 3" />
      <polyline points={pts} fill="none" stroke={BRAND.green} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={last[0]} cy={last[1]} r="3.5" fill={BRAND.green} />
    </svg>
  );
}

/** Colored stat card. */
export function StatCard({ icon, label, value, hint, accent = BRAND.green }: { icon: string; label: string; value: ReactNode; hint?: ReactNode; accent?: string }) {
  return (
    <div style={{ background: "#fff", borderRadius: 12, padding: 16, border: "1px solid #E5E7EB", borderTop: `4px solid ${accent}`, minHeight: 96 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#4B5563", fontSize: 13 }}>
        <span aria-hidden="true" style={{ fontSize: 18 }}>{icon}</span>
        {label}
      </div>
      <div style={{ fontSize: 26, fontWeight: 800, color: BRAND.ink, marginTop: 6 }}>{value}</div>
      {hint && <div style={{ color: "#6B7280", fontSize: 12, marginTop: 2 }}>{hint}</div>}
    </div>
  );
}

/** Grey shimmering placeholder blocks. */
export function Skeleton({ height = 16, width = "100%", radius = 8 }: { height?: number; width?: number | string; radius?: number }) {
  return <div className="cc-skeleton" aria-hidden="true" style={{ height, width, borderRadius: radius }} />;
}

/** CSS used by the branded components (shimmer, confetti). Respects reduced motion. */
export function BrandStyles() {
  return (
    <style>{`
.cc-skeleton{background:linear-gradient(90deg,#EEF0F2 25%,#F7F8F9 50%,#EEF0F2 75%);background-size:200% 100%;animation:cc-shimmer 1.2s infinite}
@keyframes cc-shimmer{from{background-position:200% 0}to{background-position:-200% 0}}
.cc-confetti{position:relative;overflow:hidden}
.cc-confetti i{position:absolute;top:-10px;width:8px;height:12px;border-radius:2px;animation:cc-fall 2.6s ease-in forwards}
@keyframes cc-fall{to{transform:translateY(180px) rotate(540deg);opacity:0}}
.cc-grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(170px,1fr))}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.cc-hero{display:flex;flex-wrap:wrap;gap:20px;align-items:center}
@media (prefers-reduced-motion: reduce){.cc-skeleton,.cc-confetti i{animation:none}}
`}</style>
  );
}

/** Emoji + CSS confetti celebration banner. */
export function Celebration({ children }: { children: ReactNode }) {
  const colors = [BRAND.green, BRAND.gold, BRAND.lime, BRAND.teal, "#F472B6"];
  return (
    <div className="cc-confetti" role="status" style={{ background: BRAND.greenSoft, border: `2px solid ${BRAND.green}`, borderRadius: 12, padding: "18px 20px", marginBottom: 16 }}>
      {Array.from({ length: 24 }, (_, i) => (
        <i key={i} style={{ left: `${(i * 37) % 100}%`, background: colors[i % colors.length], animationDelay: `${(i % 6) * 0.15}s` }} />
      ))}
      <div style={{ fontSize: 20, fontWeight: 800, color: BRAND.ink }}>🎉 Cha-ching! Your store is set up.</div>
      <div style={{ color: "#14532D", marginTop: 4 }}>{children}</div>
    </div>
  );
}
