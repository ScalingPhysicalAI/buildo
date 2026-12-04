import { Search, UserSquare2 } from "lucide-react";
import Link from "next/link";

import { Avatar } from "@/components/ui/Avatar";
import { Empty } from "@/components/ui/Empty";
import { PageHeader } from "@/components/ui/PageHeader";
import { fmtBytes, fmtDuration, fmtRelative } from "@/lib/format";
import { requireStaffPage } from "@/server/auth";
import { listCollectors } from "@/server/queries";

export const metadata = { title: "Data collectors" };

export default async function CollectorsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { staff } = await requireStaffPage();
  const { q } = await searchParams;
  const rows = await listCollectors(staff, q?.slice(0, 100));
  return (
    <>
      <PageHeader title="Data collectors" subtitle="People recording with Looni glasses and gloves." />
      <form className="mb-3 max-w-sm">
        <label className="relative block">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
          <input name="q" defaultValue={q} placeholder="Search name or email…" className="input pl-9" />
        </label>
      </form>
      {rows.length ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((c) => {
            const decided = c.approved + c.rejected;
            return (
              <Link key={c.id} href={`/collectors/${c.id}`} className="card group p-4 transition hover:border-accent">
                <div className="flex items-center gap-3">
                  <Avatar name={c.name} size={40} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold group-hover:text-accent">{c.name}</div>
                    <div className="truncate text-xs text-muted">{c.email}</div>
                  </div>
                  {c.kit !== null && <span className="rounded-md bg-bg-alt px-1.5 py-0.5 font-mono text-[11px] text-muted">kit #{c.kit}</span>}
                </div>
                <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg bg-bg-alt/70 py-2">
                    <dt className="text-[10px] tracking-wider text-muted uppercase">Episodes</dt>
                    <dd className="font-display text-2xl leading-tight">{c.episodes}</dd>
                  </div>
                  <div className="rounded-lg bg-bg-alt/70 py-2">
                    <dt className="text-[10px] tracking-wider text-muted uppercase">Time</dt>
                    <dd className="font-display text-2xl leading-tight">{fmtDuration(c.seconds)}</dd>
                  </div>
                  <div className="rounded-lg bg-bg-alt/70 py-2">
                    <dt className="text-[10px] tracking-wider text-muted uppercase">Approved</dt>
                    <dd className="font-display text-2xl leading-tight">{decided ? `${Math.round((c.approved / decided) * 100)}%` : "—"}</dd>
                  </div>
                </dl>
                <div className="mt-3 flex justify-between text-xs text-muted">
                  <span>{fmtBytes(c.bytes)} collected</span>
                  <span>{c.lastUpload ? `last ${fmtRelative(c.lastUpload)}` : "no uploads"}</span>
                </div>
              </Link>
            );
          })}
        </div>
      ) : (
        <div className="card">
          <Empty icon={UserSquare2} title="No collectors here">
            Executives only see collectors a super admin has assigned to them.
          </Empty>
        </div>
      )}
    </>
  );
}
