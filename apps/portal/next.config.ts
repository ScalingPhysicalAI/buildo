import type { NextConfig } from "next";

// The review dashboards (apps/dashboard) are separate deployments of the same
// app: Looni (basePath "/looni-dashboard") and Starforge (DASHBOARD_BRAND=
// starforge, basePath "/starforge-dashboard"). Setting LOONI_DASHBOARD_ORIGIN /
// STARFORGE_DASHBOARD_ORIGIN (each deployment's own URL, e.g.
// https://looni-dashboard.vercel.app) serves it at <portal>/<basePath> via
// these rewrites (Next multi-zones).
const zones = [
  ["/looni-dashboard", process.env.LOONI_DASHBOARD_ORIGIN],
  ["/starforge-dashboard", process.env.STARFORGE_DASHBOARD_ORIGIN],
] as const;

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Baseline hardening for the portal's own pages and API (the dashboards
  // behind the rewrites send their own, stricter set): no framing
  // (clickjacking), no MIME sniffing, and no reset tokens leaking in Referer.
  async headers() {
    return [
      {
        source: "/((?!looni-dashboard|starforge-dashboard).*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
    ];
  },
  async rewrites() {
    return zones.flatMap(([path, raw]) => {
      const origin = raw?.replace(/\/+$/, "");
      if (!origin) return [];
      return [
        { source: path, destination: `${origin}${path}` },
        { source: `${path}/:path*`, destination: `${origin}${path}/:path*` },
      ];
    });
  },
  // packages/buildo-schema/ts ships raw TypeScript (main: src/index.ts).
  transpilePackages: ["@buildo/schema", "@looni/episode"],
  experimental: {
    // Turbopack's on-disk dev cache repeatedly corrupts on this repo's
    // filesystem (Rust panics: "Unable to open static sorted file", "range
    // start index out of range") and takes the whole dev server down with
    // it. Keeping the cache in memory instead avoids the crash.
    turbopackFileSystemCacheForDev: false,
  },
};

export default nextConfig;
