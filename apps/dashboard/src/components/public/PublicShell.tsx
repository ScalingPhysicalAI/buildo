import { LayoutDashboard, LogIn } from "lucide-react";
import Link from "next/link";

import { BRAND } from "@/lib/brand";

import { BrandLogo } from "../BrandLogo";
import { ThemeToggle } from "../ThemeToggle";

/**
 * Frame for the public pages (front page, samples): logo, theme and the way
 * in for staff. `signedIn` swaps "Sign in" for "Open dashboard".
 */
export function PublicShell({ signedIn, children }: { signedIn: boolean; children: React.ReactNode }) {
  return (
    <div className="relative min-h-dvh overflow-hidden">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-70"
        style={{ background: "radial-gradient(60rem 30rem at 85% -10%, var(--accent-soft), transparent 60%), radial-gradient(40rem 24rem at -10% 110%, var(--bg-alt), transparent 60%)" }}
      />
      <div className="relative mx-auto flex min-h-dvh max-w-6xl flex-col px-4 sm:px-6">
        <header className="flex items-center gap-3 py-5">
          <Link href="/welcome" aria-label={`${BRAND.name} home`}>
            <BrandLogo size="md" />
          </Link>
          <div className="ml-auto flex items-center gap-2">
            <ThemeToggle />
            <StaffButton signedIn={signedIn} />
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

export function StaffButton({ signedIn, size = "sm" }: { signedIn: boolean; size?: "sm" | "md" }) {
  const cls =
    size === "md"
      ? "inline-flex h-11 items-center gap-2 rounded-[10px] border border-line-strong bg-surface-2 px-5 text-sm font-semibold text-ink transition hover:border-accent"
      : "inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-surface-2 px-3 text-[13px] font-semibold text-ink transition hover:border-accent";
  return signedIn ? (
    <Link href="/" className={cls}>
      <LayoutDashboard className="size-4" /> Open dashboard
    </Link>
  ) : (
    <Link href="/login" className={cls}>
      <LogIn className="size-4" /> Staff sign in
    </Link>
  );
}
