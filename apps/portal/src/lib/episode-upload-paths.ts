// Where the mobile app uploads a recording, shared by the token route (what
// it may upload) and the finalize route (what it may claim it uploaded).
//
// Current app: every recording file is its own Blob under
//   environments/<env>/skills/<slug>/episodes/<collectionId>/<file>
// Older app versions: one zip at
//   environments/<env>/skills/<slug>/episodes/<collectionId>.zip

/** Files a recording may contain (normal and Preview-screen recordings). */
export const RECORDING_FILE = /^(meta\.json|episode\.json|data\.jsonl|(video|audio)-(left|right)\.rtp|glove(-(left|right))?-data\.bin|preview-(video|glove|audio)-(left|right)\.bin)$/;

const SEGMENT = "[a-z0-9_-]{1,80}";

export function parseRecordingPath(pathname: string, collectionId: string): { kind: "file"; name: string } | { kind: "zip" } | null {
  const prefix = new RegExp(`^environments/${SEGMENT}/skills/${SEGMENT}/episodes/`);
  if (!prefix.test(pathname)) return null;
  const rest = pathname.replace(prefix, "");
  if (rest === `${collectionId}.zip`) return { kind: "zip" };
  const slash = rest.indexOf("/");
  if (slash < 0 || rest.slice(0, slash) !== collectionId) return null;
  const name = rest.slice(slash + 1);
  return RECORDING_FILE.test(name) ? { kind: "file", name } : null;
}

/** Per-file cap. An hour of video is ~1 GB per camera; this leaves room for several hours. */
export const MAX_RECORDING_FILE_BYTES = 8 * 1024 * 1024 * 1024;
/** Older app versions' single zip. */
export const MAX_LEGACY_ZIP_BYTES = 2 * 1024 * 1024 * 1024;
