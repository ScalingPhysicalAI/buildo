"use client";

import { useSyncExternalStore } from "react";

import { fmtDate, fmtRelative } from "@/lib/format";

const subscribe = () => () => {};

/**
 * A date in the reader's own time zone. The server can't know it, so the
 * server render (and hydration) shows UTC, and the browser switches to local
 * time straight after.
 */
export function When({ at, relative = false }: { at: Date | string; relative?: boolean }) {
  const local = useSyncExternalStore(subscribe, () => true, () => false);
  const d = new Date(at);
  const text = !local ? `${fmtDate(d, "UTC")} UTC` : relative ? fmtRelative(d) : fmtDate(d);
  return (
    <time dateTime={d.toISOString()} title={local && relative ? fmtDate(d) : undefined}>
      {text}
    </time>
  );
}
