import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { getSessionUserId } from "@/lib/auth";
import { resolveCollectionStatuses } from "@/lib/skill-collection";

// The Train tab's skill picker: every active predefined (paid) skill, plus
// this user's own custom (unpaid) skills, plus their collection status for
// each (if they've ever recorded one), so the mobile app can show
// AVAILABLE/UPLOADED/TRAINING/TRAINED directly in the list without a second
// round trip per skill.
export async function GET(request: Request) {
  const userId = await getSessionUserId(request);
  if (!userId) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const [skills, collections, groups] = await Promise.all([
    prisma.skillDefinition.findMany({
      where: { OR: [{ active: true, isCustom: false }, { isCustom: true, createdByUserId: userId }] },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }),
    // Only uploads that actually arrived: a record whose file never landed
    // (failed or abandoned upload) mustn't mark the skill as done.
    prisma.skillCollectionSession.findMany({ where: { userId, videoUrl: { not: null } }, orderBy: { createdAt: "asc" } }),
    prisma.skillGroup.findMany({ where: { active: true }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] }),
  ]);

  const resolved = await resolveCollectionStatuses(collections);
  const bySkillId = new Map(resolved.map((c) => [c.skillId, c]));

  // groups: the Train tab's top level, managed from the Looni Dashboard.
  // Older app builds ignore this field and use their built-in list.
  return NextResponse.json({
    skills: skills.map((skill) => ({
      ...skill,
      collection: bySkillId.get(skill.id) ?? null,
    })),
    groups: groups
      .map((g) => ({
        key: g.key,
        title: g.title,
        description: g.description,
        skillSlugs: skills.filter((s) => s.groupId === g.id && !s.isCustom).map((s) => s.slug),
      }))
      .filter((g) => g.skillSlugs.length > 0),
  });
}
