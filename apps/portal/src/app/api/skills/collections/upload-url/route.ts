import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { after, NextResponse } from "next/server";

import { getSessionUserId } from "@/lib/auth";
import { processEpisode, requestRun } from "@/lib/episode-pipeline";
import { MAX_LEGACY_ZIP_BYTES, MAX_RECORDING_FILE_BYTES, parseRecordingPath } from "@/lib/episode-upload-paths";
import { prisma } from "@/lib/prisma";

// The upload-completed callback also runs the decrypt pipeline (in after(),
// once the webhook has been answered), which can take a while for long episodes.
export const maxDuration = 300;

// Two-phase route Vercel Blob's client `upload()` calls itself: once to mint
// a short-lived, path-scoped token before the phone uploads anything (this
// server never sees the file bytes), and once more after the upload lands,
// to tell us it's done. Only the FIRST call actually comes from our own
// authenticated mobile client -- the second is a server-to-server webhook
// from Vercel's own infrastructure once the blob is stored, which carries
// no user session at all (handleUpload() itself verifies that request is
// genuinely from Vercel). Checking auth unconditionally before
// handleUpload() would 401 every real upload's completion callback.
export async function POST(request: Request) {
  const body = (await request.json()) as HandleUploadBody;
  const isTokenRequest = body.type === "blob.generate-client-token";

  let userId: string | null = null;
  if (isTokenRequest) {
    userId = await getSessionUserId(request);
    if (!userId) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }
    // Not checking for BLOB_READ_WRITE_TOKEN specifically here -- Vercel's
    // newer OIDC + BLOB_STORE_ID auth needs no explicit token at all, and
    // handleUpload() below throws its own clear error either way if blob
    // credentials are genuinely missing.
  }

  try {
    const jsonResponse = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const payload = clientPayload ? JSON.parse(clientPayload) : null;
        const collectionId = payload?.collectionId;
        if (typeof collectionId !== "string") {
          throw new Error("Missing collectionId");
        }

        const collection = await prisma.skillCollectionSession.findUnique({
          where: { id: collectionId },
          select: { userId: true, rawFiles: true },
        });
        if (!collection || collection.userId !== userId) {
          throw new Error("Not your recording");
        }
        // Ties the minted token to this exact collection's path -- a valid
        // collectionId alone shouldn't let the client point the upload at
        // an unrelated blob path.
        const target = parseRecordingPath(pathname, collectionId);
        if (!target) {
          throw new Error("Path doesn't match this recording");
        }
        // A finished upload is final: its files are what was processed.
        if (collection.rawFiles) {
          throw new Error("This recording is already uploaded");
        }

        return target.kind === "zip"
          ? {
              allowedContentTypes: ["application/zip"],
              maximumSizeInBytes: MAX_LEGACY_ZIP_BYTES,
              addRandomSuffix: false,
              allowOverwrite: true,
              tokenPayload: JSON.stringify({ collectionId }),
            }
          : {
              // One file of the recording. Retries re-upload the same path,
              // so overwriting is allowed (until finalize, see above). Valid
              // for 2 hours; the app asks for a new token well before that.
              allowedContentTypes: ["application/octet-stream", "application/json"],
              maximumSizeInBytes: MAX_RECORDING_FILE_BYTES,
              addRandomSuffix: false,
              allowOverwrite: true,
              validUntil: Date.now() + 2 * 60 * 60 * 1000,
              tokenPayload: JSON.stringify({ collectionId, file: target.name }),
            };
      },
      onUploadCompleted: async ({ blob, tokenPayload }) => {
        const { collectionId, file } = JSON.parse(tokenPayload ?? "{}") as { collectionId?: string; file?: string };
        // Per-file uploads finish through POST /collections/:id/finalize,
        // which checks every file is there; one file landing means nothing.
        if (!collectionId || file) return;
        // Older app versions: the whole recording in one zip.
        await prisma.skillCollectionSession.update({
          where: { id: collectionId },
          data: { videoUrl: blob.url },
        });
        // Decrypt now, server-side, so the dashboard can show it soon.
        // Failures are recorded and retried by the backfill job.
        // Processing runs in the process route (its own, longer time limit);
        // if that can't be reached, start it here with what time this route has.
        const origin = new URL(request.url).origin;
        after(async () => {
          if (!(await requestRun(collectionId, origin))) await processEpisode(collectionId, { origin, budgetMs: 40_000 });
        });
      },
    });

    return NextResponse.json(jsonResponse);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Upload token request failed" },
      { status: 400 }
    );
  }
}
