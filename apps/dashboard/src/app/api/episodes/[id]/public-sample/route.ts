import { z } from "zod";

import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { DASHBOARD, prisma } from "@/server/db";
import { readyEpisode } from "@/server/episode-data";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { forgetSamples } from "@/server/samples";

const schema = z.object({ public: z.boolean() });

// Super admin: show or hide a Preview recording on this dashboard's public
// samples page (Looni and Starforge each keep their own list). Only Preview
// recordings (unencrypted test-mode data) can be shown; device recordings
// stay staff-only.
export const PUT = handler(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { id } = await params;
  const { public: show } = await body(req, schema);
  if (show) {
    const { manifest } = await readyEpisode(staff, id);
    if (manifest.source !== "preview") throw new HttpError(400, "Only Preview recordings can be shown publicly.");
  }
  // PublicSample is scoped to this dashboard by the client (db.ts).
  if (show) {
    await prisma.publicSample.upsert({
      where: { dashboard_collectionId: { dashboard: DASHBOARD, collectionId: id } },
      create: { dashboard: DASHBOARD, collectionId: id, pickedById: staff.id },
      update: {},
    });
  } else {
    await prisma.publicSample.deleteMany({ where: { collectionId: id } });
  }
  forgetSamples();
  await audit(staff.id, show ? "sample.publish" : "sample.unpublish", { targetType: "collection", targetId: id, ip: clientIp(req) });
  return json({ ok: true, public: show });
});
