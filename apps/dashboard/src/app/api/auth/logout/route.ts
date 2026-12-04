import { audit } from "@/server/audit";
import { destroySession } from "@/server/auth";
import { clientIp, handler, json } from "@/server/http";

export const POST = handler(async (req: Request) => {
  const staffId = await destroySession();
  if (staffId) await audit(staffId, "auth.logout", { ip: clientIp(req) });
  return json({ ok: true });
});
