"use client";

import { ClipboardList, Layers, ListChecks } from "lucide-react";

import type { EpisodeManifest } from "@/server/episode-views";

import { EmptyNote, Panel } from "./Panel";

/** What this episode was recorded for: the app group, the skill, and the process the collector was given. */
export function WorkflowPanel({ n, manifest, className }: { n?: number; manifest: EpisodeManifest; className?: string }) {
  const s = manifest.skill;
  const steps = (s.instructions ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, "").trim())
    .filter(Boolean);
  const numbered = steps.length > 1;

  return (
    <Panel id="workflow" n={n} title="Workflow" hint="what this episode was recorded for" className={className} bodyClassName="overflow-y-auto">
      <div className="flex flex-col gap-4 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field icon={<Layers className="size-3.5" />} label="Use case" value={s.group?.title ?? s.category} />
          <Field icon={<ListChecks className="size-3.5" />} label="Skill" value={s.name} />
        </div>
        {s.summary ? <p className="text-sm leading-relaxed text-muted">{s.summary}</p> : null}
        <div>
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-muted uppercase">
            <ClipboardList className="size-3.5" /> Process given to the collector
          </div>
          {!steps.length ? (
            <EmptyNote>No instructions were written for this skill.</EmptyNote>
          ) : numbered ? (
            <ol className="flex flex-col gap-2">
              {steps.map((step, i) => (
                <li key={i} className="flex gap-2.5 text-sm leading-relaxed text-ink">
                  <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] font-bold text-accent">{i + 1}</span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm leading-relaxed whitespace-pre-line text-ink">{s.instructions}</p>
          )}
        </div>
      </div>
    </Panel>
  );
}

function Field({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-lg border border-line bg-bg-alt px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-muted uppercase">
        {icon} {label}
      </div>
      <div className="mt-1 text-sm font-semibold text-ink">{value}</div>
    </div>
  );
}
