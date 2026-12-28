import Link from "next/link";
import { redirect } from "next/navigation";

import { UploadsBars } from "@/components/charts/UploadsBars";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { EpisodeStatus } from "@/components/ui/EpisodeStatus";
import { PageHeader } from "@/components/ui/PageHeader";
import { Stat } from "@/components/ui/Stat";
import { fmtDuration } from "@/lib/format";
import { When } from "@/components/ui/When";
import { isSuper } from "@/server/access";
import { requireStaffPage } from "@/server/auth";
import { superOverview } from "@/server/queries";

export const metadata = { title: "Overview" };

export default async function OverviewPage() {
  const { staff } = await requireStaffPage();
  // An admin's home is their review queue.
  if (!isSuper(staff)) redirect("/queue");
  const o = await superOverview();
  const recorded = fmtDuration(o.hours * 3600);

  return (
    <>
      <PageHeader title="Overview" />

      {(o.unassignedCollectors > 0 || o.failed > 0 || o.teams.length === 0) && (
        <div className="mb-4 space-y-2">
          {o.teams.length === 0 && (
            <Alert href="/team" action="Add an admin">
              No admins yet
            </Alert>
          )}
          {o.unassignedCollectors > 0 && (
            <Alert href="/collectors?view=unassigned" action="Assign">
              {o.unassignedCollectors} {o.unassignedCollectors === 1 ? "collector" : "collectors"} without a team
              {o.unassignedBacklog.count > 0 && ` · ${o.unassignedBacklog.count} ${o.unassignedBacklog.count === 1 ? "recording" : "recordings"} unreviewed`}
            </Alert>
          )}
          {o.failed > 0 && (
            <Alert href="/episodes" action="Episodes" tone="bad">
              {o.failed} {o.failed === 1 ? "recording" : "recordings"} failed to process
            </Alert>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Collectors" value={o.collectors} />
        <Stat label="Episodes" value={o.episodes} hint={recorded} />
        <Stat label="To review" value={o.toReview} />
        <Stat label="Approved" value={o.approved} hint={o.episodes ? `${Math.round((o.approved / o.episodes) * 100)}%` : undefined} />
      </div>

      <section className="card mt-4 overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
          <h2 className="text-sm font-semibold">Teams</h2>
          <Link href="/team" className="text-[13px] text-accent-text hover:underline">
            Manage
          </Link>
        </div>
        <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <thead>
            <tr className="border-b border-line-strong bg-surface-2 text-left font-mono text-[11px] tracking-wide text-muted uppercase">
              <th className="py-2 pl-4 font-medium">Admin</th>
              <th className="py-2 font-medium">Collectors</th>
              <th className="py-2 font-medium">To review</th>
              <th className="py-2 font-medium">Oldest waiting</th>
              <th className="py-2 pr-4 text-right font-medium">Reviewed 7d</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {o.teams
              .filter((t) => t.active || t.collectors > 0)
              .map((t) => (
              <tr key={t.id} className={t.active ? "" : "opacity-50"}>
                <td className="py-2 pl-4">
                  <div className="flex items-center gap-2">
                    <Avatar name={t.name} size={26} />
                    <span className="font-medium">{t.name}</span>
                    {!t.active && <Badge tone="bad">Disabled</Badge>}
                  </div>
                </td>
                <td className="py-2">
                  <Link className="hover:text-accent-text" href={`/collectors?team=${t.id}`}>
                    {t.collectors}
                  </Link>
                </td>
                <td className="py-2">
                  <Link className={t.toReview ? "font-semibold hover:text-accent-text" : "text-muted"} href={`/episodes?team=${t.id}&status=PENDING`}>
                    {t.toReview}
                  </Link>
                </td>
                <td className="py-2 text-muted">{t.oldest ? waited(t.oldest) : "—"}</td>
                <td className="py-2 pr-4 text-right font-mono tabular-nums">{t.decidedThisWeek}</td>
              </tr>
            ))}
            {o.unassignedBacklog.count > 0 && (
              <tr className="shadow-[inset_3px_0_0_var(--warn)]">
                <td className="py-2 pl-4 font-semibold text-warn">No team</td>
                <td className="py-2">
                  <Link className="hover:text-accent-text" href="/collectors?view=unassigned">
                    {o.unassignedCollectors}
                  </Link>
                </td>
                <td className="py-2">
                  <Link className="font-semibold hover:text-accent-text" href="/episodes?team=none&status=PENDING">
                    {o.unassignedBacklog.count}
                  </Link>
                </td>
                <td className="py-2 text-muted">{o.unassignedBacklog.oldest ? waited(o.unassignedBacklog.oldest) : "—"}</td>
                <td className="py-2 pr-4 text-right font-mono tabular-nums text-muted">—</td>
              </tr>
            )}
            {!o.teams.length && !o.unassignedBacklog.count && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-sm text-muted">
                  No teams yet
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      </section>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <section className="card p-4 lg:col-span-1">
          <div className="mb-4 flex items-baseline justify-between">
            <h2 className="text-sm font-semibold">Uploads per day</h2>
            <span className="font-mono text-[11px] text-muted">14d</span>
          </div>
          <UploadsBars days={o.days} />
        </section>
        <section className="card overflow-hidden lg:col-span-2">
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <h2 className="text-sm font-semibold">Latest uploads</h2>
            <Link href="/episodes" className="text-[13px] text-accent-text hover:underline">
              View all
            </Link>
          </div>
          <ul className="divide-y divide-line">
            {o.recent.map((e) => (
              <li key={e.id}>
                <Link href={`/view/${e.id}`} className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-bg-alt">
                  <Avatar name={e.user.name} size={30} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{e.skill.name}</div>
                    <div className="truncate font-mono text-[11px] text-muted">
                      {e.user.name} · {fmtDuration(e.durationSec)} · <When at={e.createdAt} relative />
                    </div>
                  </div>
                  <EpisodeStatus pipeline={e.pipeline} review={e.review?.status} />
                </Link>
              </li>
            ))}
            {!o.recent.length && <li className="px-4 py-8 text-sm text-muted">No episodes yet</li>}
          </ul>
        </section>
      </div>
    </>
  );
}

/** How long the oldest unreviewed recording has been waiting, in days. */
function waited(d: Date) {
  const days = Math.floor((Date.now() - d.getTime()) / 86400_000);
  return days < 1 ? "today" : `${days} day${days === 1 ? "" : "s"}`;
}

function Alert({ href, action, tone = "warn", children }: { href: string; action: string; tone?: "warn" | "bad"; children: React.ReactNode }) {
  return (
    <div className={`card flex flex-wrap items-center gap-3 border-l-[3px] px-4 py-2.5 text-sm ${tone === "bad" ? "border-l-bad" : "border-l-warn"}`}>
      <span className="flex-1">{children}</span>
      <Link href={href} className="text-accent-text hover:underline">
        {action}
      </Link>
    </div>
  );
}
