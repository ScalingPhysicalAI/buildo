import { Film } from "lucide-react";

import { BackLink } from "@/components/nav/BackLink";
import { notFound } from "next/navigation";

import { CollectorAdminPanel, RemoveFromTeam } from "@/components/admin/CollectorActions";
import { EpisodesTable } from "@/components/episodes/EpisodesTable";
import { Pager } from "@/components/episodes/Pager";
import { toRows } from "@/components/episodes/toRows";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Empty } from "@/components/ui/Empty";
import { Stat } from "@/components/ui/Stat";
import { fmtDuration } from "@/lib/format";
import { When } from "@/components/ui/When";
import { assertCollectorAccess, isSuper } from "@/server/access";
import { requireStaffPage } from "@/server/auth";
import { DASHBOARD, prisma } from "@/server/db";
import { HttpError } from "@/server/http";
import { countToReview, listEpisodes } from "@/server/queries";

export default async function CollectorPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ page?: string }> }) {
  const { staff } = await requireStaffPage();
  const superAdmin = isSuper(staff);
  const { id } = await params;
  const { page } = await searchParams;
  try {
    await assertCollectorAccess(staff, id);
  } catch (e) {
    if (e instanceof HttpError) notFound();
    throw e;
  }
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, name: true, email: true, createdAt: true, bannedAt: true, deletedAt: true } });
  if (!user) notFound();
  const [list, pending, agg, skills, team, admins] = await Promise.all([
    listEpisodes(staff, { collector: id, page: Number(page) || 1 }),
    countToReview([id]),
    prisma.skillCollectionSession.aggregate({ where: { userId: id, videoUrl: { not: null } }, _count: true, _sum: { durationSec: true } }),
    prisma.skillCollectionSession.groupBy({ by: ["skillId"], where: { userId: id, videoUrl: { not: null } }, _count: true, orderBy: { _count: { skillId: "desc" } }, take: 8 }),
    prisma.collectorAssignment.findUnique({ where: { dashboard_collectorId: { dashboard: DASHBOARD, collectorId: id } }, select: { staffId: true, staff: { select: { name: true } } } }),
    superAdmin ? prisma.staffUser.findMany({ where: { role: "ADMIN" }, select: { id: true, name: true, active: true }, orderBy: { name: "asc" } }) : Promise.resolve([]),
  ]);
  const skillNames = await prisma.skillDefinition.findMany({ where: { id: { in: skills.map((s) => s.skillId) } }, select: { id: true, name: true } });
  const nameOf = new Map(skillNames.map((s) => [s.id, s.name]));
  const c = {
    id: user.id,
    name: user.name,
    email: user.email,
    banned: !!user.bannedAt,
    deleted: !!user.deletedAt,
    teamId: team?.staffId ?? null,
    toReview: pending,
  };

  return (
    <>
      <BackLink href="/collectors" label={superAdmin ? "Collectors" : "My team"} className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-ink" />
      <div className="mb-6 flex flex-wrap items-center gap-4">
        <Avatar name={user.name} size={56} />
        <div>
          <h1 className="flex items-center gap-2 font-display text-[38px] leading-none tracking-wide">
            {user.name}
            {c.deleted ? <Badge>Deleted</Badge> : c.banned ? <Badge tone="bad">Banned</Badge> : null}
          </h1>
          <p className="text-sm text-muted">
            {c.deleted ? "account deleted" : user.email} · joined <When at={user.createdAt} />
            {superAdmin && <> · {team ? `${team.staff.name}'s team` : <span className="text-warn">no team</span>}</>}
          </p>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            <Stat label="To review" value={pending} />
            <Stat label="Episodes" value={agg._count} />
            <Stat label="Recorded" value={fmtDuration(agg._sum.durationSec ?? 0)} />
          </div>
          {skills.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {skills.map((s) => (
                <span key={s.skillId} className="rounded-md bg-bg-alt px-1.5 py-0.5 text-xs">
                  {nameOf.get(s.skillId)} <span className="text-muted">×{s._count}</span>
                </span>
              ))}
            </div>
          )}
          {list.rows.length ? (
            <>
              <EpisodesTable rows={toRows(list.rows)} hideCollector />
              <Pager page={list.page} pages={list.pages} total={list.total} params={{}} />
            </>
          ) : (
            <div className="card">
              <Empty icon={Film} title="No recordings yet">
                Uploads from {user.name.split(" ")[0]}&apos;s app appear here.
              </Empty>
            </div>
          )}
        </div>
        <aside>{superAdmin ? <CollectorAdminPanel c={c} admins={admins} /> : <RemoveFromTeam c={c} />}</aside>
      </div>
    </>
  );
}
