import { Cpu, ShieldCheck } from "lucide-react";
import Link from "next/link";

import { ProcessBatchButton, RetryButton } from "@/components/admin/PipelineControls";
import { EpisodeStatus, type PipelineStatus } from "@/components/ui/EpisodeStatus";
import { PageHeader } from "@/components/ui/PageHeader";
import { Stat } from "@/components/ui/Stat";
import { fmtRelative } from "@/lib/format";
import { requireStaffPage } from "@/server/auth";
import { prisma } from "@/server/db";

export const metadata = { title: "Data pipeline" };

export default async function PipelinePage() {
  await requireStaffPage({ superOnly: true });
  const [uploaded, byStatus, problems] = await Promise.all([
    prisma.skillCollectionSession.count({ where: { videoUrl: { not: null } } }),
    prisma.episodeArtifact.groupBy({ by: ["status"], _count: true }),
    prisma.episodeArtifact.findMany({
      where: { status: { in: ["FAILED", "NO_KEY", "PROCESSING"] } },
      orderBy: { updatedAt: "desc" },
      take: 50,
    }),
  ]);
  const count = Object.fromEntries(byStatus.map((b) => [b.status, b._count])) as Partial<Record<PipelineStatus, number>>;
  const tracked = byStatus.reduce((n, b) => n + b._count, 0);
  const notStarted = Math.max(0, uploaded - tracked);
  const collections = await prisma.skillCollectionSession.findMany({
    where: { id: { in: problems.map((p) => p.collectionId) } },
    select: { id: true, user: { select: { name: true } }, skill: { select: { name: true } } },
  });
  const info = new Map(collections.map((c) => [c.id, c]));

  return (
    <>
      <PageHeader
        title="Data pipeline"
        subtitle="Uploads are decrypted once by the backend, which is the only place device keys exist. This dashboard only ever receives the decrypted result."
        actions={<ProcessBatchButton disabled={notStarted + (count.PENDING ?? 0) + (count.FAILED ?? 0) === 0} />}
      />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Uploaded" value={uploaded} icon={Cpu} />
        <Stat label="Ready" value={count.READY ?? 0} icon={ShieldCheck} hint="viewable" />
        <Stat label="Waiting" value={notStarted + (count.PENDING ?? 0) + (count.PROCESSING ?? 0)} hint="queued or in progress" />
        <Stat label="Failed" value={count.FAILED ?? 0} hint="retried automatically" />
        <Stat label="No key" value={count.NO_KEY ?? 0} hint="pair missing from backend keys" />
      </div>

      <section className="card mt-4 overflow-hidden">
        <div className="border-b border-line px-5 py-3 font-semibold">Needs attention</div>
        <table className="w-full text-sm">
          <tbody className="divide-y divide-line">
            {problems.map((p) => {
              const c = info.get(p.collectionId);
              return (
                <tr key={p.collectionId} className="align-top">
                  <td className="py-3 pl-5">
                    <Link href={`/episodes/${p.collectionId}`} className="font-semibold hover:text-accent">
                      {c?.skill.name ?? p.collectionId}
                    </Link>
                    <div className="text-xs text-muted">
                      {c?.user.name} · <span className="font-mono">{p.collectionId.slice(-8)}</span> · {p.attempts} attempt{p.attempts === 1 ? "" : "s"} · {fmtRelative(p.updatedAt)}
                    </div>
                  </td>
                  <td className="py-3">
                    <EpisodeStatus pipeline={p.status as PipelineStatus} review={null} />
                  </td>
                  <td className="max-w-md py-3 text-xs text-muted">{p.error}</td>
                  <td className="py-3 pr-5 text-right">{p.status !== "PROCESSING" && <RetryButton id={p.collectionId} />}</td>
                </tr>
              );
            })}
            {!problems.length && (
              <tr>
                <td className="px-5 py-10 text-center text-sm text-muted">Nothing failing. New uploads are decrypted automatically within seconds of finishing.</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </>
  );
}
