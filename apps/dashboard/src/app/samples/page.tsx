import Link from "next/link";
import { connection } from "next/server";

import { PublicShell } from "@/components/public/PublicShell";
import { fmtDuration } from "@/lib/format";
import { When } from "@/components/ui/When";
import { publicSamples, type PublicSample } from "@/server/samples";

export const metadata = { title: "Sample recordings" };

// Public list of the sample recordings (server/samples.ts decides which).
// Only safe fields reach the page: skill, date, length and which streams it has.

/** "2 CAM · 2 GLOVE · MIC" */
function streams(s: PublicSample) {
  const m = s.manifest;
  const cams = (["left", "right"] as const).filter((k) => m.video[k].count > 0).length;
  const gloves = (["left", "right"] as const).filter((k) => m.gloves[k].count > 0).length;
  const mic = Object.keys(m.audio ?? {}).length > 0;
  return [cams && `${cams} CAM`, gloves && `${gloves} GLOVE`, mic && "MIC"].filter(Boolean).join(" · ");
}

export default async function SamplesPage() {
  await connection(); // always the current samples, never a build-time copy
  const samples = await publicSamples();
  return (
    <PublicShell>
      <section className="pt-8 pb-5">
        <h1 className="text-[32px] leading-10 font-semibold">Samples</h1>
      </section>

      {samples.length === 0 ? (
        <div className="card px-4 py-10 text-sm text-muted">No samples</div>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-line-strong bg-surface-2 text-left font-mono text-[11px] tracking-wide text-muted uppercase">
                <th className="w-10 py-2 pl-4 font-medium">#</th>
                <th className="py-2 font-medium">Skill</th>
                <th className="py-2 font-medium">Use case</th>
                <th className="py-2 font-medium">Recorded</th>
                <th className="py-2 text-right font-medium">Length</th>
                <th className="py-2 pr-4 text-right font-medium">Streams</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {samples.map((s, i) => (
                <tr key={s.id} className="group relative transition-colors hover:bg-bg-alt">
                  <td className="py-2.5 pl-4 font-mono text-[12px] text-faint tabular-nums">{String(i + 1).padStart(2, "0")}</td>
                  <td className="py-2.5">
                    <Link href={`/samples/${s.id}`} className="font-medium after:absolute after:inset-0 group-hover:text-accent-text">
                      {s.skill.name}
                    </Link>
                    {s.skill.summary && <div className="line-clamp-1 text-[13px] text-muted">{s.skill.summary}</div>}
                  </td>
                  <td className="py-2.5 text-muted">{s.skill.group?.title ?? s.skill.category}</td>
                  <td className="py-2.5 font-mono text-[12px] text-muted">
                    <When at={s.createdAt} />
                  </td>
                  <td className="py-2.5 text-right font-mono text-[12px] tabular-nums">{fmtDuration(s.durationSec ?? s.manifest.durationSec)}</td>
                  <td className="py-2.5 pr-4 text-right font-mono text-[11px] text-muted">{streams(s)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </PublicShell>
  );
}
