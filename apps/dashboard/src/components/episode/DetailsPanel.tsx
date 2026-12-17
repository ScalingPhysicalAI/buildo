"use client";

import { AlertTriangle, Eye, KeyRound, ShieldCheck } from "lucide-react";

import { fmtBytes, fmtClock, fmtDuration } from "@/lib/format";
import { When } from "@/components/ui/When";
import type { EpisodeManifest } from "@/server/episode-views";

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-1.5 text-sm">
      <span className="text-muted">{k}</span>
      <span className="text-right font-medium">{v}</span>
    </div>
  );
}

export function DetailsPanel({ m }: { m: EpisodeManifest }) {
  const d = m.decrypt;
  const vid = (s: "left" | "right") => {
    const v = d.video[s];
    return v.packets ? `${v.frames} frames · ${v.good}/${v.packets} pkts ok` : "—";
  };
  return (
    <div className="space-y-5 p-4">
      <section>
        <h3 className="label">Recording</h3>
        <div className="divide-y divide-line">
          <Row k="Skill" v={m.skill.name} />
          <Row k="Environment" v={m.environment ?? "—"} />
          <Row k="Episode name" v={<span className="font-mono text-xs">{m.episodeName ?? "—"}</span>} />
          <Row k="Collector" v={m.collector.name} />
          <Row k="Uploaded" v={<When at={m.createdAt} />} />
          <Row k="Length" v={fmtDuration(m.durationSec)} />
          <Row k="Archive" v={fmtBytes(m.sizeBytes)} />
          <Row k="Resolution" v={m.video.left.width ? `${m.video.left.width}×${m.video.left.height}` : "—"} />
        </div>
      </section>

      {m.source === "preview" ? (
        <section>
          <h3 className="label">
            <span className="inline-flex items-center gap-1.5">
              <Eye className="size-3.5 text-info" /> Preview recording
            </span>
          </h3>
          <p className="text-sm text-muted">
            Recorded on the app&apos;s Preview screen, with the glasses and gloves in their test mode. That stream isn&apos;t encrypted, so it&apos;s shown exactly as
            recorded; nothing was decrypted.
          </p>
          <div className="mt-2 divide-y divide-line">
            <Row k="Left camera" v={d.video.left.frames ? `${d.video.left.frames} frames` : "—"} />
            <Row k="Right camera" v={d.video.right.frames ? `${d.video.right.frames} frames` : "—"} />
            <Row k="Left glove" v={d.gloves.left.present ? `${d.gloves.left.good} samples` : "—"} />
            <Row k="Right glove" v={d.gloves.right.present ? `${d.gloves.right.good} samples` : "—"} />
          </div>
        </section>
      ) : (
      <section>
        <h3 className="label">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="size-3.5 text-ok" /> Integrity check
          </span>
        </h3>
        <div className="divide-y divide-line">
          <Row k="Glasses key" v={d.glassesPair !== null ? <span className="inline-flex items-center gap-1"><KeyRound className="size-3" />pair #{d.glassesPair}</span> : "no match"} />
          <Row k="Gloves key" v={[d.glovesPair.left, d.glovesPair.right].some((x) => x !== null) ? `L #${d.glovesPair.left ?? "—"} · R #${d.glovesPair.right ?? "—"}` : "—"} />
          <Row k="Data messages" v={`${d.data.good} verified${d.data.bad ? ` · ${d.data.bad} rejected` : ""}`} />
          <Row k="Left camera" v={vid("left")} />
          <Row k="Right camera" v={vid("right")} />
          <Row k="Left glove" v={d.gloves.left.present ? `${d.gloves.left.good} samples${d.gloves.left.bad ? ` · ${d.gloves.left.bad} rejected` : ""}` : "—"} />
          <Row k="Right glove" v={d.gloves.right.present ? `${d.gloves.right.good} samples${d.gloves.right.bad ? ` · ${d.gloves.right.bad} rejected` : ""}` : "—"} />
          <Row k="Hand detections" v={`L ${m.detections.left.length} · R ${m.detections.right.length}`} />
        </div>
        <p className="mt-2 text-[11px] leading-snug text-muted">
          Every record is authenticated (HMAC / SRTP auth tag) before it&apos;s decrypted on the server, in memory. Device keys never reach this browser.
        </p>
      </section>
      )}

      {d.warnings.length > 0 && (
        <section className="rounded-xl border border-warn/40 bg-warn-soft p-3">
          <h3 className="mb-1 flex items-center gap-1.5 text-sm font-semibold text-warn">
            <AlertTriangle className="size-4" /> Warnings
          </h3>
          <ul className="list-disc space-y-1 pl-5 text-xs">
            {d.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </section>
      )}

      {m.events.length > 0 && (
        <section>
          <h3 className="label">Device events</h3>
          <ul className="space-y-1 text-sm">
            {m.events.map((e, i) => (
              <li key={i} className="flex justify-between">
                <span className="font-mono text-xs text-muted">{fmtClock(e.tMs)}</span>
                <span>
                  {e.event}
                  {e.detail ? ` (${e.detail})` : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {m.boardSummary != null && (
        <details>
          <summary className="label cursor-pointer">Board stop summary</summary>
          <pre className="mt-2 overflow-x-auto rounded-lg bg-bg-alt p-2 text-[11px]">{JSON.stringify(m.boardSummary, null, 2)}</pre>
        </details>
      )}
    </div>
  );
}
