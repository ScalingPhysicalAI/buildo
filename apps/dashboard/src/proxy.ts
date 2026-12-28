import { NextResponse, type NextRequest } from "next/server";

import { sessionCookieName } from "@/lib/brand";

// First line of defence only. Real authorization happens server-side on
// every request (DB-backed session + role + row-level checks in
// src/server/*). This layer:
//   1. rejects cross-site state-changing API calls (CSRF), on top of the
//      SameSite=Strict session cookie;
//   2. bounces page requests without a session cookie straight to /login,
//      except the public pages: the front page (/welcome, also shown at "/"
//      to anyone without a session) and the public samples (/samples,
//      /samples/<id>), which server/samples.ts limits to the Preview
//      recordings staff picked. Their data comes from /api/samples/*, which needs no session.
// Paths here are relative to basePath (Next strips it from nextUrl.pathname).

const COOKIE = sessionCookieName(process.env.NODE_ENV === "production");
const PUBLIC_PAGES = ["/login", "/welcome", "/samples"];
const isPublicPage = (pathname: string) => PUBLIC_PAGES.includes(pathname) || /^\/samples\/[^/]+$/.test(pathname);
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
// Extra origins allowed to POST, e.g. the portal domain when the dashboard is
// served through the portal's /looni-dashboard (or /starforge-dashboard) rewrite.
const ALLOWED_ORIGINS = (process.env.DASHBOARD_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((s) => s.trim().replace(/\/+$/, ""))
  .filter(Boolean);

function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/api/")) {
    if (!SAFE_METHODS.has(request.method) && !sameOrigin(request)) {
      return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403 });
    }
    return NextResponse.next();
  }

  const hasCookie = !!request.cookies.get(COOKIE)?.value;
  // Visitors without a session see the front page at the root (the URL stays "/").
  if (!hasCookie && pathname === "/") {
    const url = request.nextUrl.clone(); // keeps basePath
    url.pathname = "/welcome";
    return NextResponse.rewrite(url);
  }
  if (!hasCookie && !isPublicPage(pathname)) {
    const url = request.nextUrl.clone(); // keeps basePath
    url.pathname = "/login";
    const target = pathname + request.nextUrl.search;
    url.search = pathname !== "/" ? `?next=${encodeURIComponent(target)}` : "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  // Static files the public pages need too: the brand marks, the 3D glove
  // model and the speech-to-text runtime (none of them is private).
  // "/" on its own: with a basePath, the pattern below does not match the bare root.
  matcher: ["/", "/((?!_next/static|_next/image|favicon.ico|looni-mark.png|starforge-mark.svg|starforge-wordmark.png|starforge-wordmark-dark.png|models/|ort/|landing/).*)"],
};
