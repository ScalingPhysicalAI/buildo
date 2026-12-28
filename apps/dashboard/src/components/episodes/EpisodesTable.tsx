import Link from "next/link";

import { fmtBytes, fmtDuration } from "@/lib/format";
import { When } from "@/components/ui/When";
import type { ReviewStatus } from "@/lib/review";

import { Avatar } from "../ui/Avatar";
import { Badge } from "../ui/Badge";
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
          <tr className="border-b border-line-strong bg-surface-2 text-left font-mono text-[11px] tracking-wide text-muted uppercase">
            <th className="py-2 pl-4 font-medium">Episode</th>
            {!hideCollector && <th className="py-2 font-medium">Collector</th>}
            <th className="py-2 font-medium">Length</th>
            <th className="py-2 font-medium">Status</th>
            {!hideReviewer && <th className="py-2 font-medium">Reviewed by</th>}
            <th className="py-2 pr-4 text-right font-medium">Uploaded</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.id} className="transition-colors hover:bg-bg-alt">
              <td className="py-2 pl-4">
                <Link href={`/episodes/${r.id}`} className="font-medium hover:text-accent-text">
                  {r.skill.name}
                </Link>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-faint">{r.id.slice(-8)}</span>
                  {r.preview && <Badge tone="info">Preview</Badge>}
                </div>
              </td>
              {!hideCollector && (
                <td className="py-2">
                  <Link href={`/collectors/${r.user.id}`} className="flex items-center gap-2 hover:text-accent-text">
                    <Avatar name={r.user.name} size={24} />
                    <span className="truncate">{r.user.name}</span>
                  </Link>
                </td>
              )}
              <td className="py-2 font-mono text-[12px] whitespace-nowrap tabular-nums">
                {fmtDuration(r.durationSec)}
                <div className="text-[11px] text-muted">{fmtBytes(r.sizeBytes)}</div>
              </td>
              <td className="py-2">
                <EpisodeStatus pipeline={r.pipeline} review={r.status} />
              </td>
              {!hideReviewer && <td className="py-2 text-muted">{r.reviewer?.name ?? "—"}</td>}
              <td className="py-2 pr-4 text-right font-mono text-[12px] whitespace-nowrap text-muted"><When at={r.createdAt} relative /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
