// Uploads one saved recording (normal or Preview) and removes it from the
// phone once it has landed. Shared by the skill screen and the Preview screen.
import { deleteLocalFile, deleteSavedRecording, rememberUploadRecord, type SavedRecording, zipEpisodeDirectory } from "./episode-storage";
import { uploadEpisodeZip } from "./episode-upload";

type RecordUpload = (skillSlug: string, fileName?: string, durationSec?: number, sizeBytes?: number) => Promise<{ id: string }>;

/** Thrown with the step that failed, so the alert can say what went wrong. */
export class UploadStepError extends Error {}

function describe(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return JSON.stringify(err) ?? String(err);
}

export async function uploadSavedRecording(rec: SavedRecording, recordUpload: RecordUpload): Promise<void> {
  let step = "Preparing the recording";
  let zipFile: ReturnType<typeof zipEpisodeDirectory>["file"] | null = null;
  try {
    const zipped = zipEpisodeDirectory(rec.directory, rec.episodeName);
    zipFile = zipped.file;
    // The server record is created first so the upload has an id to attach
    // to (its videoUrl stays empty until the file lands; see the upload-url
    // route). It's remembered on the phone, so a retry reuses it.
    step = "Registering the upload";
    let collectionId = rec.collectionId;
    if (!collectionId) {
      collectionId = (await recordUpload(rec.skillSlug, `${rec.episodeName}.zip`, rec.durationSec, zipped.sizeBytes)).id;
      rememberUploadRecord(rec, collectionId);
    }
    step = `Uploading ${(zipped.sizeBytes / 1e6).toFixed(0)} MB`;
    await uploadEpisodeZip(zipped.file, collectionId, rec.environment, rec.skillSlug);
    deleteSavedRecording(rec);
  } catch (err) {
    console.warn(`[upload] ${step} failed:`, err);
    throw new UploadStepError(`${step} failed: ${describe(err) || "unknown error"}`);
  } finally {
    if (zipFile) deleteLocalFile(zipFile);
  }
}
