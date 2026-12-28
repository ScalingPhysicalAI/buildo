import Image from "next/image";

import { withBase } from "@/lib/base-path";
import { BRAND } from "@/lib/brand";

/** The dashboard's logo: Looni's mark + name, or Starforge's wordmark (portal style). */
export function BrandLogo({ size = "md", subtitle }: { size?: "sm" | "md" | "lg"; subtitle?: string }) {
  const title = size === "lg" ? "text-xl" : size === "md" ? "text-base" : "text-[15px]";
  if (BRAND.wordmark) {
    const h = size === "lg" ? 40 : size === "md" ? 30 : 24;
    return (
      <div className="flex items-center gap-2.5">
        {/* Cream lettering on dark, dark lettering on light. */}
        <Image src={withBase(BRAND.wordmark)} alt="Starforge" width={Math.round((h * 855) / 292)} height={h} priority unoptimized className="dark-only" />
        <Image src={withBase(BRAND.wordmark.replace(".png", "-dark.png"))} alt="Starforge" width={Math.round((h * 855) / 292)} height={h} priority unoptimized className="light-only" />
        <div className="leading-none">
          <div className="font-mono text-[10px] tracking-wider text-faint">/dashboard</div>
          {subtitle && <div className="mt-1 text-xs text-muted">{subtitle}</div>}
        </div>
      </div>
    );
  }
  const px = size === "lg" ? 40 : size === "md" ? 30 : 0;
  return (
    <div className="flex items-center gap-2.5">
      {px > 0 && <Image src={withBase(BRAND.mark)} alt="" width={px} height={px} className="rounded-[var(--r-2)]" priority />}
      <div>
        <div className={`leading-none font-semibold ${title}`}>{BRAND.name}</div>
        {subtitle && <div className="text-xs text-muted">{subtitle}</div>}
      </div>
    </div>
  );
}
