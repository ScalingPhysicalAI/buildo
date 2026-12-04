import { ClipboardCheck } from "lucide-react";

import { EpisodesTable } from "@/components/episodes/EpisodesTable";
import { toRows } from "@/components/episodes/toRows";
import { Empty } from "@/components/ui/Empty";
import { PageHeader } from "@/components/ui/PageHeader";
import { requireStaffPage } from "@/server/auth";
import { prisma } from "@/server/db";
import { filterOptions, listEpisodes } from "@/server/queries";

export const metadata = { title: "My review queue" };

export default async function QueuePage() {
  const { staff } = await requireStaffPage();
  const [pending, inReview, opts] = await Promise.all([
    listEpisodes(staff, { assignee: "me", status: "PENDING" }),
    listEpisodes(staff, { assignee: "me", status: "IN_REVIEW" }),
    filterOptions(staff),
  ]);
  const doneCount = await prisma.episodeReview.count({ where: { assigneeId: staff.id, status: { in: ["APPROVED", "REJECTED", "NEEDS_RERECORD"] } } });
  const rows = [...inReview.rows, ...pending.rows];
  return (
    <>
      <PageHeader title="My review queue" subtitle={`Recordings allotted to you for verification. ${doneCount} already decided.`} />
      {rows.length ? (
        <EpisodesTable rows={toRows(rows)} staff={opts.staff} canAssign={false} />
      ) : (
        <div className="card">
          <Empty icon={ClipboardCheck} title="Queue is clear">
            Nothing is waiting for you. New allotments from a super admin show up here.
          </Empty>
        </div>
      )}
    </>
  );
}
