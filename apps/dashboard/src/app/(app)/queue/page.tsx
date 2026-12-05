import { ClipboardCheck } from "lucide-react";
import { redirect } from "next/navigation";

import { EpisodesTable } from "@/components/episodes/EpisodesTable";
import { Pager } from "@/components/episodes/Pager";
import { toRows } from "@/components/episodes/toRows";
import { Empty } from "@/components/ui/Empty";
import { PageHeader } from "@/components/ui/PageHeader";
import { Stat } from "@/components/ui/Stat";
import { isSuper } from "@/server/access";
import { requireStaffPage } from "@/server/auth";
import { listEpisodes, queueSummary } from "@/server/queries";

export const metadata = { title: "Review queue" };

// An admin's home: every recording from their team still waiting for a
// verdict, oldest first. Super admins have no queue; their Overview shows
// each team's backlog instead.
export default async function QueuePage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const { staff } = await requireStaffPage();
  if (isSuper(staff)) redirect("/");
  const { page } = await searchParams;
  const [list, summary] = await Promise.all([listEpisodes(staff, { status: "PENDING", oldestFirst: true, page: Number(page) || 1 }), queueSummary(staff)]);
  const teamSize = summary.teamSize;

  return (
    <>
      <PageHeader title={`Hi, ${staff.name.split(" ")[0]}`} subtitle="Recordings from your team waiting for your verdict, oldest first." />
      <div className="mb-4 grid grid-cols-3 gap-3">
        <Stat label="To review" value={summary.toReview} />
        <Stat label="You reviewed" value={summary.mineThisWeek} hint="last 7 days" />
        <Stat label="Team" value={teamSize} hint={teamSize === 1 ? "collector" : "collectors"} />
      </div>
      {list.rows.length ? (
        <>
          <EpisodesTable rows={toRows(list.rows)} hideReviewer />
          <Pager page={list.page} pages={list.pages} total={list.total} params={{}} />
        </>
      ) : (
        <div className="card">
          <Empty icon={ClipboardCheck} title={teamSize ? "All caught up" : "You don't have a team yet"}>
            {teamSize
              ? "Nothing from your team is waiting for review. New uploads show up here automatically."
              : "A super admin puts data collectors on your team. Their recordings then show up here for you to review."}
          </Empty>
        </div>
      )}
    </>
  );
}
