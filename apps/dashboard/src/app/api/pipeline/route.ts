import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { clientIp, handler, json } from "@/server/http";
import { triggerPipeline } from "@/server/pipeline";

// Super admin: process the next batch of not-yet-decrypted uploads.
export const maxDuration = 300;

export const POST = handler(async (req: Request) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const result = await triggerPipeline({ limit: 3 });
  await audit(staff.id, "pipeline.trigger", { ip: clientIp(req), detail: { batch: true } });
  return json(result);
});
