import Link from "next/link";

import { BackLink } from "@/components/nav/BackLink";
import { notFound } from "next/navigation";

import { EpisodeWorkspace } from "@/components/episode/EpisodeWorkspace";
import { isPreviewFile } from "@/components/episodes/toRows";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { EpisodeStatus } from "@/components/ui/EpisodeStatus";
import { BRAND } from "@/lib/brand";
import { fmtDuration } from "@/lib/format";
import { When } from "@/components/ui/When";
import { getAccessibleCollection, isSuper } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffPage } from "@/server/auth";
import { DASHBOARD, prisma } from "@/server/db";
import { HttpError } from "@/server/http";
import { listEpisodes } from "@/server/queries";
import { DeleteEpisode } from "@/components/episode/DeleteEpisode";
import { PublicSampleToggle } from "@/components/episode/PublicSampleToggle";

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
  const [review, artifact, queue, pick] = await Promise.all([
    prisma.episodeReview.findUnique({ where: { dashboard_collectionId: { dashboard: DASHBOARD, collectionId: id } }, include: { reviewer: { select: { name: true } } } }),
    prisma.episodeArtifact.findUnique({ where: { collectionId: id }, select: { status: true } }),
    // For admins: what to open after this one (oldest waiting first, like the queue).
    superAdmin ? null : listEpisodes(staff, { status: "PENDING", oldestFirst: true }),
    // Is it on this dashboard's public samples page?
    prisma.publicSample.findFirst({ where: { collectionId: id }, select: { id: true } }),
  ]);
  // Super admins can make a prepared Preview recording a public sample (here and in the Share menu).
  const canPublish = superAdmin && isPreviewFile(c.fileName) && (artifact?.status ?? "PENDING") === "READY";
  const nextId = queue ? (queue.rows.find((r) => r.id !== id)?.id ?? null) : undefined;
  const pipeline = artifact?.status ?? "PENDING";

  return (
    <>
      <BackLink href={superAdmin ? "/episodes" : "/queue"} label={superAdmin ? "Episodes" : "Review queue"} className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-ink" />
      <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h1 className="font-display text-[34px] leading-none tracking-wide">{c.skill.name}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-muted">
            <Link href={`/collectors/${c.user.id}`} className="inline-flex items-center gap-1.5 hover:text-ink">
              <Avatar name={c.user.name} size={20} /> {c.user.name}
            </Link>
            <span>·</span>
            <When at={c.createdAt} />
            <span>·</span>
            <span>{fmtDuration(c.durationSec)}</span>
            <Badge>{c.skill.category}</Badge>
            {isPreviewFile(c.fileName) && <Badge tone="info">Preview recording</Badge>}
            <span className="font-mono text-xs">{c.id}</span>
          </div>
        </div>
        <div className="ml-auto flex flex-col items-end gap-2">
          <EpisodeStatus pipeline={pipeline} review={review?.status} />
          {pick && <Badge tone="info">On public samples</Badge>}
          {canPublish && (
            <PublicSampleToggle episodeId={id} isPublic={!!pick} />
          )}
          {(BRAND.ownsCollectorApp || superAdmin) && <DeleteEpisode episodeId={id} backHref={superAdmin ? "/episodes" : "/queue"} />}
        </div>
      </div>
      <EpisodeWorkspace
        episodeId={id}
        viewer={{ id: staff.id, name: staff.name, email: staff.email }}
        superAdmin={superAdmin}
        nextId={nextId}
        publicSample={canPublish ? { isPublic: !!pick } : undefined}
        review={{
          status: review?.status ?? "PENDING",
          note: review?.note ?? null,
          qualityScore: review?.qualityScore ?? null,
          reviewer: review?.reviewer ?? null,
          reviewedAt: review?.reviewedAt?.toISOString() ?? null,
        }}
      />
    </>
  );
}
