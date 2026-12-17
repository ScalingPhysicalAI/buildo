"use client";

import { BASE_PATH } from "@/lib/base-path";
import { BRAND } from "@/lib/brand";

// This tab's trail of dashboard pages (sessionStorage), so a back link can
// return to the page you actually came from (Review queue, a collector, a
// filtered list, ...) instead of a fixed one, and knows when there is no
// such page (opened from a shared link) so it never leaves the dashboard.
//
// The browser's own back/forward: Next re-renders on popstate, and that can
// happen before or after our popstate listener runs, so both orders are
// handled: recordPage() treats the page as "went back" when a popstate for it
// is pending, and onPopState() undoes the push if the page was recorded first.
// Sign-in pages are never kept: going "back" there would be wrong.

const KEY = `${BRAND.storage}-nav-trail`;
const MAX = 50;
let pendingPop: string | null = null;

function read(): string[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function write(trail: string[]) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(trail.slice(-MAX)));
  } catch {
    // storage unavailable: back links fall back to their default page
  }
}

const isAuthPage = (path: string) => /^\/(login|change-password)(\/|\?|$)/.test(path);

/** The current page as the app sees it (without the basePath). */
function currentUrl(): string {
  const path = window.location.pathname;
  const rel = BASE_PATH && path.startsWith(BASE_PATH) ? path.slice(BASE_PATH.length) || "/" : path;
  return rel + window.location.search;
}

/** Records one page view (from the router). */
export function recordPage(url: string) {
  if (isAuthPage(url)) return write([]);
  const trail = read();
  const wentBack = pendingPop === url;
  pendingPop = null;
  if (trail[trail.length - 1] === url) return; // reload or same page
  if (wentBack && trail[trail.length - 2] === url) trail.pop();
  else trail.push(url);
  write(trail);
}

/** The browser's back/forward button. */
export function onPopState() {
  const url = currentUrl();
  const trail = read();
  // Already recorded as a new page (A, B, A): it was a step back to A.
  if (trail[trail.length - 1] === url && trail[trail.length - 3] === url) {
    write(trail.slice(0, -2));
    pendingPop = null;
  } else {
    pendingPop = url;
  }
}

/** True when the page before this one in this tab was a dashboard page. */
export function hasPreviousPage(): boolean {
  return read().length >= 2;
}
