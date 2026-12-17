// Uploads one saved recording (normal or Preview) and removes it from the
// phone once the server has confirmed every file. Shared by the skill screen
// and the Preview screen.
//
// Built for hour-long recordings (~2 GB) on mobile networks:
//   - No zip: each recording file is uploaded as it is on disk, so there's
//     no second copy (an hour would need 2 GB more free space) and no
//     minutes of zipping first.
//   - Big files go up in 8 MB parts (Vercel Blob multipart upload). Each
//     part is sent by the native uploader straight from a small temp file,
//     so memory use stays flat.
//   - Progress is saved on the phone after every part (upload.json), so a
//     dropped connection, a closed app or a restart continues where it
//     stopped instead of starting the whole hour again.
//   - Every request is retried with backoff; tokens are refreshed before
//     they expire.
//   - Only when the server has checked that every file is really there
//     (POST /collections/:id/finalize) is the recording deleted from the phone.
import { deactivateKeepAwake, activateKeepAwakeAsync } from "expo-keep-awake";
import { Directory, File, FileMode, Paths, UploadType } from "expo-file-system";

import { getToken, SERVER_URL } from "../api";
import { EPISODE_UPLOAD_URL } from "../skills-api";
import { deleteSavedRecording, forgetUploadRecord, readUploadState, recordingFiles, rememberUploadRecord, type SavedRecording, writeUploadState } from "./episode-storage";

type RecordUpload = (skillSlug: string, fileName?: string, durationSec?: number, sizeBytes?: number) => Promise<{ id: string }>;

export interface UploadProgress {
  sentBytes: number;
  totalBytes: number;
  /** What's happening now, for the UI. */
  stage: string;
}

/** Thrown with the step that failed, so the alert can say what went wrong. */
export class UploadStepError extends Error {}

const BLOB_API_URL = "https://vercel.com/api/blob";
const BLOB_API_VERSION = "13";
/** Files up to this size go in one request; bigger ones in parts. */
const SINGLE_PUT_MAX = 16 * 1024 * 1024;
const PART_BYTES = 8 * 1024 * 1024;
/** Tokens are valid for 2 h (upload-url route); refresh well before. */
const TOKEN_MAX_AGE_MS = 45 * 60 * 1000;
const ATTEMPTS = 6;
const KEEP_AWAKE_TAG = "recording-upload";

interface FileState {
  size: number;
  done: boolean;
  mpu?: { uploadId: string; key: string; parts: { partNumber: number; etag: string }[] };
}

interface UploadState {
  collectionId?: string;
  files?: Record<string, FileState>;
}

function describe(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return JSON.stringify(err) ?? String(err);
}

function pathSafe(segment: string): string {
  return segment.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 80) || "x";
}

class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

/** Network errors, 5xx and 429 are worth retrying; other 4xx are not (except 403, handled by the caller). */
function retryable(err: unknown): boolean {
  if (err instanceof HttpStatusError) return (err.status >= 500 && err.status !== 507) || err.status === 429 || err.status === 408;
  return true;
}

async function withRetry<T>(fn: (attempt: number) => Promise<T>, onRetry?: (err: unknown) => void): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      last = err;
      if (!retryable(err) || attempt === ATTEMPTS - 1) break;
      onRetry?.(err);
      await new Promise((r) => setTimeout(r, Math.min(30_000, 2000 * 2 ** attempt)));
    }
  }
  throw last;
}

function blobError(status: number, body: string): HttpStatusError {
  let reason = "";
  try {
    const j = JSON.parse(body) as { error?: { message?: string; code?: string } | string };
    reason = typeof j.error === "string" ? j.error : (j.error?.message ?? j.error?.code ?? "");
  } catch {
    reason = body.slice(0, 200);
  }
  // The server's storage is full (plan quota). Retrying can't help; an admin has to free or add space.
  if (/quota|storage limit|exceed/i.test(reason)) {
    return new HttpStatusError(507, "The server's storage is full, so nothing more can be uploaded right now. Tell your admin. Your recording is safe on this phone");
  }
  return new HttpStatusError(status, `storage answered ${status}${reason ? `: ${reason}` : ""}`);
}

// ------------------------------------------------------------------ tokens

const tokens = new Map<string, { token: string; at: number }>();

async function clientToken(pathname: string, collectionId: string, multipart: boolean, fresh = false): Promise<string> {
  const cached = tokens.get(pathname);
  if (!fresh && cached && Date.now() - cached.at < TOKEN_MAX_AGE_MS) return cached.token;
  const authToken = await getToken();
  const token = await withRetry(async () => {
    const res = await fetch(EPISODE_UPLOAD_URL, {
      method: "POST",
      headers: { "content-type": "application/json", ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) },
      body: JSON.stringify({
        type: "blob.generate-client-token",
        payload: { pathname, clientPayload: JSON.stringify({ collectionId }), multipart },
      }),
    });
    const body = (await res.json().catch(() => null)) as { clientToken?: string; error?: string } | null;
    if (!res.ok || !body?.clientToken) throw new HttpStatusError(res.status, body?.error ?? `Couldn't start the upload (${res.status})`);
    return body.clientToken;
  });
  tokens.set(pathname, { token, at: Date.now() });
  return token;
}

function blobHeaders(token: string, contentType: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    // Client tokens are "vercel_blob_client_<storeId>_<secret>".
    "x-vercel-blob-store-id": token.split("_")[3] ?? "",
    "x-api-version": BLOB_API_VERSION,
    "x-vercel-blob-access": "private",
    "x-content-type": contentType,
    "x-add-random-suffix": "0",
    "x-allow-overwrite": "1",
  };
}

/** Runs a storage request with a token, getting a fresh token once if storage says it's no good. */
async function withToken<T>(pathname: string, collectionId: string, multipart: boolean, fn: (token: string) => Promise<T>): Promise<T> {
  try {
    return await fn(await clientToken(pathname, collectionId, multipart));
  } catch (err) {
    if (err instanceof HttpStatusError && (err.status === 401 || err.status === 403)) {
      return fn(await clientToken(pathname, collectionId, multipart, true));
    }
    throw err;
  }
}

// ------------------------------------------------------------------ one file

async function putWhole(file: File, pathname: string, collectionId: string, contentType: string, onSent: (bytes: number) => void) {
  await withRetry(() =>
    withToken(pathname, collectionId, false, async (token) => {
      onSent(0);
      const res = await file.upload(`${BLOB_API_URL}/?pathname=${encodeURIComponent(pathname)}`, {
        httpMethod: "PUT",
        uploadType: UploadType.BINARY_CONTENT,
        headers: { ...blobHeaders(token, contentType), "content-type": contentType },
        onProgress: ({ bytesSent }) => onSent(bytesSent),
      });
      if (res.status < 200 || res.status >= 300) throw blobError(res.status, res.body);
    })
  );
}

async function mpuRequest(pathname: string, collectionId: string, contentType: string, headers: Record<string, string>, body?: string): Promise<unknown> {
  return withToken(pathname, collectionId, true, async (token) => {
    const res = await fetch(`${BLOB_API_URL}/mpu?pathname=${encodeURIComponent(pathname)}`, {
      method: "POST",
      headers: { ...blobHeaders(token, contentType), ...headers, ...(body ? { "content-type": "application/json" } : {}) },
      body,
    });
    const text = await res.text();
    if (!res.ok) throw blobError(res.status, text);
    return JSON.parse(text);
  });
}

/** Temp part files an upload is using right now (never swept). */
const livePartNames = new Set<string>();

/** Writes bytes [offset, offset+length) of `source` to a temp file, for the native uploader. */
function slice(source: File, offset: number, length: number): File {
  const part = new File(Paths.cache, `upload-part-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
  livePartNames.add(part.name);
  part.create({ overwrite: true });
  const src = source.open(FileMode.ReadOnly);
  const out = part.open(FileMode.Truncate);
  try {
    src.offset = offset;
    let left = length;
    while (left > 0) {
      const piece = src.readBytes(Math.min(1024 * 1024, left));
      if (!piece.length) throw new Error("The recording file got shorter while uploading");
      out.writeBytes(piece);
      left -= piece.length;
    }
  } finally {
    src.close();
    out.close();
  }
  return part;
}

async function putInParts(
  file: File,
  size: number,
  pathname: string,
  collectionId: string,
  contentType: string,
  state: FileState,
  save: () => void,
  onSent: (bytes: number) => void
) {
  const partCount = Math.ceil(size / PART_BYTES);
  for (let pass = 0; pass < 2; pass++) {
    if (!state.mpu) {
      const created = (await withRetry(() => mpuRequest(pathname, collectionId, contentType, { "x-mpu-action": "create" }))) as { uploadId: string; key: string };
      state.mpu = { uploadId: created.uploadId, key: created.key, parts: [] };
      save();
    }
    const mpu = state.mpu;
    try {
      for (let partNumber = 1; partNumber <= partCount; partNumber++) {
        if (mpu.parts.some((p) => p.partNumber === partNumber)) continue;
        const offset = (partNumber - 1) * PART_BYTES;
        const length = Math.min(PART_BYTES, size - offset);
        const etag = await withRetry(() =>
          withToken(pathname, collectionId, true, async (token) => {
            const part = slice(file, offset, length);
            try {
              const res = await part.upload(`${BLOB_API_URL}/mpu?pathname=${encodeURIComponent(pathname)}`, {
                httpMethod: "POST",
                uploadType: UploadType.BINARY_CONTENT,
                headers: {
                  ...blobHeaders(token, contentType),
                  "x-mpu-action": "upload",
                  "x-mpu-key": encodeURIComponent(mpu.key),
                  "x-mpu-upload-id": mpu.uploadId,
                  "x-mpu-part-number": String(partNumber),
                },
                onProgress: ({ bytesSent }) => onSent(mpu.parts.length * PART_BYTES + bytesSent),
              });
              if (res.status < 200 || res.status >= 300) throw blobError(res.status, res.body);
              const { etag } = JSON.parse(res.body) as { etag: string };
              if (!etag) throw new Error("storage didn't confirm the part");
              return etag;
            } finally {
              livePartNames.delete(part.name);
              if (part.exists) part.delete();
            }
          })
        );
        mpu.parts.push({ partNumber, etag });
        save();
        onSent(Math.min(size, mpu.parts.length * PART_BYTES));
      }
      const parts = [...mpu.parts].sort((a, b) => a.partNumber - b.partNumber);
      await withRetry(() =>
        mpuRequest(
          pathname,
          collectionId,
          contentType,
          { "x-mpu-action": "complete", "x-mpu-upload-id": mpu.uploadId, "x-mpu-key": encodeURIComponent(mpu.key) },
          JSON.stringify(parts)
        )
      );
      return;
    } catch (err) {
      // An upload session the storage no longer knows (expired after days
      // offline): start this file again, once.
      if (pass === 0 && err instanceof HttpStatusError && (err.status === 404 || err.status === 400)) {
        state.mpu = undefined;
        save();
        continue;
      }
      throw err;
    }
  }
}

// ------------------------------------------------------------------ whole recording

async function finalize(collectionId: string, files: { pathname: string; size: number }[]): Promise<{ missing?: string }> {
  const authToken = await getToken();
  return withRetry(async () => {
    const res = await fetch(`${SERVER_URL}/api/skills/collections/${collectionId}/finalize`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) },
      body: JSON.stringify({ files }),
    });
    const body = (await res.json().catch(() => null)) as { error?: string; missing?: string } | null;
    if (res.status === 409 && body?.missing) return { missing: body.missing };
    if (!res.ok) throw new HttpStatusError(res.status, body?.error ?? `The server couldn't confirm the upload (${res.status})`);
    return {};
  });
}

/**
 * Deletes temporary upload pieces (and old zips) left in the app's cache by an
 * upload that was cut off (app killed, phone restarted). Recording data must
 * never linger on the phone once it isn't needed. Parts of an upload that is
 * running right now are left alone.
 */
export function clearUploadLeftovers() {
  try {
    for (const item of Paths.cache.list()) {
      if (item instanceof Directory) continue;
      if (livePartNames.has(item.name)) continue;
      if (/^upload-part-.*\.bin$/.test(item.name) || item.name.endsWith(".zip")) item.delete();
    }
  } catch (err) {
    console.warn("[upload] couldn't clear leftovers:", err);
  }
}

export async function uploadSavedRecording(
  rec: SavedRecording,
  recordUpload: RecordUpload,
  onProgress?: (p: UploadProgress) => void,
  retried = false
): Promise<void> {
  let step = "Preparing the recording";
  activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => undefined);
  clearUploadLeftovers();
  try {
    // Empty files (e.g. the glove that wasn't used) carry nothing; the server treats them as absent.
    const files = recordingFiles(rec).filter((f) => f.size > 0);
    if (!files.some((f) => f.name === "episode.json")) throw new Error("This recording is incomplete (no episode.json)");
    const totalBytes = files.reduce((n, f) => n + f.size, 0);
    const state = (readUploadState(rec) ?? {}) as UploadState;
    const save = () => writeUploadState(rec, state as Record<string, unknown>);
    state.files ??= {};
    // A file that changed size since an earlier attempt is uploaded again.
    for (const f of files) {
      const prev = state.files[f.name];
      if (!prev || prev.size !== f.size) state.files[f.name] = { size: f.size, done: false };
    }

    // The server record is created first so the upload has an id to attach
    // to; it's remembered on the phone, so a retry reuses it.
    step = "Registering the upload";
    let collectionId = state.collectionId ?? rec.collectionId ?? undefined;
    if (!collectionId) {
      collectionId = (await recordUpload(rec.skillSlug, rec.episodeName, rec.durationSec > 0 ? rec.durationSec : undefined, totalBytes)).id;
      rememberUploadRecord(rec, collectionId);
      state.collectionId = collectionId;
    }
    state.collectionId = collectionId;
    save();

    const prefix = `environments/${pathSafe(rec.environment)}/skills/${pathSafe(rec.skillSlug)}/episodes/${collectionId}/`;
    const doneBytes = () => files.reduce((n, f) => n + (state.files![f.name].done ? f.size : 0), 0);
    const report = (stage: string, current = 0) => onProgress?.({ sentBytes: Math.min(totalBytes, doneBytes() + current), totalBytes, stage });

    for (let round = 0; round < 2; round++) {
      // Small files first, so the server has meta/episode info early.
      for (const f of [...files].sort((a, b) => a.size - b.size)) {
        const fs = state.files[f.name];
        if (fs.done) continue;
        const mb = (f.size / 1e6).toFixed(f.size < 1e7 ? 1 : 0);
        step = `Uploading ${f.name} (${mb} MB)`;
        report(step);
        const pathname = prefix + f.name;
        const contentType = f.name.endsWith(".json") ? "application/json" : "application/octet-stream";
        if (f.size <= SINGLE_PUT_MAX) await putWhole(f.file, pathname, collectionId, contentType, (b) => report(step, b));
        else await putInParts(f.file, f.size, pathname, collectionId, contentType, fs, save, (b) => report(step, b));
        fs.done = true;
        fs.mpu = undefined;
        save();
      }

      step = "Confirming the upload with the server";
      report(step);
      const { missing } = await finalize(
        collectionId,
        files.map((f) => ({ pathname: prefix + f.name, size: f.size }))
      );
      if (!missing) {
        // On the server now: remove every trace of it from the phone.
        deleteSavedRecording(rec);
        clearUploadLeftovers();
        return;
      }
      // The server doesn't have a file we thought was done: send it again.
      if (state.files[missing]) state.files[missing] = { size: state.files[missing].size, done: false };
      save();
    }
    throw new Error("The server still reports a missing file after re-sending it");
  } catch (err) {
    // The server record this recording remembered is gone (removed on the
    // server): start over once with a new record instead of failing forever.
    if (!retried && /not your recording/i.test(describe(err))) {
      console.warn("[upload] server record gone; starting a new upload");
      forgetUploadRecord(rec);
      deactivateKeepAwake(KEEP_AWAKE_TAG);
      return uploadSavedRecording({ ...rec, collectionId: null }, recordUpload, onProgress, true);
    }
    console.warn(`[upload] ${step} failed:`, err);
    throw new UploadStepError(`${step} failed: ${describe(err) || "unknown error"}. Your progress is saved; tap Upload to continue.`);
  } finally {
    deactivateKeepAwake(KEEP_AWAKE_TAG);
  }
}

/** "1.2 GB" / "340 MB" */
export function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(0)} MB`;
  return `${Math.max(0, Math.round(n / 1e3))} KB`;
}
