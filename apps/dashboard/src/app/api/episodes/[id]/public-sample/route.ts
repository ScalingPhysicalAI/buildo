import { z } from "zod";

import { requireCollectorAppOwner } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { readyEpisode } from "@/server/episode-data";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { forgetSamples } from "@/server/samples";

const schema = z.object({ public: z.boolean() });

// Looni super admin: show or hide a Preview recording on both dashboards'
// public samples page. Only Preview recordings (unencrypted test-mode data)
// can be shown; device recordings stay staff-only.
export const PUT = handler(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  requireCollectorAppOwner();
  const { staff } = await requireStaffApi({ superOnly: true });
  const { id } = await params;
  const { public: show } = await body(req, schema);
  if (show) {
    const { manifest } = await readyEpisode(staff, id);
    if (manifest.source !== "preview") throw new HttpError(400, "Only Preview recordings can be shown publicly.");
  }
  const { count } = await prisma.skillCollectionSession.updateMany({
    where: { id },
    data: show ? { publicSampleAt: new Date(), publicSampleById: staff.id } : { publicSampleAt: null, publicSampleById: null },
  });
  if (!count) throw new HttpError(404, "Not found");
  forgetSamples();
  await audit(staff.id, show ? "sample.publish" : "sample.unpublish", { targetType: "collection", targetId: id, ip: clientIp(req) });
  return json({ ok: true, public: show });
});
