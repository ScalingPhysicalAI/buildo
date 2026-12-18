import { LogIn } from "lucide-react";
import Link from "next/link";

import { BRAND } from "@/lib/brand";

import { BrandLogo } from "../BrandLogo";
import { ThemeToggle } from "../ThemeToggle";

/**
 * Frame for the public pages (front page, samples): logo, theme and the way
 * in for staff. Public pages look the same to everyone: they never react to
 * a staff session, and the only way into the dashboard is signing in.
 */
export function PublicShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative min-h-dvh overflow-hidden">
      <div className="relative mx-auto flex min-h-dvh max-w-6xl flex-col px-4 sm:px-6">
        <header className="flex items-center gap-3 py-5">
          <Link href="/welcome" aria-label={`${BRAND.name} home`}>
            <BrandLogo size="md" />
          </Link>
          <div className="ml-auto flex items-center gap-2">
            <ThemeToggle />
            <StaffButton />
          </div>
        </header>
        <main className="flex-1 pb-12">{children}</main>
        <footer className="border-t border-line py-5 text-xs text-muted">
          {BRAND.name}. Only the sample recordings are public; everything else is for signed-in staff, and every access is logged.
        </footer>
      </div>
    </div>
  );
}

export function StaffButton({ size = "sm" }: { size?: "sm" | "md" }) {
  const cls =
    size === "md"
      ? "inline-flex h-11 items-center gap-2 rounded-[10px] border border-line-strong bg-surface-2 px-5 text-sm font-semibold text-ink transition hover:border-accent"
      : "inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-surface-2 px-3 text-[13px] font-semibold text-ink transition hover:border-accent";
  return (
    <Link href="/login" className={cls}>
      <LogIn className="size-4" /> Staff sign in
    </Link>
  );
}
