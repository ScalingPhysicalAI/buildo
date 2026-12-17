import Link from "next/link";

import { fmtBytes, fmtDuration } from "@/lib/format";
import { When } from "@/components/ui/When";
import type { ReviewStatus } from "@/lib/review";

import { Avatar } from "../ui/Avatar";
import { EpisodeStatus, type PipelineStatus } from "../ui/EpisodeStatus";

export interface EpisodeRow {
  id: string;
  createdAt: string;
  durationSec: number | null;
  sizeBytes: number | null;
  pipeline: PipelineStatus;
  user: { id: string; name: string; email: string };
  skill: { name: string; category: string };
  status: ReviewStatus | null;
  reviewer: { id: string; name: string } | null;
  /** Recorded on the app's Preview screen (unencrypted test mode). */
  preview: boolean;
}

export function EpisodesTable({ rows, hideCollector, hideReviewer }: { rows: EpisodeRow[]; hideCollector?: boolean; hideReviewer?: boolean }) {
  return (
    <div className="card overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-line text-left text-xs text-muted">
            <th className="py-2.5 pl-4 font-semibold">Episode</th>
            {!hideCollector && <th className="py-2.5 font-semibold">Collector</th>}
            <th className="py-2.5 font-semibold">Length</th>
            <th className="py-2.5 font-semibold">Status</th>
            {!hideReviewer && <th className="py-2.5 font-semibold">Reviewed by</th>}
            <th className="py-2.5 pr-4 text-right font-semibold">Uploaded</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.id} className="group transition hover:bg-bg-alt/50">
              <td className="py-3 pl-4">
                {/* The name opens the full-screen viewer; review and details are one click away. */}
                <Link href={`/view/${r.id}`} className="font-semibold group-hover:text-accent-text hover:underline" title="Open full screen">
                  {r.skill.name}
                </Link>
                <div className="flex items-center gap-2 text-xs text-muted">
                  <span className="font-mono">{r.id.slice(-8)}</span>
                  <span>{r.skill.category}</span>
                  {r.preview && <span className="rounded bg-info-soft px-1 text-[10px] font-semibold text-info">PREVIEW</span>}
                  <Link href={`/episodes/${r.id}`} className="font-semibold text-accent-text hover:underline">
                    Review &amp; details
                  </Link>
                </div>
              </td>
              {!hideCollector && (
                <td className="py-3">
                  <Link href={`/collectors/${r.user.id}`} className="flex items-center gap-2 hover:text-accent-text">
                    <Avatar name={r.user.name} size={24} />
                    <span className="truncate">{r.user.name}</span>
                  </Link>
                </td>
              )}
              <td className="py-3 whitespace-nowrap">
                {fmtDuration(r.durationSec)}
                <div className="text-xs text-muted">{fmtBytes(r.sizeBytes)}</div>
              </td>
              <td className="py-3">
                <EpisodeStatus pipeline={r.pipeline} review={r.status} />
              </td>
              {!hideReviewer && <td className="py-3 text-muted">{r.reviewer?.name ?? "—"}</td>}
              <td className="py-3 pr-4 text-right whitespace-nowrap text-muted"><When at={r.createdAt} relative /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
