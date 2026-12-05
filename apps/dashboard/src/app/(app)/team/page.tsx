import { TeamManager } from "@/components/admin/TeamManager";
import { PageHeader } from "@/components/ui/PageHeader";
import { requireStaffPage } from "@/server/auth";
import { prisma } from "@/server/db";
import { listCollectors } from "@/server/queries";

export const metadata = { title: "Admins & teams" };

export default async function TeamPage() {
  const { staff: me } = await requireStaffPage({ superOnly: true });
  const [admins, supers, collectors, members] = await Promise.all([
    prisma.staffUser.findMany({ where: { role: "ADMIN" }, orderBy: [{ active: "desc" }, { name: "asc" }] }),
    prisma.staffUser.findMany({ where: { role: "SUPER_ADMIN", active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    listCollectors(me),
    // Team membership straight from the table (not from the capped collector list).
    prisma.collectorAssignment.findMany({ select: { staffId: true, collectorId: true } }),
  ]);
  const backlog = new Map<string, number>();
  for (const c of collectors) if (c.team) backlog.set(c.team.id, (backlog.get(c.team.id) ?? 0) + c.toReview);

  return (
    <>
      <PageHeader
        title="Admins & teams"
        subtitle="Add admins and give each one a team of data collectors. An admin sees and reviews only their own team's recordings."
      />
      <TeamManager
        supers={supers.map((s) => (s.id === me.id ? `${s.name} (you)` : s.name))}
        collectors={collectors.map((c) => ({ id: c.id, name: c.name, email: c.deletedAt ? "account deleted" : c.email, episodes: c.episodes, teamId: c.team?.id ?? null, teamName: c.team?.name ?? null }))}
        admins={admins.map((s) => ({
          id: s.id,
          name: s.name,
          email: s.email,
          active: s.active,
          lastLoginAt: s.lastLoginAt?.toISOString() ?? null,
          collectorIds: members.filter((m) => m.staffId === s.id).map((m) => m.collectorId),
          toReview: backlog.get(s.id) ?? 0,
        }))}
      />
    </>
  );
}
