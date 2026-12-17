import { assertPageFetch, handler, json } from "@/server/http";
import { publicManifest, publicSample } from "@/server/samples";

type Ctx = { params: Promise<{ id: string }> };

// Public (no sign-in): a sample's manifest. Only the current public samples
// answer (server/samples.ts); any other id is 404, like an unknown one.
export const GET = handler(async (req: Request, { params }: Ctx) => {
  assertPageFetch(req);
  const { id } = await params;
  return json(publicManifest(await publicSample(id)));
});
