"use client";

import clsx from "clsx";
import { ClipboardCheck, Film, Globe, LayoutDashboard, ListChecks, LogOut, ScrollText, Settings, Users, UserSquare2 } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { api } from "@/lib/api";
import { BRAND } from "@/lib/brand";

type Item = { href: string; label: string; icon: typeof Film };

// Two roles, two menus. Super admins run the whole operation; admins run a team.
const SUPER_ITEMS: Item[] = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/episodes", label: "Episodes", icon: Film },
  { href: "/collectors", label: "Data collectors", icon: UserSquare2 },
  { href: "/team", label: "Admins & teams", icon: Users },
  { href: "/skills", label: "Skills", icon: ListChecks },
  { href: "/audit", label: "Audit log", icon: ScrollText },
  { href: "/samples", label: "Public samples", icon: Globe },
  { href: "/settings", label: "Settings", icon: Settings },
];
const ADMIN_ITEMS: Item[] = [
  { href: "/queue", label: "Review queue", icon: ClipboardCheck },
  { href: "/collectors", label: "My team", icon: UserSquare2 },
  { href: "/episodes", label: "All team episodes", icon: Film },
  { href: "/skills", label: "Skills", icon: ListChecks },
  { href: "/samples", label: "Public samples", icon: Globe },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Nav({ superAdmin, queueCount, row = false }: { superAdmin: boolean; queueCount: number; row?: boolean }) {
  const path = usePathname();
  return (
    <nav className={row ? "flex gap-1 overflow-x-auto" : "flex flex-col gap-0.5"}>
      {(superAdmin ? SUPER_ITEMS : ADMIN_ITEMS).filter((i) => i.href !== "/skills" || BRAND.ownsCollectorApp).map(({ href, label, icon: Icon }) => {
        const active = href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            className={clsx(
              "flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition",
              active ? "bg-accent-soft text-ink" : "text-muted hover:bg-bg-alt hover:text-ink"
            )}
          >
            <Icon className={clsx("size-4", active && "text-accent-text")} />
            <span className="flex-1">{label}</span>
            {href === "/queue" && queueCount > 0 && <span className="rounded-full bg-accent px-1.5 text-[11px] font-bold text-accent-ink">{queueCount}</span>}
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
      className="rounded-md p-1.5 text-muted transition hover:bg-bg-alt hover:text-ink"
      title="Sign out"
    >
      <LogOut className="size-4" />
    </button>
  );
}
