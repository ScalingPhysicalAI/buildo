"use client";

import clsx from "clsx";
import { ClipboardCheck, Film, Globe, LayoutDashboard, ListChecks, LogOut, ScrollText, Settings, Users, UserSquare2 } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { api } from "@/lib/api";

type Item = { href: string; label: string; icon: typeof Film };

// Two roles, two menus. Super admins run the whole operation; admins run a team.
const SUPER_ITEMS: Item[] = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/episodes", label: "Episodes", icon: Film },
  { href: "/collectors", label: "Collectors", icon: UserSquare2 },
  { href: "/team", label: "Admins & teams", icon: Users },
  { href: "/skills", label: "Skills", icon: ListChecks },
  { href: "/audit", label: "Audit log", icon: ScrollText },
  { href: "/samples", label: "Samples", icon: Globe },
  { href: "/settings", label: "Settings", icon: Settings },
];
const ADMIN_ITEMS: Item[] = [
  { href: "/queue", label: "Review queue", icon: ClipboardCheck },
  { href: "/collectors", label: "My team", icon: UserSquare2 },
  { href: "/episodes", label: "Episodes", icon: Film },
  { href: "/skills", label: "Skills", icon: ListChecks },
  { href: "/samples", label: "Samples", icon: Globe },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Nav({ superAdmin, queueCount, row = false }: { superAdmin: boolean; queueCount: number; row?: boolean }) {
  const path = usePathname();
  return (
    <nav className={row ? "flex gap-1 overflow-x-auto" : "flex flex-col gap-0.5"}>
      {(superAdmin ? SUPER_ITEMS : ADMIN_ITEMS).map(({ href, label, icon: Icon }) => {
        const active = href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            className={clsx(
              "flex shrink-0 items-center gap-2.5 rounded-[var(--r-2)] border-l-2 px-3 py-1.5 text-[13px] font-medium transition-colors",
              active ? "border-accent bg-bg-alt text-ink" : "border-transparent text-muted hover:bg-bg-alt hover:text-ink"
            )}
          >
            <Icon className="size-4" strokeWidth={1.5} />
            <span className="flex-1">{label}</span>
            {href === "/queue" && queueCount > 0 && <span className="font-mono text-[11px] text-accent-text tabular-nums">{queueCount}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

export function SignOut() {
  const router = useRouter();
  return (
    <button
      onClick={async () => {
        await api("/api/auth/logout", { method: "POST" }).catch(() => {});
        router.replace("/login");
        router.refresh();
      }}
      className="rounded-[var(--r-2)] p-1.5 text-muted transition-colors hover:bg-bg-alt hover:text-ink"
      title="Sign out"
      aria-label="Sign out"
    >
      <LogOut className="size-4" />
    </button>
  );
}
