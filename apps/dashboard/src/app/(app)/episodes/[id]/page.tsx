import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { EpisodeWorkspace } from "@/components/episode/EpisodeWorkspace";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { EpisodeStatus } from "@/components/ui/EpisodeStatus";
import { fmtDate, fmtDuration } from "@/lib/format";
import { getAccessibleCollection, isSuper } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffPage } from "@/server/auth";
import { prisma } from "@/server/db";
import { HttpError } from "@/server/http";

export const metadata = { title: "Episode" };

export default async function EpisodePage({ params }: { params: Promise<{ id: string }> }) {
  const { staff } = await requireStaffPage();
  const { id } = await params;
  let c;
  try {
    c = await getAccessibleCollection(staff, id);
  } catch (e) {
    if (e instanceof HttpError) notFound();
    throw e;
  }
  if (!c.videoUrl) notFound(); // only fully uploaded episodes are viewable
  await audit(staff.id, "episode.view", { targetType: "collection", targetId: id, detail: { collectorId: c.userId } });

  const superAdmin = isSuper(staff);
  const [review, annotations, providers, staffList, artifact] = await Promise.all([
    prisma.episodeReview.findUnique({ where: { collectionId: id }, include: { reviewer: { select: { name: true } } } }),
    prisma.episodeAnnotation.findMany({ where: { collectionId: id }, orderBy: { startMs: "asc" }, include: { author: { select: { id: true, name: true } } } }),
    prisma.sttProvider.findMany({ where: { enabled: true }, select: { id: true, name: true, kind: true }, orderBy: { name: "asc" } }),
    superAdmin ? prisma.staffUser.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : [],
    prisma.episodeArtifact.findUnique({ where: { collectionId: id }, select: { status: true } }),
  ]);
  const pipeline = artifact?.status ?? "PENDING";

  return (
    <>
      <Link href="/episodes" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Episodes
      </Link>
      <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h1 className="font-display text-[34px] leading-none tracking-wide">{c.skill.name}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-muted">
            <Link href={`/collectors/${c.user.id}`} className="inline-flex items-center gap-1.5 hover:text-ink">
              <Avatar name={c.user.name} size={20} /> {c.user.name}
            </Link>
            <span>·</span>
            <span>{fmtDate(c.createdAt)}</span>
            <span>·</span>
            <span>{fmtDuration(c.durationSec)}</span>
            <Badge>{c.skill.category}</Badge>
            <span className="font-mono text-xs">{c.id}</span>
          </div>
        </div>
        <div className="ml-auto">
          <EpisodeStatus pipeline={pipeline} review={review?.status} />
        </div>
      </div>
      <EpisodeWorkspace
        episodeId={id}
        viewer={{ id: staff.id, name: staff.name, email: staff.email }}
        superAdmin={superAdmin}
        canAnnotate={superAdmin || staff.canAnnotate}
        canReview={superAdmin || staff.canReview}
        review={{
          status: review?.status ?? "PENDING",
          note: review?.note ?? null,
          qualityScore: review?.qualityScore ?? null,
          assigneeId: review?.assigneeId ?? null,
          reviewer: review?.reviewer ?? null,
          reviewedAt: review?.reviewedAt?.toISOString() ?? null,
        }}
        staff={staffList}
        initialAnnotations={annotations.map((a) => ({ ...a, createdAt: undefined, updatedAt: undefined }))}
        providers={providers}
      />
    </>
  );
}
