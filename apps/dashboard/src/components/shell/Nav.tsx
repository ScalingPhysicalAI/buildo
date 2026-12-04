"use client";

import clsx from "clsx";
import { ClipboardCheck, Cpu, Film, LayoutDashboard, ListChecks, LogOut, ScrollText, Settings, Users, UserSquare2 } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { api } from "@/lib/api";

const ITEMS = [
  { href: "/", label: "Overview", icon: LayoutDashboard, superOnly: false },
  { href: "/queue", label: "My review queue", icon: ClipboardCheck, superOnly: false },
  { href: "/episodes", label: "Episodes", icon: Film, superOnly: false },
  { href: "/collectors", label: "Data collectors", icon: UserSquare2, superOnly: false },
  { href: "/skills", label: "Skills", icon: ListChecks, superOnly: true },
  { href: "/team", label: "Team & access", icon: Users, superOnly: true },
  { href: "/pipeline", label: "Data pipeline", icon: Cpu, superOnly: true },
  { href: "/audit", label: "Audit log", icon: ScrollText, superOnly: true },
  { href: "/settings", label: "Settings", icon: Settings, superOnly: false },
];

export function Nav({ superAdmin, queueCount, row = false }: { superAdmin: boolean; queueCount: number; row?: boolean }) {
  const path = usePathname();
  return (
    <nav className={row ? "flex gap-1 overflow-x-auto" : "flex flex-col gap-0.5"}>
      {ITEMS.filter((i) => superAdmin || !i.superOnly).map(({ href, label, icon: Icon }) => {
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
            <Icon className={clsx("size-4", active && "text-accent")} />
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
