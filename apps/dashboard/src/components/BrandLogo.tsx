import Image from "next/image";

import { withBase } from "@/lib/base-path";
import { BRAND } from "@/lib/brand";

/** The dashboard's logo: Looni's mark + name, or Starforge's wordmark (portal style). */
export function BrandLogo({ size = "md", subtitle }: { size?: "sm" | "md" | "lg"; subtitle?: string }) {
  const title = size === "lg" ? "text-2xl" : size === "md" ? "text-xl" : "text-lg";
  if (BRAND.wordmark) {
    const h = size === "lg" ? 40 : size === "md" ? 30 : 24;
    return (
      <div className="flex items-center gap-2.5">
        <Image src={withBase(BRAND.wordmark)} alt="Starforge" width={Math.round((h * 855) / 292)} height={h} priority unoptimized />
        <div className="leading-none">
          <div className="font-mono text-[10px] tracking-[0.2em] text-sand uppercase">/dashboard</div>
          {subtitle && <div className="mt-1 text-xs text-muted">{subtitle}</div>}
        </div>
      </div>
    );
  }
  const px = size === "lg" ? 40 : size === "md" ? 30 : 0;
  return (
    <div className="flex items-center gap-2.5">
      {px > 0 && <Image src={withBase(BRAND.mark)} alt="" width={px} height={px} className={size === "lg" ? "rounded-xl" : "rounded-lg"} priority />}
      <div>
        <div className={`font-display leading-none tracking-wider uppercase ${title}`}>{BRAND.name}</div>
        {subtitle && <div className="text-xs text-muted">{subtitle}</div>}
      </div>
    </div>
  );
}
