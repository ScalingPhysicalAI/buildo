// The app's own notification center (the bell, top right) and pop-up banner:
//   - uploads: run here, not in a screen, so they keep going while the user
//     moves around the app; one entry per upload with live progress, then
//     "Uploaded" or the reason it paused;
//   - devices: glasses/glove dropping out (not the user's own Disconnect),
//     with a Reconnect button right in the banner -- the screen underneath
//     stays where it was;
//   - reviews: an admin asked for a skill to be recorded again (with their note).
// In memory, except which review requests were already shown (kept across restarts).
import AsyncStorage from "@react-native-async-storage/async-storage";
import { router } from "expo-router";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState, Vibration } from "react-native";

import { useDevices } from "./device-context";
import { formatDuration } from "./format";
import type { SavedRecording } from "./glasses/episode-storage";
import { formatBytes, uploadSavedRecording, type UploadProgress } from "./glasses/recording-upload";
import type { SessionState } from "./glasses/glasses-session";
import type { GloveSessionState } from "./gloves/glove-session";
import { rerecordRequested } from "./skill-status";
import { useSkills } from "./skills-context";

export type NoteKind = "upload" | "device" | "review";

export interface AppNote {
  id: string;
  kind: NoteKind;
  title: string;
  body?: string;
  /** Uploads: 0..1 while running. */
  progress?: number | null;
  state?: "active" | "done" | "error";
  createdAt: number;
  read: boolean;
  action?: { label: string; run: () => void };
}

interface NotificationsState {
  notes: AppNote[];
  unread: number;
  /** The pop-up banner currently shown, if any. */
  banner: AppNote | null;
  dismissBanner: () => void;
  markAllRead: () => void;
  clear: () => void;
  /** Starts (or joins) the upload of a saved recording; resolves/rejects when it ends. */
  startUpload: (rec: SavedRecording) => Promise<void>;
  /** Live progress per episode being uploaded. */
  uploads: Record<string, UploadProgress | null>;
}

const NotificationsContext = createContext<NotificationsState | null>(null);
const SEEN_REVIEWS_KEY = "looni.seenRerecordRequests";
const BANNER_MS = 7000;

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const devices = useDevices();
  const { catalog, recordUpload, refreshCatalog } = useSkills();
  const [notes, setNotes] = useState<AppNote[]>([]);
  const [banner, setBanner] = useState<AppNote | null>(null);
  const [uploads, setUploads] = useState<Record<string, UploadProgress | null>>({});
  const running = useRef(new Map<string, Promise<void>>());
  const bannerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showBanner = useCallback((n: AppNote) => {
    if (bannerTimer.current) clearTimeout(bannerTimer.current);
    setBanner(n);
    bannerTimer.current = setTimeout(() => setBanner(null), BANNER_MS);
  }, []);

  const upsert = useCallback((n: Omit<AppNote, "createdAt" | "read"> & Partial<Pick<AppNote, "createdAt" | "read">>) => {
    setNotes((prev) => {
      const existing = prev.find((x) => x.id === n.id);
      const next: AppNote = { createdAt: existing?.createdAt ?? Date.now(), read: false, ...existing, ...n } as AppNote;
      return [next, ...prev.filter((x) => x.id !== n.id)].slice(0, 50);
    });
  }, []);

  // ------------------------------------------------------------- uploads

  const startUpload = useCallback(
    (rec: SavedRecording) => {
      const already = running.current.get(rec.episodeName);
      if (already) return already;
      const id = `upload:${rec.episodeName}`;
      const label = `${rec.skillName} · ${formatDuration(rec.durationSec)}`;
      upsert({ id, kind: "upload", title: `Uploading ${label}`, body: "Starting…", progress: 0, state: "active" });
      setUploads((u) => ({ ...u, [rec.episodeName]: null }));
      let lastUi = 0;
      const job = uploadSavedRecording(rec, recordUpload, (p) => {
        const now = Date.now();
        if (now - lastUi < 500 && p.sentBytes < p.totalBytes) return; // keep re-renders cheap
        lastUi = now;
        setUploads((u) => ({ ...u, [rec.episodeName]: p }));
        upsert({
          id,
          kind: "upload",
          title: `Uploading ${label}`,
          body: `${formatBytes(p.sentBytes)} of ${formatBytes(p.totalBytes)}`,
          progress: p.totalBytes ? p.sentBytes / p.totalBytes : 0,
          state: "active",
          read: true,
        });
      })
        .then(() => {
          const n: AppNote = { id, kind: "upload", title: `Uploaded ${label}`, body: "It's on the server now.", progress: 1, state: "done", createdAt: Date.now(), read: false };
          upsert(n);
          showBanner(n);
          refreshCatalog().catch(() => undefined);
        })
        .catch((err: unknown) => {
          const n: AppNote = {
            id,
            kind: "upload",
            title: `Upload paused: ${label}`,
            body: err instanceof Error ? err.message : String(err),
            progress: null,
            state: "error",
            createdAt: Date.now(),
            read: false,
          };
          upsert(n);
          showBanner(n);
          throw err;
        })
        .finally(() => {
          running.current.delete(rec.episodeName);
          setUploads((u) => {
            const next = { ...u };
            delete next[rec.episodeName];
            return next;
          });
        });
      running.current.set(rec.episodeName, job);
      return job;
    },
    [recordUpload, refreshCatalog, showBanner, upsert]
  );

  // ------------------------------------------------------------- devices

  useEffect(() => {
    const connected = new Set<SessionState | GloveSessionState>(["ble_ready", "starting_wifi", "recording", "streaming", "testing", "stopping"]);
    const dropped = new Set<SessionState | GloveSessionState>(["ble_disconnected", "idle"]);
    const watch = (
      name: string,
      device: "glasses" | "left-glove" | "right-glove",
      session: { state: SessionState | GloveSessionState; on: (e: "state", l: (p: { state: never }) => void) => () => void },
      reconnect: () => void
    ) => {
      let prev = session.state;
      return session.on("state", ({ state }: { state: SessionState | GloveSessionState }) => {
        const was = prev;
        prev = state;
        if (!connected.has(was) || !dropped.has(state)) return;
        if (Date.now() - devices.lastManualDisconnectAt(device) < 5000) return; // the user's own Disconnect
        const n: AppNote = {
          id: `device:${device}:${Date.now()}`,
          kind: "device",
          title: `${name} disconnected`,
          body: "Check it's on and close to the phone.",
          createdAt: Date.now(),
          read: false,
          action: { label: "Reconnect", run: reconnect },
        };
        upsert(n);
        showBanner(n);
        Vibration.vibrate(300);
      });
    };
    const offs = [
      watch("Glasses", "glasses", devices.glassesSession as never, () => devices.connectGlasses()),
      watch("Left glove", "left-glove", devices.leftGloveSession as never, () => devices.connectGlove("left")),
      watch("Right glove", "right-glove", devices.rightGloveSession as never, () => devices.connectGlove("right")),
    ];
    return () => offs.forEach((off) => off());
  }, [devices, upsert, showBanner]);

  // ------------------------------------------------------------- re-record requests

  const shownReviews = useRef(new Set<string>());
  useEffect(() => {
    // Each request is added once per app session (not again on every catalog refresh).
    const requests = catalog.filter((s) => s.collection && rerecordRequested(s.collection) && !shownReviews.current.has(s.collection.id));
    if (!requests.length) return;
    let cancelled = false;
    (async () => {
      const seen = new Set<string>(JSON.parse((await AsyncStorage.getItem(SEEN_REVIEWS_KEY).catch(() => null)) ?? "[]") as string[]);
      let changed = false;
      for (const s of requests) {
        const key = s.collection!.id;
        const n: AppNote = {
          id: `review:${key}`,
          kind: "review",
          title: `Record "${s.name}" again`,
          body: s.collection!.review?.note ? `Your reviewer: “${s.collection!.review.note}”` : "Your reviewer asked for a new recording of this skill.",
          createdAt: Date.now(),
          read: seen.has(key),
          action: { label: "Open", run: () => router.push(`/skill/${s.slug}`) },
        };
        if (cancelled) return;
        shownReviews.current.add(key);
        upsert(n);
        if (!seen.has(key)) {
          seen.add(key);
          changed = true;
          showBanner(n);
        }
      }
      if (changed) await AsyncStorage.setItem(SEEN_REVIEWS_KEY, JSON.stringify([...seen].slice(-200))).catch(() => undefined);
    })();
    return () => {
      cancelled = true;
    };
  }, [catalog, upsert, showBanner]);

  // Review requests arrive with the catalog: refresh it now and then while the app is open.
  useEffect(() => {
    const t = setInterval(() => {
      if (AppState.currentState === "active") refreshCatalog().catch(() => undefined);
    }, 3 * 60 * 1000);
    return () => clearInterval(t);
  }, [refreshCatalog]);

  const value = useMemo<NotificationsState>(
    () => ({
      notes,
      unread: notes.filter((n) => !n.read).length,
      banner,
      dismissBanner: () => setBanner(null),
      markAllRead: () => setNotes((prev) => prev.map((n) => ({ ...n, read: true }))),
      clear: () => setNotes((prev) => prev.filter((n) => n.state === "active")),
      startUpload,
      uploads,
    }),
    [notes, banner, startUpload, uploads]
  );
  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}

export function useNotifications(): NotificationsState {
  const ctx = useContext(NotificationsContext);
  if (!ctx) throw new Error("useNotifications must be used inside NotificationsProvider");
  return ctx;
}
