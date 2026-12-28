"use client";

import type { EpisodeManifest } from "@/server/episode-views";

import { EmptyNote, Panel } from "./Panel";

/** What this episode was recorded for: the app group, the skill, and the process the collector was given. */
export function WorkflowPanel({ manifest, className }: { manifest: EpisodeManifest; className?: string }) {
  const s = manifest.skill;
  const steps = (s.instructions ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, "").trim())
    .filter(Boolean);
  const numbered = steps.length > 1;

  return (
    <Panel id="workflow" title="Workflow" className={className} bodyClassName="overflow-y-auto">
      <div className="flex flex-col gap-4 p-3">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
          <dt className="label">Use case</dt>
          <dd className="text-ink">{s.group?.title ?? s.category}</dd>
          <dt className="label">Skill</dt>
          <dd className="text-ink">{s.name}</dd>
        </dl>
        {s.summary ? <p className="text-[13px] leading-relaxed text-muted">{s.summary}</p> : null}
        <div>
          <div className="label mb-2">Instructions</div>
          {!steps.length ? (
            <EmptyNote>No instructions</EmptyNote>
          ) : numbered ? (
            <ol className="flex flex-col gap-2">
              {steps.map((step, i) => (
                <li key={i} className="flex gap-2.5 text-[13px] leading-relaxed text-ink">
                  <span className="mt-px shrink-0 font-mono text-[11px] text-faint tabular-nums">{String(i + 1).padStart(2, "0")}</span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-[13px] leading-relaxed whitespace-pre-line text-ink">{s.instructions}</p>
          )}
        </div>
      </div>
    </Panel>
  );
}
