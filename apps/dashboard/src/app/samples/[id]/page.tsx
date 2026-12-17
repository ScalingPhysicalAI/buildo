import { randomBytes } from "node:crypto";

import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { ViewerApp } from "@/components/viewer/ViewerApp";
import { fmtDuration } from "@/lib/format";
import { When } from "@/components/ui/When";
import { audit } from "@/server/audit";
import { HttpError } from "@/server/http";
import { publicSample, type PublicSample } from "@/server/samples";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ t?: string }> };

async function find(id: string): Promise<PublicSample> {
  try {
    return await publicSample(id);
  } catch (e) {
    if (e instanceof HttpError) notFound();
    throw e;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return { title: `Sample · ${(await find(id)).skill.name}` };
}

// A public sample, full screen: /samples/<id>?t=<seconds>. No sign-in. Only
// the current public samples open (server/samples.ts); any other id is 404,
// including a staff-only episode's. Each open is in the audit log (no staff,
// with the visitor's IP and a visit code that is also drawn in the video's
// watermark, so a leaked recording can be traced back to the visit).
export default async function SampleViewerPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { t } = await searchParams;
  const s = await find(id);
  const h = await headers();
  const visitCode = randomBytes(4).toString("hex").toUpperCase();
  await audit(null, "sample.view", {
    targetType: "collection",
    targetId: id,
    ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip"),
    detail: { visitCode, userAgent: h.get("user-agent")?.slice(0, 300) ?? null },
  });
  const startSec = Number(t);
  return (
    <ViewerApp
      episodeId={id}
      startAtMs={Number.isFinite(startSec) && startSec > 0 ? startSec * 1000 : 0}
      viewer={null}
      visitCode={visitCode}
      title={s.skill.name}
      subtitle={<>{s.skill.group?.title ?? s.skill.category} · <When at={s.createdAt} /> · {fmtDuration(s.durationSec ?? s.manifest.durationSec)}</>}
    />
  );
}
