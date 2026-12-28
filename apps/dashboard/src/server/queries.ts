import "server-only";

import type { Prisma, ReviewStatus } from "@prisma/client";

import type { Staff } from "./auth";
import { collectionWhere, collectorBase, collectorWhere, isSuper, visibleCollectorIds } from "./access";
import { DASHBOARD, prisma } from "./db";

// Read models for the pages. Every function takes the viewer and scopes its
// queries with collectionWhere/collectorWhere, so an admin's numbers only
// ever include the collectors on their team.

/** Only fully uploaded episodes are ever listed. */
const UPLOADED = { videoUrl: { not: null } } as const;
const DECIDED: ReviewStatus[] = ["APPROVED", "REJECTED", "NEEDS_RERECORD"];

export type PipelineStatus = "PENDING" | "PROCESSING" | "READY" | "FAILED" | "NO_KEY";

export async function artifactsFor(ids: string[]) {
  if (!ids.length) return new Map<string, PipelineStatus>();
  const rows = await prisma.episodeArtifact.findMany({ where: { collectionId: { in: ids } }, select: { collectionId: true, status: true } });
  return new Map(rows.map((r) => [r.collectionId, r.status as PipelineStatus]));
}

export async function reviewsFor(ids: string[]) {
  const rows = ids.length
    ? await prisma.episodeReview.findMany({ where: { collectionId: { in: ids } }, include: { reviewer: { select: { id: true, name: true } } } })
    : [];
  return new Map(rows.map((r) => [r.collectionId, r]));
}

/** Ids of decided episodes among the given ones (no review row = still to review). */
async function decidedIds(ids: string[]) {
  if (!ids.length) return new Set<string>();
  const rows = await prisma.episodeReview.findMany({ where: { collectionId: { in: ids }, status: { in: DECIDED } }, select: { collectionId: true } });
  return new Set(rows.map((r) => r.collectionId));
}

function last14Days(dates: Date[]) {
  const days: { day: string; count: number }[] = [];
  for (let i = 13; i >= 0; i--) days.push({ day: new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10), count: 0 });
  const idx = new Map(days.map((d, i) => [d.day, i]));
  for (const d of dates) {
    const i = idx.get(d.toISOString().slice(0, 10));
    if (i !== undefined) days[i].count++;
  }
  return days;
}

/** Super admin's home: what needs a decision from them, and how each team is doing. */
export async function superOverview() {
  const since14 = new Date(Date.now() - 14 * 86400_000);
  since14.setHours(0, 0, 0, 0);
  const week = new Date(Date.now() - 7 * 86400_000);

  const [episodes, agg, recentDates, admins, teamRows, uploadedByUser, failed, decidedWeek] = await Promise.all([
    prisma.skillCollectionSession.findMany({ where: UPLOADED, select: { id: true, userId: true, createdAt: true } }),
    prisma.skillCollectionSession.aggregate({ where: UPLOADED, _sum: { durationSec: true } }),
    prisma.skillCollectionSession.findMany({ where: { ...UPLOADED, createdAt: { gte: since14 } }, select: { createdAt: true } }),
    prisma.staffUser.findMany({ where: { role: "ADMIN" }, select: { id: true, name: true, active: true, lastLoginAt: true }, orderBy: { name: "asc" } }),
    prisma.collectorAssignment.findMany({ select: { staffId: true, collectorId: true } }),
    prisma.skillCollectionSession.groupBy({ by: ["userId"], where: UPLOADED, _count: true }),
    prisma.episodeArtifact.count({ where: { status: { in: ["FAILED", "NO_KEY"] } } }),
    prisma.episodeReview.groupBy({ by: ["reviewerId"], where: { status: { in: DECIDED }, reviewedAt: { gte: week } }, _count: true }),
  ]);

  const decided = await decidedIds(episodes.map((e) => e.id));
  const teamOf = new Map(teamRows.map((t) => [t.collectorId, t.staffId]));
  const backlog = new Map<string | null, { count: number; oldest: Date | null }>();
  for (const e of episodes) {
    if (decided.has(e.id)) continue;
    const owner = teamOf.get(e.userId) ?? null;
    const b = backlog.get(owner) ?? { count: 0, oldest: null };
    b.count++;
    if (!b.oldest || e.createdAt < b.oldest) b.oldest = e.createdAt;
    backlog.set(owner, b);
  }
  const teamSize = new Map<string, number>();
  for (const t of teamRows) teamSize.set(t.staffId, (teamSize.get(t.staffId) ?? 0) + 1);
  const doneBy = new Map(decidedWeek.map((d) => [d.reviewerId, d._count]));

  const collectorsWithData = new Set(uploadedByUser.map((u) => u.userId));
  // Same rule as the "No team" tab on /collectors: active collectors on no team.
  const unassignedCollectors = await prisma.user.count({
    where: { AND: [await collectorBase(), { id: { notIn: [...teamOf.keys()] }, bannedAt: null, deletedAt: null }] },
  });

  const recentRows = await prisma.skillCollectionSession.findMany({
    where: UPLOADED,
    orderBy: { createdAt: "desc" },
    take: 8,
    include: { user: { select: { id: true, name: true } }, skill: { select: { name: true } } },
  });
  const [reviewMap, artifactMap] = await Promise.all([reviewsFor(recentRows.map((r) => r.id)), artifactsFor(recentRows.map((r) => r.id))]);

  return {
    collectors: new Set([...collectorsWithData, ...teamOf.keys()]).size,
    episodes: episodes.length,
    hours: (agg._sum.durationSec ?? 0) / 3600,
    toReview: episodes.length - decided.size,
    approved: await countApproved(),
    failed,
    unassignedCollectors,
    unassignedBacklog: backlog.get(null) ?? { count: 0, oldest: null },
    teams: admins.map((a) => ({
      ...a,
      collectors: teamSize.get(a.id) ?? 0,
      toReview: backlog.get(a.id)?.count ?? 0,
      oldest: backlog.get(a.id)?.oldest ?? null,
      decidedThisWeek: doneBy.get(a.id) ?? 0,
    })),
    days: last14Days(recentDates.map((r) => r.createdAt)),
    recent: recentRows.map((r) => ({ ...r, review: reviewMap.get(r.id) ?? null, pipeline: artifactMap.get(r.id) ?? ("PENDING" as PipelineStatus) })),
  };
}

export interface EpisodeFilters {
  q?: string;
  status?: ReviewStatus;
  collector?: string;
  skill?: string;
  team?: string; // super admin only: an admin's id, or "none" for unassigned collectors
  oldestFirst?: boolean;
  page?: number;
}

export const PAGE_SIZE = 25;

export async function listEpisodes(staff: Staff, f: EpisodeFilters) {
  const cw = await collectionWhere(staff);
  const and: Prisma.SkillCollectionSessionWhereInput[] = [cw, UPLOADED];
  if (f.collector) and.push({ userId: f.collector });
  if (f.skill) and.push({ skill: { slug: f.skill } });
  if (f.team && isSuper(staff)) {
    if (f.team === "none") {
      const onTeams = await prisma.collectorAssignment.findMany({ select: { collectorId: true } });
      and.push({ userId: { notIn: onTeams.map((r) => r.collectorId) } });
    } else {
      const members = await prisma.collectorAssignment.findMany({ where: { staffId: f.team }, select: { collectorId: true } });
      and.push({ userId: { in: members.map((r) => r.collectorId) } });
    }
  }
  if (f.q) {
    and.push({
      OR: [
        { id: { contains: f.q } },
        { user: { name: { contains: f.q, mode: "insensitive" } } },
        { user: { email: { contains: f.q, mode: "insensitive" } } },
        { skill: { name: { contains: f.q, mode: "insensitive" } } },
      ],
    });
  }
  // Review state lives in EpisodeReview (keyed by collectionId); a missing row means PENDING.
  if (f.status) {
    const scoped = (await prisma.skillCollectionSession.findMany({ where: { AND: and }, select: { id: true } })).map((r) => r.id);
    if (f.status === "PENDING") {
      const done = await decidedIds(scoped);
      and.push({ id: { in: scoped.filter((id) => !done.has(id)) } });
    } else {
      const rows = await prisma.episodeReview.findMany({ where: { collectionId: { in: scoped }, status: f.status }, select: { collectionId: true } });
      and.push({ id: { in: rows.map((r) => r.collectionId) } });
    }
  }
  const where = { AND: and };
  const total = await prisma.skillCollectionSession.count({ where });
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // A page past the end (old link, filter changed) shows the last page, not "no recordings".
  const page = Math.min(pages, Math.max(1, f.page ?? 1));
  const rows = await prisma.skillCollectionSession.findMany({
    where,
    orderBy: { createdAt: f.oldestFirst ? "asc" : "desc" },
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    include: { user: { select: { id: true, name: true, email: true } }, skill: { select: { slug: true, name: true, category: true } } },
  });
  const [reviews, pipeline] = await Promise.all([reviewsFor(rows.map((r) => r.id)), artifactsFor(rows.map((r) => r.id))]);
  return {
    total,
    page,
    pages,
    rows: rows.map((r) => ({ ...r, review: reviews.get(r.id) ?? null, pipeline: pipeline.get(r.id) ?? ("PENDING" as PipelineStatus) })),
  };
}

/**
 * Uploaded episodes still waiting for a verdict, from the given collectors.
 * One SQL count (no row has a review, or its review is PENDING), so it stays
 * cheap however many episodes there are.
 */
export async function countToReview(collectorIds: string[]): Promise<number> {
  if (!collectorIds.length) return 0;
  const [row] = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n
    FROM "SkillCollectionSession" s
    LEFT JOIN "EpisodeReview" r ON r."collectionId" = s."id" AND r."dashboard" = ${DASHBOARD}::"Dashboard"
    WHERE s."videoUrl" IS NOT NULL
      AND s."userId" = ANY(${collectorIds})
      AND (r."status" IS NULL OR r."status" = 'PENDING')`;
  return Number(row?.n ?? 0);
}

/** The oldest episode from these collectors still waiting for a verdict, other than `except`. */
export async function nextToReview(collectorIds: string[], except: string): Promise<string | null> {
  if (!collectorIds.length) return null;
  const [row] = await prisma.$queryRaw<{ id: string }[]>`
    SELECT s."id"
    FROM "SkillCollectionSession" s
    LEFT JOIN "EpisodeReview" r ON r."collectionId" = s."id" AND r."dashboard" = ${DASHBOARD}::"Dashboard"
    WHERE s."videoUrl" IS NOT NULL
      AND s."userId" = ANY(${collectorIds})
      AND s."id" <> ${except}
      AND (r."status" IS NULL OR r."status" = 'PENDING')
    ORDER BY s."createdAt" ASC
    LIMIT 1`;
  return row?.id ?? null;
}

/** Approved episodes whose data still exists (a deleted episode keeps its review row). */
async function countApproved(): Promise<number> {
  const [row] = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n
    FROM "EpisodeReview" r
    JOIN "SkillCollectionSession" s ON s."id" = r."collectionId"
    WHERE r."dashboard" = ${DASHBOARD}::"Dashboard" AND r."status" = 'APPROVED' AND s."videoUrl" IS NOT NULL`;
  return Number(row?.n ?? 0);
}

/** Counts for an admin's queue header and nav badge. */
export async function queueSummary(staff: Staff) {
  const team = await visibleCollectorIds(staff);
  const week = new Date(Date.now() - 7 * 86400_000);
  const [toReview, mineThisWeek] = await Promise.all([
    team === "all" ? Promise.resolve(0) : countToReview(team),
    prisma.episodeReview.count({ where: { reviewerId: staff.id, status: { in: DECIDED }, reviewedAt: { gte: week } } }),
  ]);
  return { toReview, mineThisWeek, teamSize: team === "all" ? 0 : team.length };
}

export async function filterOptions(staff: Staff) {
  const [uw, cw] = await Promise.all([collectorWhere(staff), collectionWhere(staff)]);
  const [collectors, skills, admins] = await Promise.all([
    prisma.user.findMany({ where: { AND: [uw, { skillCollections: { some: UPLOADED } }] }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.skillDefinition.findMany({ where: { collections: { some: { ...cw, ...UPLOADED } } }, select: { slug: true, name: true }, orderBy: { name: "asc" } }),
    // Only a super admin needs the list of admins (team filter); admins never get it.
    isSuper(staff) ? prisma.staffUser.findMany({ where: { role: "ADMIN" }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : Promise.resolve([]),
  ]);
  return { collectors, skills, admins };
}

export type CollectorView = "all" | "unassigned" | "banned";

export async function listCollectors(staff: Staff, opts: { q?: string; view?: CollectorView; team?: string } = {}) {
  const uw = await collectorWhere(staff);
  const and: Prisma.UserWhereInput[] = [uw];
  if (isSuper(staff) && opts.team) {
    const members = await prisma.collectorAssignment.findMany({ where: { staffId: opts.team }, select: { collectorId: true } });
    and.push({ id: { in: members.map((m) => m.collectorId) } });
  }
  if (opts.q) and.push({ OR: [{ name: { contains: opts.q, mode: "insensitive" } }, { email: { contains: opts.q, mode: "insensitive" } }] });
  if (isSuper(staff) && opts.view === "unassigned") {
    const onTeams = await prisma.collectorAssignment.findMany({ select: { collectorId: true } });
    and.push({ id: { notIn: onTeams.map((r) => r.collectorId) }, deletedAt: null, bannedAt: null });
  }
  if (isSuper(staff) && opts.view === "banned") and.push({ OR: [{ bannedAt: { not: null } }, { deletedAt: { not: null } }] });

  const users = await prisma.user.findMany({
    where: { AND: and },
    select: { id: true, name: true, email: true, createdAt: true, bannedAt: true, deletedAt: true },
    orderBy: { name: "asc" },
    take: 500,
  });
  const ids = users.map((u) => u.id);
  const [collections, teams] = await Promise.all([
    prisma.skillCollectionSession.findMany({ where: { userId: { in: ids }, ...UPLOADED }, select: { id: true, userId: true, durationSec: true, createdAt: true } }),
    prisma.collectorAssignment.findMany({ where: { collectorId: { in: ids } }, select: { collectorId: true, staff: { select: { id: true, name: true } } } }),
  ]);
  const reviews = await prisma.episodeReview.findMany({ where: { collectionId: { in: collections.map((c) => c.id) } }, select: { collectionId: true, status: true } });
  const statusOf = new Map(reviews.map((r) => [r.collectionId, r.status]));
  const teamOf = new Map(teams.map((t) => [t.collectorId, t.staff]));

  const stats = new Map<string, { episodes: number; seconds: number; lastUpload: Date | null; toReview: number; approved: number; rejected: number; rerecord: number }>();
  for (const c of collections) {
    const s = stats.get(c.userId) ?? { episodes: 0, seconds: 0, lastUpload: null, toReview: 0, approved: 0, rejected: 0, rerecord: 0 };
    s.episodes++;
    s.seconds += c.durationSec ?? 0;
    if (!s.lastUpload || c.createdAt > s.lastUpload) s.lastUpload = c.createdAt;
    const st = statusOf.get(c.id) ?? "PENDING";
    if (st === "PENDING") s.toReview++;
    else if (st === "APPROVED") s.approved++;
    else if (st === "REJECTED") s.rejected++;
    else s.rerecord++;
    stats.set(c.userId, s);
  }
  const empty = { episodes: 0, seconds: 0, lastUpload: null, toReview: 0, approved: 0, rejected: 0, rerecord: 0 };
  return users
    .map((u) => ({ ...u, ...(stats.get(u.id) ?? empty), team: teamOf.get(u.id) ?? null }))
    .sort((a, b) => b.toReview - a.toReview || b.episodes - a.episodes || a.name.localeCompare(b.name));
}

