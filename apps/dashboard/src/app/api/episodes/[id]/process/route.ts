import { getAccessibleCollection } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { handler, json, clientIp } from "@/server/http";
import { triggerPipeline } from "@/server/pipeline";

type Ctx = { params: Promise<{ id: string }> };

// Super admin: (re)run the backend decrypt pipeline for one episode.
export const POST = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { id } = await params;
  await getAccessibleCollection(staff, id);
  const result = await triggerPipeline({ collectionId: id, force: true });
  await audit(staff.id, "pipeline.trigger", { targetType: "collection", targetId: id, ip: clientIp(req), detail: { result: String(result.status ?? "") } });
  return json(result);
});
