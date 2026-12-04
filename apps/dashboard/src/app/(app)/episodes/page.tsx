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
  const filters = {
    q: sp.q?.slice(0, 100) || undefined,
    status: (REVIEW_STATUSES as string[]).includes(sp.status ?? "") ? (sp.status as ReviewStatus) : undefined,
    collector: sp.collector || undefined,
    skill: sp.skill || undefined,
    assignee: sp.assignee || undefined,
    page: Number(sp.page) || 1,
  };
  const [list, opts] = await Promise.all([listEpisodes(staff, filters), filterOptions(staff)]);
  const superAdmin = isSuper(staff);

  return (
    <>
      <PageHeader title="Episodes" subtitle="Every uploaded recording you can access. Open one to play, annotate and verify it." />
      <form className="card mb-3 grid gap-2 p-3 sm:grid-cols-2 lg:grid-cols-[1fr_auto_auto_auto_auto_auto]">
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
        <select name="assignee" defaultValue={filters.assignee ?? ""} className="input">
          <option value="">Any reviewer</option>
          <option value="me">Assigned to me</option>
          {superAdmin && <option value="none">Unassigned</option>}
          {superAdmin &&
            opts.staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
        </select>
        <button className="rounded-[10px] bg-accent px-4 font-semibold text-accent-ink">Filter</button>
      </form>
      {list.rows.length ? (
        <>
          <EpisodesTable rows={toRows(list.rows)} staff={opts.staff} canAssign={superAdmin} />
          <Pager page={list.page} pages={list.pages} total={list.total} params={{ ...sp, page: undefined }} />
        </>
      ) : (
        <div className="card">
          <Empty icon={Film} title="No episodes match">
            {superAdmin ? "Try clearing the filters." : "Only collectors a super admin assigned to you show up here."}
          </Empty>
        </div>
      )}
    </>
  );
}
