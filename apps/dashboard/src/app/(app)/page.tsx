import { CheckCircle2, Clock, Database, Film, Users } from "lucide-react";
import Link from "next/link";

import { UploadsBars } from "@/components/charts/UploadsBars";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { PageHeader } from "@/components/ui/PageHeader";
import { ReviewBadge } from "@/components/ui/ReviewBadge";
import { Stat } from "@/components/ui/Stat";
import { fmtBytes, fmtDuration, fmtRelative } from "@/lib/format";
import { REVIEW_LABEL, REVIEW_STATUSES, REVIEW_TONE } from "@/lib/review";
import { isSuper } from "@/server/access";
import { requireStaffPage } from "@/server/auth";
import { overview } from "@/server/queries";

export const metadata = { title: "Overview" };

const BAR = { muted: "bg-sand", info: "bg-info", ok: "bg-ok", bad: "bg-bad", warn: "bg-warn" } as const;

export default async function OverviewPage() {
  const { staff } = await requireStaffPage();
  const o = await overview(staff);
  const pending = (o.byStatus.PENDING ?? 0) + (o.byStatus.IN_REVIEW ?? 0);
  const totalReviewable = REVIEW_STATUSES.reduce((n, s) => n + (o.byStatus[s] ?? 0), 0);

  return (
    <>
      <PageHeader
        title={`Hi, ${staff.name.split(" ")[0]}`}
        subtitle={isSuper(staff) ? "Everything collected across every data collector." : "Data from the collectors assigned to you."}
      />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Collectors" value={o.collectors} icon={Users} hint="with at least one recording" />
        <Stat label="Episodes" value={o.episodes} icon={Film} hint="uploaded" />
        <Stat label="Recorded" value={o.hours >= 1 ? `${o.hours.toFixed(1)}h` : fmtDuration(o.hours * 3600)} icon={Clock} hint="total duration" />
        <Stat label="Awaiting review" value={pending} icon={CheckCircle2} hint={`${o.byStatus.APPROVED ?? 0} approved so far`} />
        <Stat label="Stored" value={fmtBytes(o.bytes)} icon={Database} hint="encrypted, at rest" />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <section className="card p-5 lg:col-span-2">
          <div className="mb-4 flex items-baseline justify-between">
            <h2 className="font-semibold">Episodes uploaded per day</h2>
            <span className="text-xs text-muted">last 14 days</span>
          </div>
          <UploadsBars days={o.days} />
        </section>
        <section className="card p-5">
          <h2 className="mb-4 font-semibold">Review progress</h2>
          {/* Status uses its own reserved colours, always with a text label. */}
          <div className="flex h-2.5 gap-[2px] overflow-hidden rounded-full bg-bg-alt">
            {REVIEW_STATUSES.map((s) =>
              o.byStatus[s] ? <div key={s} className={BAR[REVIEW_TONE[s]]} style={{ flex: o.byStatus[s] }} title={`${REVIEW_LABEL[s]}: ${o.byStatus[s]}`} /> : null
            )}
          </div>
          <ul className="mt-4 space-y-2 text-sm">
            {REVIEW_STATUSES.map((s) => (
              <li key={s} className="flex items-center justify-between">
                <ReviewBadge status={s} />
                <span className="font-mono text-xs">
                  {o.byStatus[s] ?? 0}
                  <span className="text-muted"> / {totalReviewable}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <section className="card overflow-hidden lg:col-span-2">
          <div className="flex items-center justify-between border-b border-line px-5 py-3">
            <h2 className="font-semibold">Latest uploads</h2>
            <Link href="/episodes" className="text-sm font-medium text-accent hover:underline">
              All episodes →
            </Link>
          </div>
          <ul className="divide-y divide-line">
            {o.recent.map((e) => (
              <li key={e.id}>
                <Link href={`/episodes/${e.id}`} className="flex items-center gap-3 px-5 py-3 transition hover:bg-bg-alt/60">
                  <Avatar name={e.user.name} size={30} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{e.skill.name}</div>
                    <div className="truncate text-xs text-muted">
                      {e.user.name} · {fmtDuration(e.durationSec)} · {fmtRelative(e.createdAt)}
                    </div>
                  </div>
                  {e.videoUrl ? <ReviewBadge status={e.review?.status} /> : <Badge tone="warn">Uploading</Badge>}
                </Link>
              </li>
            ))}
            {!o.recent.length && <li className="px-5 py-10 text-center text-sm text-muted">No recordings yet.</li>}
          </ul>
        </section>
        <section className="card p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">Top collectors</h2>
            <Link href="/collectors" className="text-sm font-medium text-accent hover:underline">
              All →
            </Link>
          </div>
          <ul className="space-y-3">
            {o.top.map((t) => (
              <li key={t.user.id}>
                <Link href={`/collectors/${t.user.id}`} className="flex items-center gap-3">
                  <Avatar name={t.user.name} size={28} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{t.user.name}</div>
                    <div className="text-xs text-muted">
                      {t.episodes} episodes · {fmtDuration(t.seconds)}
                    </div>
                  </div>
                </Link>
              </li>
            ))}
            {!o.top.length && <li className="text-sm text-muted">Nobody yet.</li>}
          </ul>
        </section>
      </div>
    </>
  );
}
