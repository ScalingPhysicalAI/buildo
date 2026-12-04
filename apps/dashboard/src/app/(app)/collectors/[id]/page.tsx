import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { EpisodesTable } from "@/components/episodes/EpisodesTable";
import { Pager } from "@/components/episodes/Pager";
import { toRows } from "@/components/episodes/toRows";
import { Avatar } from "@/components/ui/Avatar";
import { Stat } from "@/components/ui/Stat";
import { fmtBytes, fmtDate, fmtDuration } from "@/lib/format";
import { assertCollectorAccess, isSuper } from "@/server/access";
import { requireStaffPage } from "@/server/auth";
import { prisma } from "@/server/db";
import { HttpError } from "@/server/http";
import { filterOptions, listEpisodes } from "@/server/queries";

export default async function CollectorPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ page?: string }> }) {
  const { staff } = await requireStaffPage();
  const { id } = await params;
  const { page } = await searchParams;
  try {
    await assertCollectorAccess(staff, id);
  } catch (e) {
    if (e instanceof HttpError) notFound();
    throw e;
  }
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, name: true, email: true, createdAt: true } });
  if (!user) notFound();
  const [list, opts, agg, skills, kit, reviewers] = await Promise.all([
    listEpisodes(staff, { collector: id, page: Number(page) || 1 }),
    filterOptions(staff),
    prisma.skillCollectionSession.aggregate({ where: { userId: id, videoUrl: { not: null } }, _count: true, _sum: { durationSec: true, sizeBytes: true } }),
    prisma.skillCollectionSession.groupBy({ by: ["skillId"], where: { userId: id }, _count: true, orderBy: { _count: { skillId: "desc" } }, take: 8 }),
    prisma.devicePair.findFirst({ where: { issuedToUserId: id }, select: { pairNumber: true, label: true } }),
    isSuper(staff) ? prisma.collectorAssignment.findMany({ where: { collectorId: id }, include: { staff: { select: { name: true } } } }) : [],
  ]);
  const skillNames = await prisma.skillDefinition.findMany({ where: { id: { in: skills.map((s) => s.skillId) } }, select: { id: true, name: true } });
  const nameOf = new Map(skillNames.map((s) => [s.id, s.name]));

  return (
    <>
      <Link href="/collectors" className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Collectors
      </Link>
      <div className="mb-6 flex flex-wrap items-center gap-4">
        <Avatar name={user.name} size={56} />
        <div>
          <h1 className="font-display text-[38px] leading-none tracking-wide">{user.name}</h1>
          <p className="text-sm text-muted">
            {user.email} · joined {fmtDate(user.createdAt)}
            {kit && ` · kit #${kit.pairNumber}${kit.label ? ` (${kit.label})` : ""}`}
          </p>
        </div>
      </div>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Episodes" value={agg._count} />
        <Stat label="Recorded" value={fmtDuration(agg._sum.durationSec ?? 0)} />
        <Stat label="Data" value={fmtBytes(agg._sum.sizeBytes ?? 0)} />
        <div className="card p-4">
          <div className="text-[11px] font-semibold tracking-[0.08em] text-muted uppercase">Skills recorded</div>
          <div className="mt-2 flex flex-wrap gap-1">
            {skills.map((s) => (
              <span key={s.skillId} className="rounded-md bg-bg-alt px-1.5 py-0.5 text-xs">
                {nameOf.get(s.skillId)} <span className="text-muted">×{s._count}</span>
              </span>
            ))}
          </div>
        </div>
      </div>
      {isSuper(staff) && (
        <p className="mb-3 text-sm text-muted">
          Visible to executives: {reviewers.length ? reviewers.map((r) => r.staff.name).join(", ") : "none yet"} ·{" "}
          <Link href="/team" className="text-accent hover:underline">
            manage access
          </Link>
        </p>
      )}
      <EpisodesTable rows={toRows(list.rows)} staff={opts.staff} canAssign={isSuper(staff)} hideCollector />
      <Pager page={list.page} pages={list.pages} total={list.total} params={{}} />
    </>
  );
}
