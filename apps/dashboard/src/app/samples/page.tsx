import { ArrowRight, AudioLines, Camera, Film, Hand } from "lucide-react";
import Link from "next/link";
import { connection } from "next/server";

import { PublicShell } from "@/components/public/PublicShell";
import { fmtDate, fmtDuration } from "@/lib/format";
import { gateFor, readSession } from "@/server/auth";
import { publicSamples, SAMPLE_COUNT, type PublicSample } from "@/server/samples";

export const metadata = { title: "Sample recordings" };

// Public list of the sample recordings (server/samples.ts decides which).
// Only safe fields reach the page: skill, date, length and which streams it has.

function streams(s: PublicSample) {
  const m = s.manifest;
  const cams = (["left", "right"] as const).filter((k) => m.video[k].count > 0).length;
  const gloves = (["left", "right"] as const).filter((k) => m.gloves[k].count > 0).length;
  const mic = Object.keys(m.audio ?? {}).length > 0;
  return [
    cams ? { icon: Camera, label: cams === 2 ? "Stereo cameras" : "1 camera" } : null,
    gloves ? { icon: Hand, label: gloves === 2 ? "Both gloves" : "1 glove" } : null,
    mic ? { icon: AudioLines, label: "Microphone" } : null,
  ].filter((x) => x !== null);
}

export default async function SamplesPage() {
  await connection(); // always the current samples, never a build-time copy
  const [session, samples] = await Promise.all([readSession(), publicSamples()]);
  return (
    <PublicShell signedIn={gateFor(session) === "ok"}>
      <section className="pt-8 pb-6">
        <div className="font-mono text-[11px] tracking-[0.2em] text-accent uppercase">Public samples</div>
        <h1 className="mt-2 font-display text-4xl tracking-wide uppercase sm:text-5xl">The data we collect</h1>
        <p className="mt-3 max-w-2xl text-sm text-muted sm:text-base">
          The {SAMPLE_COUNT} latest recordings made in the app&apos;s Preview mode. Open one to watch every stream full screen, exactly as our reviewers see
          it. No sign-in needed, and each one has a link you can share.
        </p>
      </section>

      {samples.length === 0 ? (
        <div className="card flex flex-col items-center gap-2 p-10 text-center">
          <Film className="size-6 text-muted" />
          <div className="font-semibold">No sample recordings yet</div>
          <p className="max-w-sm text-sm text-muted">Samples show up here once a Preview recording has been uploaded from the app and prepared. Check back soon.</p>
        </div>
      ) : (
        <ol className="grid gap-3">
          {samples.map((s, i) => (
            <li key={s.id}>
              <Link href={`/samples/${s.id}`} className="card group flex flex-col gap-3 p-5 transition hover:border-accent sm:flex-row sm:items-center">
                <div className="font-display text-3xl leading-none text-accent tabular-nums sm:w-10">{String(i + 1).padStart(2, "0")}</div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-muted">{s.skill.group?.title ?? s.skill.category}</div>
                  <div className="font-display text-2xl leading-tight tracking-wide uppercase">{s.skill.name}</div>
                  {s.skill.summary && <p className="mt-0.5 line-clamp-2 text-sm text-muted">{s.skill.summary}</p>}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-muted">
                      {fmtDate(s.createdAt)} · {fmtDuration(s.durationSec ?? s.manifest.durationSec)}
                    </span>
                    {streams(s).map(({ icon: Icon, label }) => (
                      <span key={label} className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-muted">
                        <Icon className="size-3" /> {label}
                      </span>
                    ))}
                  </div>
                </div>
                <span className="inline-flex h-9 shrink-0 items-center gap-1.5 self-start rounded-lg bg-accent px-3 text-[13px] font-semibold text-accent-ink sm:self-center">
                  Watch full screen <ArrowRight className="size-3.5 transition group-hover:translate-x-0.5" />
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </PublicShell>
  );
}
