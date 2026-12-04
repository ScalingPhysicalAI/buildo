import { TeamManager } from "@/components/admin/TeamManager";
import { PageHeader } from "@/components/ui/PageHeader";
import { requireStaffPage } from "@/server/auth";
import { prisma } from "@/server/db";

export const metadata = { title: "Team & access" };

export default async function TeamPage() {
  const { staff: me } = await requireStaffPage({ superOnly: true });
  const [staff, users, counts, open] = await Promise.all([
    prisma.staffUser.findMany({
      orderBy: [{ role: "asc" }, { name: "asc" }],
      include: { assignments: { select: { collectorId: true, expiresAt: true } } },
    }),
    prisma.user.findMany({ select: { id: true, name: true, email: true }, orderBy: { name: "asc" } }),
    prisma.skillCollectionSession.groupBy({ by: ["userId"], _count: true }),
    prisma.episodeReview.groupBy({ by: ["assigneeId"], where: { status: { in: ["PENDING", "IN_REVIEW"] }, assigneeId: { not: null } }, _count: true }),
  ]);
  const ep = new Map(counts.map((c) => [c.userId, c._count]));
  const openBy = new Map(open.map((o) => [o.assigneeId, o._count]));
  return (
    <>
      <PageHeader
        title="Team & access"
        subtitle="Create executives, decide which collectors each one can see, and what they may do. Executives never get device keys: the server decrypts for them, within their access."
      />
      <TeamManager
        selfId={me.id}
        collectors={users.map((u) => ({ ...u, episodes: ep.get(u.id) ?? 0 })).sort((a, b) => b.episodes - a.episodes)}
        staff={staff.map((s) => ({
          id: s.id,
          name: s.name,
          email: s.email,
          role: s.role,
          active: s.active,
          canAnnotate: s.canAnnotate,
          canReview: s.canReview,
          totp: !!s.totpEnabledAt,
          lastLoginAt: s.lastLoginAt?.toISOString() ?? null,
          collectorIds: s.assignments.map((a) => a.collectorId),
          expiresAt: s.assignments.find((a) => a.expiresAt)?.expiresAt?.toISOString() ?? null,
          openReviews: openBy.get(s.id) ?? 0,
        }))}
      />
    </>
  );
}
