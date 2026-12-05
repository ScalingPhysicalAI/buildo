import { Film, Search } from "lucide-react";

import { EpisodesTable } from "@/components/episodes/EpisodesTable";
import { Pager } from "@/components/episodes/Pager";
import { toRows } from "@/components/episodes/toRows";
import { Empty } from "@/components/ui/Empty";
import { PageHeader } from "@/components/ui/PageHeader";
import { REVIEW_LABEL, REVIEW_STATUSES, type ReviewStatus } from "@/lib/review";
import { isSuper } from "@/server/access";
import { requireStaffPage } from "@/server/auth";
import { filterOptions, listEpisodes } from "@/server/queries";

export const metadata = { title: "Episodes" };

type SP = Promise<Record<string, string | undefined>>;

export default async function EpisodesPage({ searchParams }: { searchParams: SP }) {
  const { staff } = await requireStaffPage();
  const sp = await searchParams;
  const superAdmin = isSuper(staff);
  const filters = {
    q: sp.q?.slice(0, 100) || undefined,
    status: (REVIEW_STATUSES as string[]).includes(sp.status ?? "") ? (sp.status as ReviewStatus) : undefined,
    collector: sp.collector || undefined,
    skill: sp.skill || undefined,
    team: superAdmin ? sp.team || undefined : undefined,
    page: Number(sp.page) || 1,
  };
  const [list, opts] = await Promise.all([listEpisodes(staff, filters), filterOptions(staff)]);
  const filtered = !!(filters.q || filters.status || filters.collector || filters.skill || filters.team);

  return (
    <>
      <PageHeader
        title={superAdmin ? "Episodes" : "All team episodes"}
        subtitle={superAdmin ? "Every uploaded recording. Open one to play and review it." : "Everything your team has recorded, reviewed or not."}
      />
      <form className={`card mb-3 grid gap-2 p-3 sm:grid-cols-2 ${superAdmin ? "lg:grid-cols-[1fr_auto_auto_auto_auto_auto]" : "lg:grid-cols-[1fr_auto_auto_auto_auto]"}`}>
        <label className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
          <input name="q" defaultValue={filters.q} placeholder="Search collector, skill or id…" className="input pl-9" />
        </label>
        <select name="status" defaultValue={filters.status ?? ""} className="input">
          <option value="">Any status</option>
          {REVIEW_STATUSES.map((s) => (
            <option key={s} value={s}>
              {REVIEW_LABEL[s]}
            </option>
          ))}
        </select>
        {superAdmin && (
          <select name="team" defaultValue={filters.team ?? ""} className="input">
            <option value="">All teams</option>
            <option value="none">No team</option>
            {opts.admins.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}&apos;s team
              </option>
            ))}
          </select>
        )}
        <select name="collector" defaultValue={filters.collector ?? ""} className="input">
          <option value="">All collectors</option>
          {opts.collectors.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select name="skill" defaultValue={filters.skill ?? ""} className="input">
          <option value="">All skills</option>
          {opts.skills.map((s) => (
            <option key={s.slug} value={s.slug}>
              {s.name}
            </option>
          ))}
        </select>
        <button className="rounded-[10px] bg-accent px-4 font-semibold text-accent-ink">Filter</button>
      </form>
      {list.rows.length ? (
        <>
          <EpisodesTable rows={toRows(list.rows)} />
          <Pager page={list.page} pages={list.pages} total={list.total} params={{ ...sp, page: undefined }} />
        </>
      ) : (
        <div className="card">
          <Empty icon={Film} title={filtered ? "No episodes match" : "No recordings yet"}>
            {filtered ? "Try clearing the filters." : superAdmin ? "Uploads from the app appear here once they finish." : "Recordings from collectors on your team appear here."}
          </Empty>
        </div>
      )}
    </>
  );
}
