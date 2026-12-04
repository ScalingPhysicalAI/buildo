"use client";

import { MessageSquareText, UserPlus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "@/lib/api";
import { fmtBytes, fmtDuration, fmtRelative } from "@/lib/format";
import type { ReviewStatus } from "@/lib/review";

import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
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
  assignee: { id: string; name: string } | null;
  annotations: number;
}

export function EpisodesTable({
  rows,
  staff,
  canAssign,
  hideCollector,
}: {
  rows: EpisodeRow[];
  staff: { id: string; name: string }[];
  canAssign: boolean;
  hideCollector?: boolean;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [assignee, setAssignee] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const all = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggle = (id: string) => setSelected((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));

  return (
    <div className="card overflow-hidden">
      {canAssign && selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-accent-soft/60 px-4 py-2.5 text-sm">
          <span className="font-semibold">{selected.size} selected</span>
          <span className="text-muted">→ allot for verification to</span>
          <select className="input h-8 w-auto py-0" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            <option value="">Choose…</option>
            <option value="__none">Nobody (unassign)</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            variant="primary"
            disabled={!assignee}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              setMsg(null);
              try {
                const r = await api<{ assigned: number; skipped: number }>("/api/episodes/assign", {
                  body: { collectionIds: [...selected], assigneeId: assignee === "__none" ? null : assignee },
                });
                setMsg(`${r.assigned} assigned${r.skipped ? `, ${r.skipped} skipped (that person can't see those collectors; grant access in Team first)` : ""}.`);
                setSelected(new Set());
                router.refresh();
              } catch (e) {
                setMsg((e as Error).message);
              }
              setBusy(false);
            }}
          >
            <UserPlus className="size-3.5" /> Assign
          </Button>
        </div>
      )}
      {msg && <div className="border-b border-line px-4 py-2 text-sm text-muted">{msg}</div>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-[11px] tracking-wider text-muted uppercase">
              {canAssign && (
                <th className="w-10 py-2.5 pl-4">
                  <input type="checkbox" aria-label="Select all" checked={all} onChange={() => setSelected(all ? new Set() : new Set(rows.map((r) => r.id)))} />
                </th>
              )}
              <th className="py-2.5 pl-4 font-semibold">Episode</th>
              {!hideCollector && <th className="py-2.5 font-semibold">Collector</th>}
              <th className="py-2.5 font-semibold">Length</th>
              <th className="py-2.5 font-semibold">Status</th>
              <th className="py-2.5 font-semibold">Reviewer</th>
              <th className="py-2.5 pr-4 text-right font-semibold">Uploaded</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.id} className="group transition hover:bg-bg-alt/50">
                {canAssign && (
                  <td className="py-3 pl-4">
                    <input type="checkbox" aria-label={`Select ${r.id}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                  </td>
                )}
                <td className="py-3 pl-4">
                  <Link href={`/episodes/${r.id}`} className="block">
                    <div className="font-semibold group-hover:text-accent">{r.skill.name}</div>
                    <div className="flex items-center gap-2 text-xs text-muted">
                      <span className="font-mono">{r.id.slice(-8)}</span>
                      <span>{r.skill.category}</span>
                      {r.annotations > 0 && (
                        <span className="inline-flex items-center gap-0.5">
                          <MessageSquareText className="size-3" />
                          {r.annotations}
                        </span>
                      )}
                    </div>
                  </Link>
                </td>
                {!hideCollector && (
                  <td className="py-3">
                    <Link href={`/collectors/${r.user.id}`} className="flex items-center gap-2 hover:text-accent">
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
                <td className="py-3 text-muted">{r.assignee?.name ?? "—"}</td>
                <td className="py-3 pr-4 text-right whitespace-nowrap text-muted">{fmtRelative(r.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
