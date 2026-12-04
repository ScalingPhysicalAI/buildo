import { NextResponse, type NextRequest } from "next/server";

// First line of defence only. Real authorization happens server-side on
// every request (DB-backed session + role + row-level checks in
// src/server/*). This layer:
//   1. rejects cross-site state-changing API calls (CSRF), on top of the
//      SameSite=Strict session cookie;
//   2. bounces page requests without a session cookie straight to /login.

const COOKIE = process.env.NODE_ENV === "production" ? "__Host-looni_staff" : "looni_staff";
const PUBLIC_PAGES = ["/login"];
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/api/")) {
    if (!SAFE_METHODS.has(request.method)) {
      const origin = request.headers.get("origin");
      const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
      let sameOrigin = false;
      try {
        sameOrigin = !!origin && !!host && new URL(origin).host === host;
      } catch {
        sameOrigin = false;
      }
      if (!sameOrigin) return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403 });
    }
    return NextResponse.next();
  }

  const hasCookie = !!request.cookies.get(COOKIE)?.value;
  if (!hasCookie && !PUBLIC_PAGES.includes(pathname)) {
    const url = new URL("/login", request.url);
    if (pathname !== "/") url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|looni-mark.png).*)"],
};
