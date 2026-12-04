import type { NextConfig } from "next";

// The Looni review dashboard (apps/dashboard) is a separate deployment built
// with basePath "/looni-dashboard". Setting LOONI_DASHBOARD_ORIGIN (its own
// deployment URL, e.g. https://looni-dashboard.vercel.app) serves it at
// <portal>/looni-dashboard via this rewrite (Next multi-zones).
const dashboardOrigin = process.env.LOONI_DASHBOARD_ORIGIN?.replace(/\/+$/, "");

const nextConfig: NextConfig = {
  async rewrites() {
    if (!dashboardOrigin) return [];
    return [
      { source: "/looni-dashboard", destination: `${dashboardOrigin}/looni-dashboard` },
      { source: "/looni-dashboard/:path*", destination: `${dashboardOrigin}/looni-dashboard/:path*` },
    ];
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
