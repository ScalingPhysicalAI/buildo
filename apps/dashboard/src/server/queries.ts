import "server-only";

import type { Prisma, ReviewStatus } from "@prisma/client";

import type { Staff } from "./auth";
import { collectionWhere, collectorWhere } from "./access";
import { prisma } from "./db";

// Read models for the pages. Every function takes the viewer and scopes its
// queries with collectionWhere/collectorWhere, so an executive's numbers only
// ever include their assigned collectors.

/** Only fully uploaded episodes are ever listed. */
const UPLOADED = { videoUrl: { not: null } } as const;

export type PipelineStatus = "PENDING" | "PROCESSING" | "READY" | "FAILED" | "NO_KEY";

export async function artifactsFor(ids: string[]) {
  if (!ids.length) return new Map<string, PipelineStatus>();
  const rows = await prisma.episodeArtifact.findMany({ where: { collectionId: { in: ids } }, select: { collectionId: true, status: true } });
  return new Map(rows.map((r) => [r.collectionId, r.status as PipelineStatus]));
}

export async function reviewsFor(ids: string[]) {
  if (!ids.length) return new Map<string, Awaited<ReturnType<typeof prisma.episodeReview.findMany>>[number] & { assignee: { id: string; name: string } | null }>();
  const rows = await prisma.episodeReview.findMany({ where: { collectionId: { in: ids } }, include: { assignee: { select: { id: true, name: true } } } });
  return new Map(rows.map((r) => [r.collectionId, r]));
}

export async function overview(staff: Staff) {
  const cw = await collectionWhere(staff);
  const uw = await collectorWhere(staff);
  const since14 = new Date(Date.now() - 14 * 86400_000);
  since14.setHours(0, 0, 0, 0);

  const [collectors, agg, recentRows, perDayRows, topRows] = await Promise.all([
    prisma.user.count({ where: { ...uw, skillCollections: { some: UPLOADED } } }),
    prisma.skillCollectionSession.aggregate({ where: { ...cw, videoUrl: { not: null } }, _count: true, _sum: { durationSec: true, sizeBytes: true } }),
    prisma.skillCollectionSession.findMany({
      where: { ...cw, ...UPLOADED },
      orderBy: { createdAt: "desc" },
      take: 8,
      include: { user: { select: { id: true, name: true } }, skill: { select: { name: true } } },
    }),
    prisma.skillCollectionSession.findMany({ where: { ...cw, ...UPLOADED, createdAt: { gte: since14 } }, select: { createdAt: true } }),
    prisma.skillCollectionSession.groupBy({ by: ["userId"], where: { ...cw, videoUrl: { not: null } }, _count: true, _sum: { durationSec: true }, orderBy: { _count: { userId: "desc" } }, take: 6 }),
  ]);

  const uploadedIds = await prisma.skillCollectionSession.findMany({ where: { ...cw, videoUrl: { not: null } }, select: { id: true } });
  const ids = uploadedIds.map((r) => r.id);
  const statusCounts = await prisma.episodeReview.groupBy({ by: ["status"], where: { collectionId: { in: ids } }, _count: true });
  const byStatus = Object.fromEntries(statusCounts.map((s) => [s.status, s._count])) as Partial<Record<ReviewStatus, number>>;
  const reviewed = statusCounts.reduce((n, s) => n + s._count, 0);
  byStatus.PENDING = (byStatus.PENDING ?? 0) + (ids.length - reviewed);

  const days: { day: string; count: number }[] = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400_000);
    days.push({ day: d.toISOString().slice(0, 10), count: 0 });
  }
  const idx = new Map(days.map((d, i) => [d.day, i]));
  for (const r of perDayRows) {
    const i = idx.get(r.createdAt.toISOString().slice(0, 10));
    if (i !== undefined) days[i].count++;
  }

  const topUsers = await prisma.user.findMany({ where: { id: { in: topRows.map((t) => t.userId) } }, select: { id: true, name: true, email: true } });
  const userMap = new Map(topUsers.map((u) => [u.id, u]));
  const reviewMap = await reviewsFor(recentRows.map((r) => r.id));
  const artifactMap = await artifactsFor(recentRows.map((r) => r.id));

  return {
    collectors,
    episodes: agg._count,
    hours: (agg._sum.durationSec ?? 0) / 3600,
    bytes: agg._sum.sizeBytes ?? 0,
    byStatus,
    days,
    top: topRows.map((t) => ({ user: userMap.get(t.userId)!, episodes: t._count, seconds: t._sum.durationSec ?? 0 })).filter((t) => t.user),
    recent: recentRows.map((r) => ({ ...r, review: reviewMap.get(r.id) ?? null, pipeline: artifactMap.get(r.id) ?? "PENDING" })),
  };
}

export interface EpisodeFilters {
  q?: string;
  status?: ReviewStatus | "ALL";
  collector?: string;
  skill?: string;
  assignee?: string; // staff id, "me" or "none"
  page?: number;
}

export const PAGE_SIZE = 25;

export async function listEpisodes(staff: Staff, f: EpisodeFilters) {
  const cw = await collectionWhere(staff);
  const and: Prisma.SkillCollectionSessionWhereInput[] = [cw, UPLOADED];
  if (f.collector) and.push({ userId: f.collector });
  if (f.skill) and.push({ skill: { slug: f.skill } });
  if (f.q) {
    and.push({
      OR: [
        { id: { contains: f.q } },
        { fileName: { contains: f.q, mode: "insensitive" } },
        { user: { name: { contains: f.q, mode: "insensitive" } } },
        { user: { email: { contains: f.q, mode: "insensitive" } } },
        { skill: { name: { contains: f.q, mode: "insensitive" } } },
      ],
    });
  }
  // Review state lives in EpisodeReview (keyed by collectionId); a missing row means PENDING.
  if (f.status && f.status !== "ALL") {
    if (f.status === "PENDING") {
      const notPending = await prisma.episodeReview.findMany({ where: { status: { not: "PENDING" } }, select: { collectionId: true } });
      and.push({ id: { notIn: notPending.map((r) => r.collectionId) } });
    } else {
      const rows = await prisma.episodeReview.findMany({ where: { status: f.status }, select: { collectionId: true } });
      and.push({ id: { in: rows.map((r) => r.collectionId) } });
    }
  }
  if (f.assignee) {
    if (f.assignee === "none") {
      const assigned = await prisma.episodeReview.findMany({ where: { assigneeId: { not: null } }, select: { collectionId: true } });
      and.push({ id: { notIn: assigned.map((r) => r.collectionId) } });
    } else {
      const who = f.assignee === "me" ? staff.id : f.assignee;
      const rows = await prisma.episodeReview.findMany({ where: { assigneeId: who }, select: { collectionId: true } });
      and.push({ id: { in: rows.map((r) => r.collectionId) } });
    }
  }
  const where = { AND: and };
  const page = Math.max(1, f.page ?? 1);
  const [total, rows] = await Promise.all([
    prisma.skillCollectionSession.count({ where }),
    prisma.skillCollectionSession.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { user: { select: { id: true, name: true, email: true } }, skill: { select: { slug: true, name: true, category: true } } },
    }),
  ]);
  const reviews = await reviewsFor(rows.map((r) => r.id));
  const pipeline = await artifactsFor(rows.map((r) => r.id));
  const annCounts = await prisma.episodeAnnotation.groupBy({ by: ["collectionId"], where: { collectionId: { in: rows.map((r) => r.id) } }, _count: true });
  const ann = new Map(annCounts.map((a) => [a.collectionId, a._count]));
  return { total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), rows: rows.map((r) => ({ ...r, review: reviews.get(r.id) ?? null, annotations: ann.get(r.id) ?? 0, pipeline: pipeline.get(r.id) ?? ("PENDING" as PipelineStatus) })) };
}

export async function filterOptions(staff: Staff) {
  const uw = await collectorWhere(staff);
  const [collectors, skills, staffList] = await Promise.all([
    prisma.user.findMany({ where: { ...uw, skillCollections: { some: UPLOADED } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.skillDefinition.findMany({ where: { collections: { some: UPLOADED } }, select: { slug: true, name: true }, orderBy: { name: "asc" } }),
    prisma.staffUser.findMany({ where: { active: true }, select: { id: true, name: true, role: true }, orderBy: { name: "asc" } }),
  ]);
  return { collectors, skills, staff: staffList };
}

export async function listCollectors(staff: Staff, q?: string) {
  const uw = await collectorWhere(staff);
  const users = await prisma.user.findMany({
    where: { ...uw, ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] } : {}) },
    select: { id: true, name: true, email: true, createdAt: true },
    orderBy: { name: "asc" },
    take: 500,
  });
  const ids = users.map((u) => u.id);
  const [stats, last, collections] = await Promise.all([
    prisma.skillCollectionSession.groupBy({ by: ["userId"], where: { userId: { in: ids }, videoUrl: { not: null } }, _count: true, _sum: { durationSec: true, sizeBytes: true } }),
    prisma.skillCollectionSession.groupBy({ by: ["userId"], where: { userId: { in: ids }, ...UPLOADED }, _max: { createdAt: true } }),
    prisma.skillCollectionSession.findMany({ where: { userId: { in: ids }, videoUrl: { not: null } }, select: { id: true, userId: true } }),
  ]);
  const reviews = await prisma.episodeReview.findMany({ where: { collectionId: { in: collections.map((c) => c.id) } }, select: { collectionId: true, status: true } });
  const owner = new Map(collections.map((c) => [c.id, c.userId]));
  const approved = new Map<string, number>();
  const rejected = new Map<string, number>();
  for (const r of reviews) {
    const u = owner.get(r.collectionId)!;
    if (r.status === "APPROVED") approved.set(u, (approved.get(u) ?? 0) + 1);
    if (r.status === "REJECTED" || r.status === "NEEDS_RERECORD") rejected.set(u, (rejected.get(u) ?? 0) + 1);
  }
  const s = new Map(stats.map((x) => [x.userId, x]));
  const l = new Map(last.map((x) => [x.userId, x._max.createdAt]));
  return users
    .map((u) => ({
      ...u,
      episodes: s.get(u.id)?._count ?? 0,
      seconds: s.get(u.id)?._sum.durationSec ?? 0,
      bytes: s.get(u.id)?._sum.sizeBytes ?? 0,
      lastUpload: l.get(u.id) ?? null,
      approved: approved.get(u.id) ?? 0,
      rejected: rejected.get(u.id) ?? 0,
    }))
    .sort((a, b) => b.episodes - a.episodes || a.name.localeCompare(b.name));
}
