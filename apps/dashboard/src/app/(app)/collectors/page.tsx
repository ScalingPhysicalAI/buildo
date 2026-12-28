import clsx from "clsx";
import { Search } from "lucide-react";
import Link from "next/link";

import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Empty } from "@/components/ui/Empty";
import { PageHeader } from "@/components/ui/PageHeader";
import { fmtDuration } from "@/lib/format";
import { When } from "@/components/ui/When";
import { isSuper } from "@/server/access";
import { requireStaffPage } from "@/server/auth";
import { prisma } from "@/server/db";
import { type CollectorView, listCollectors } from "@/server/queries";

export const metadata = { title: "Collectors" };

const VIEWS: { key: CollectorView; label: string }[] = [
  { key: "all", label: "All" },
  { key: "unassigned", label: "No team" },
  { key: "banned", label: "Banned & deleted" },
];

export default async function CollectorsPage({ searchParams }: { searchParams: Promise<{ q?: string; view?: string; team?: string }> }) {
  const { staff } = await requireStaffPage();
  const superAdmin = isSuper(staff);
  const sp = await searchParams;
  const q = sp.q?.slice(0, 100) || undefined;
  const view = (VIEWS.find((v) => v.key === sp.view)?.key ?? "all") as CollectorView;
  const team = superAdmin ? sp.team || undefined : undefined;
  const [rows, teamAdmin] = await Promise.all([
    listCollectors(staff, { q, view, team }),
    team ? prisma.staffUser.findUnique({ where: { id: team }, select: { name: true } }) : null,
  ]);
  const href = (v: CollectorView) => `?${new URLSearchParams({ ...(q ? { q } : {}), ...(v !== "all" ? { view: v } : {}) })}`;

  return (
    <>
      <PageHeader title={superAdmin ? (teamAdmin ? `${teamAdmin.name}'s team` : "Collectors") : "My team"} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {superAdmin && !team && (
          <div className="flex rounded-lg border border-line p-0.5 text-sm">
            {VIEWS.map((v) => (
              <Link key={v.key} href={href(v.key)} className={clsx("rounded-md px-3 py-1", view === v.key ? "bg-accent-soft font-semibold text-ink" : "text-muted hover:text-ink")}>
                {v.label}
              </Link>
            ))}
          </div>
        )}
        {team && (
          <Link href="/collectors" className="text-sm text-accent-text hover:underline">
            All collectors
          </Link>
        )}
        <form className="ml-auto w-full max-w-sm">
          {view !== "all" && <input type="hidden" name="view" value={view} />}
          {team && <input type="hidden" name="team" value={team} />}
          <label className="relative block">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <input name="q" defaultValue={q} placeholder="Search name or email…" className="input pl-9" />
          </label>
        </form>
      </div>
      {rows.length ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((c) => (
            <Link key={c.id} href={`/collectors/${c.id}`} className={clsx("card group p-4 transition hover:border-accent", c.deletedAt && "opacity-60")}>
              <div className="flex items-center gap-3">
                <Avatar name={c.name} size={40} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold group-hover:text-accent-text">{c.name}</div>
                  <div className="truncate font-mono text-[11px] text-muted">{c.deletedAt ? "deleted" : c.email}</div>
                </div>
                {c.deletedAt ? <Badge>Deleted</Badge> : c.bannedAt ? <Badge tone="bad">Banned</Badge> : null}
              </div>
              <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
                <Cell label="To review" value={c.toReview} strong={c.toReview > 0} />
                <Cell label="Episodes" value={c.episodes} />
                <Cell label="Time" value={fmtDuration(c.seconds)} />
              </dl>
              <div className="mt-3 flex flex-wrap justify-between gap-x-3 font-mono text-[11px] text-muted">
                <span>
                  {c.approved} approved · {c.rerecord} re-record · {c.rejected} rejected
                </span>
                <span>{c.lastUpload ? <When at={c.lastUpload} relative /> : "no uploads"}</span>
              </div>
              {superAdmin && (
                <div className="mt-2 border-t border-line pt-2 text-xs">
                  {c.team ? <span className="text-muted">Team: {c.team.name}</span> : <span className="text-warn">No team</span>}
                </div>
              )}
            </Link>
          ))}
        </div>
      ) : (
        <div className="card">
          <Empty title={q ? "No matches" : superAdmin ? (view === "unassigned" ? "Everyone is on a team" : "No collectors") : "No collectors on your team yet"} />
        </div>
      )}
    </>
  );
}

function Cell({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div className={clsx("rounded-[var(--r-1)] py-2", strong ? "bg-accent-soft" : "bg-bg-alt")}>
      <dt className="label mb-0 text-[10px]">{label}</dt>
      <dd className="mt-0.5 font-mono text-lg leading-tight tabular-nums">{value}</dd>
    </div>
  );
}
