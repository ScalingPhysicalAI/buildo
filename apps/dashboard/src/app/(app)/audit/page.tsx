import Link from "next/link";

import { PageHeader } from "@/components/ui/PageHeader";
import { When } from "@/components/ui/When";
import { requireStaffPage } from "@/server/auth";
import { prisma } from "@/server/db";

export const metadata = { title: "Audit log" };

const PAGE = 100;
const TONE: Record<string, string> = {
  "auth.login_failed": "text-bad",
  "staff.disable": "text-warn",
  "collector.ban": "text-warn",
  "collector.erase": "text-bad",
};

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ action?: string; staff?: string; page?: string }> }) {
  await requireStaffPage({ superOnly: true });
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  const where = { ...(sp.action ? { action: { startsWith: sp.action } } : {}), ...(sp.staff ? { staffId: sp.staff } : {}) };
  const [rows, staff] = await Promise.all([
    prisma.staffAuditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE, take: PAGE + 1, include: { staff: { select: { name: true } } } }),
    prisma.staffUser.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const more = rows.length > PAGE;
  const q = (p: number) => `?${new URLSearchParams({ ...(sp.action ? { action: sp.action } : {}), ...(sp.staff ? { staff: sp.staff } : {}), page: String(p) })}`;
  return (
    <>
      <PageHeader title="Audit log" subtitle="Append-only record of sign-ins, every recording opened, every review, and every change to admins, teams and collector accounts." />
      <form className="card mb-3 flex flex-wrap gap-2 p-3">
        <select name="action" defaultValue={sp.action ?? ""} className="input w-auto">
          <option value="">All actions</option>
          <option value="auth.">Sign-ins</option>
          <option value="episode.">Episode views & reviews</option>
          <option value="staff.">Admin accounts</option>
          <option value="team.">Team changes</option>
          <option value="collector.">Collector bans & deletions</option>
          <option value="skill">Skills</option>
          <option value="pipeline.">Pipeline</option>
          <option value="sample.">Public samples</option>
          <option value="assignment.">Access grants (before teams)</option>
        </select>
        <select name="staff" defaultValue={sp.staff ?? ""} className="input w-auto">
          <option value="">Anyone</option>
          {staff.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <button className="rounded-[10px] bg-accent px-4 font-semibold text-accent-ink">Filter</button>
      </form>
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs text-muted">
              <th className="py-2.5 pl-4 font-semibold">When</th>
              <th className="py-2.5 font-semibold">Who</th>
              <th className="py-2.5 font-semibold">Action</th>
              <th className="py-2.5 font-semibold">Target</th>
              <th className="py-2.5 pr-4 font-semibold">IP</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line font-mono text-xs">
            {rows.slice(0, PAGE).map((r) => (
              <tr key={r.id} className="align-top">
                <td className="py-2 pl-4 whitespace-nowrap text-muted"><When at={r.createdAt} /></td>
                <td className="py-2 font-sans">{r.staff?.name ?? <span className="text-muted">{r.targetType === "email" ? r.targetId : r.action === "sample.view" ? "Public visitor" : "system"}</span>}</td>
                <td className={`py-2 ${TONE[r.action] ?? ""}`}>{r.action}</td>
                <td className="py-2">
                  {r.targetType === "collection" ? (
                    <Link href={`/episodes/${r.targetId}`} className="text-accent-text hover:underline">
                      {r.targetId?.slice(-10)}
                    </Link>
                  ) : r.targetId && r.targetType !== "email" ? (
                    <span className="text-muted">
                      {r.targetType}:{r.targetId.slice(-8)}
                    </span>
                  ) : null}
                  {r.detail != null && <div className="max-w-md truncate text-muted" title={JSON.stringify(r.detail)}>{JSON.stringify(r.detail)}</div>}
                </td>
                <td className="py-2 pr-4 text-muted">{r.ip ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex justify-end gap-2 text-sm">
        {page > 1 && (
          <Link className="rounded-md border border-line px-2.5 py-1 hover:border-accent" href={q(page - 1)}>
            ← Newer
          </Link>
        )}
        {more && (
          <Link className="rounded-md border border-line px-2.5 py-1 hover:border-accent" href={q(page + 1)}>
            Older →
          </Link>
        )}
      </div>
    </>
  );
}
