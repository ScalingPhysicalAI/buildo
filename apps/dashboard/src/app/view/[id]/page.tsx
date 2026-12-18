import { notFound } from "next/navigation";

import { ViewerApp } from "@/components/viewer/ViewerApp";
import { fmtDuration } from "@/lib/format";
import { When } from "@/components/ui/When";
import { isPreviewFile } from "@/components/episodes/toRows";
import { getAccessibleCollection, isSuper } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffPage } from "@/server/auth";
import { prisma } from "@/server/db";
import { HttpError } from "@/server/http";

export const metadata = { title: "Viewer" };

// The shareable full-screen viewer: /view/<episode id>?t=<seconds>.
// Same rules as the episode page: signed-in staff only (the proxy sends
// everyone else to sign-in and back here), the viewer must have access to
// this episode (otherwise 404), and every open is in the audit log.
export default async function ViewerPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ t?: string }> }) {
  const { staff } = await requireStaffPage();
  const { id } = await params;
  const { t } = await searchParams;
  let c;
  try {
    c = await getAccessibleCollection(staff, id);
  } catch (e) {
    if (e instanceof HttpError) notFound();
    throw e;
  }
  if (!c.videoUrl) notFound();
  await audit(staff.id, "episode.view", { targetType: "collection", targetId: id, detail: { collectorId: c.userId, via: "viewer" } });
  // Super admins: the Share menu can make a prepared Preview recording a public sample.
  let publicSample: { isPublic: boolean } | undefined;
  if (isSuper(staff) && isPreviewFile(c.fileName)) {
    const [artifact, pick] = await Promise.all([
      prisma.episodeArtifact.findUnique({ where: { collectionId: id }, select: { status: true } }),
      prisma.publicSample.findFirst({ where: { collectionId: id }, select: { id: true } }),
    ]);
    if (artifact?.status === "READY") publicSample = { isPublic: !!pick };
  }
  const startSec = Number(t);
  return (
    <ViewerApp
      episodeId={id}
      startAtMs={Number.isFinite(startSec) && startSec > 0 ? startSec * 1000 : 0}
      viewer={{ email: staff.email }}
      title={c.skill.name}
      subtitle={<>{c.user.name} · <When at={c.createdAt} /> · {fmtDuration(c.durationSec)}</>}
      publicSample={publicSample}
    />
  );
}
