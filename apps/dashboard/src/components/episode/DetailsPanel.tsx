"use client";

import { fmtBytes, fmtClock, fmtDuration } from "@/lib/format";
import { When } from "@/components/ui/When";
import type { EpisodeManifest } from "@/server/episode-views";

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-1.5 text-[13px]">
      <span className="text-muted">{k}</span>
      <span className="text-right font-mono text-[12px] tabular-nums">{v}</span>
    </div>
  );
}

export function DetailsPanel({ m }: { m: EpisodeManifest }) {
  const d = m.decrypt;
  const vid = (s: "left" | "right") => {
    const v = d.video[s];
    return v.packets ? `${v.frames} frames · ${v.good}/${v.packets} packets` : "—";
  };
  return (
    <div className="space-y-5 p-4">
      <section>
        <h3 className="label">Recording</h3>
        <div className="divide-y divide-line">
          <Row k="Skill" v={m.skill.name} />
          <Row k="Environment" v={m.environment ?? "—"} />
          <Row k="Episode name" v={m.episodeName ?? "—"} />
          <Row k="Collector" v={m.collector.name} />
          <Row k="Uploaded" v={<When at={m.createdAt} />} />
          <Row k="Length" v={fmtDuration(m.durationSec)} />
          <Row k="Archive" v={fmtBytes(m.sizeBytes)} />
          <Row k="Resolution" v={m.video.left.width ? `${m.video.left.width}×${m.video.left.height}` : "—"} />
        </div>
      </section>

      {m.source === "preview" ? (
        <section>
          <h3 className="label">Preview recording</h3>
          <p className="text-[13px] text-muted">Unencrypted test-mode stream, shown as recorded.</p>
          <div className="mt-2 divide-y divide-line">
            <Row k="Left camera" v={d.video.left.frames ? `${d.video.left.frames} frames` : "—"} />
            <Row k="Right camera" v={d.video.right.frames ? `${d.video.right.frames} frames` : "—"} />
            <Row k="Left glove" v={d.gloves.left.present ? `${d.gloves.left.good} samples` : "—"} />
            <Row k="Right glove" v={d.gloves.right.present ? `${d.gloves.right.good} samples` : "—"} />
          </div>
        </section>
      ) : (
      <section>
        <h3 className="label">Integrity check</h3>
        <div className="divide-y divide-line">
          <Row k="Glasses key" v={d.glassesPair !== null ? `pair #${d.glassesPair}` : "no match"} />
          <Row k="Gloves key" v={[d.glovesPair.left, d.glovesPair.right].some((x) => x !== null) ? `L #${d.glovesPair.left ?? "—"} · R #${d.glovesPair.right ?? "—"}` : "—"} />
          <Row k="Data messages" v={`${d.data.good} verified${d.data.bad ? ` · ${d.data.bad} rejected` : ""}`} />
          <Row k="Left camera" v={vid("left")} />
          <Row k="Right camera" v={vid("right")} />
          <Row k="Left glove" v={d.gloves.left.present ? `${d.gloves.left.good} samples${d.gloves.left.bad ? ` · ${d.gloves.left.bad} rejected` : ""}` : "—"} />
          <Row k="Right glove" v={d.gloves.right.present ? `${d.gloves.right.good} samples${d.gloves.right.bad ? ` · ${d.gloves.right.bad} rejected` : ""}` : "—"} />
          <Row k="Hand detections" v={`L ${m.detections.left.length} · R ${m.detections.right.length}`} />
        </div>
      </section>
      )}

      {d.warnings.length > 0 && (
        <section className="border-l-[3px] border-l-warn bg-warn-soft p-3">
          <h3 className="mb-1 text-sm font-medium text-warn">Warnings</h3>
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
