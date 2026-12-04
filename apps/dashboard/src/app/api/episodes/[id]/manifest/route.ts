import { getAccessibleCollection } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { getDecryptedEpisode } from "@/server/episode-store";
import { buildManifest } from "@/server/episode-views";
import { clientIp, handler, json } from "@/server/http";

type Ctx = { params: Promise<{ id: string }> };

// Decrypts (or reuses the cached decryption of) one episode and returns
// what the player needs to start. Every call is audited.
export const GET = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi();
  const { id } = await params;
  const c = await getAccessibleCollection(staff, id);
  const ep = await getDecryptedEpisode(c);
  await audit(staff.id, "episode.decrypt", {
    targetType: "collection",
    targetId: id,
    ip: clientIp(req),
    detail: { collectorId: c.userId, glassesPair: ep.glassesPair },
  });
  return json(buildManifest(c, ep));
});
