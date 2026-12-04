import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { body, clientIp, handler, json } from "@/server/http";
import { notifyAllCollectors } from "@/server/push";
import { notifySchema } from "@/server/skills";

// Super admin: send a notification to every collector's phone.
export const POST = handler(async (req: Request) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { title, body: text } = await body(req, notifySchema);
  const push = await notifyAllCollectors(title, text, { type: "announcement" });
  await audit(staff.id, "push.send", { ip: clientIp(req), detail: { title, ...push } });
  return json({ push });
});
