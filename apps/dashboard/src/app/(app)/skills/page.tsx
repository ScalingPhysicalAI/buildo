import { Layers, ListChecks } from "lucide-react";

import { SkillsManager } from "@/components/admin/SkillsManager";
import { PageHeader } from "@/components/ui/PageHeader";
import { Stat } from "@/components/ui/Stat";
import { notFound } from "next/navigation";

import { BRAND } from "@/lib/brand";
import { requireStaffPage } from "@/server/auth";
import { prisma } from "@/server/db";

export const metadata = { title: "Skills" };

export default async function SkillsPage() {
  await requireStaffPage();
  // The app's skills are managed from the Looni Dashboard only.
  if (!BRAND.ownsCollectorApp) notFound();
  const [groups, recordings] = await Promise.all([
    prisma.skillGroup.findMany({
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      include: { skills: { where: { isCustom: false }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] } },
    }),
    prisma.skillCollectionSession.groupBy({ by: ["skillId"], where: { videoUrl: { not: null } }, _count: true }),
  ]);
  const count = new Map(recordings.map((r) => [r.skillId, r._count]));
  const skills = groups.flatMap((g) => g.skills);

  return (
    <>
      <PageHeader
        title="Skills"
        subtitle="What collectors see on the app's Skills tab. Changes show up in the app the next time it opens the Skills tab."
      />
      <div className="mb-4 grid grid-cols-2 gap-3">
        <Stat label="Groups" value={groups.filter((g) => g.active).length} icon={Layers} />
        <Stat label="Skills live" value={skills.filter((s) => s.active).length} icon={ListChecks} />
      </div>
      <SkillsManager
        groups={groups.map((g) => ({
          id: g.id,
          key: g.key,
          title: g.title,
          description: g.description,
          active: g.active,
          skills: g.skills.map((s) => ({
            id: s.id,
            slug: s.slug,
            name: s.name,
            summary: s.summary,
            instructions: s.instructions,
            active: s.active,
            recordings: count.get(s.id) ?? 0,
          })),
        }))}
      />
    </>
  );
}
