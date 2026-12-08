import type { NextConfig } from "next";

// Security headers for every response. The CSP is strict: no third-party
// scripts at all, media only from blob:/data: (decoded frames), and the
// microphone only for this origin (narration / speech-to-text).
const csp = [
  "default-src 'self'",
  // Next's runtime needs inline scripts for hydration; 'unsafe-eval' only in dev (React refresh).
  // 'wasm-unsafe-eval': WebAssembly only (in-browser speech-to-text), not JS eval.
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "font-src 'self'",
  // Hugging Face: the public Whisper model files for speech-to-text (downloaded,
  // then cached by the browser). Nothing is ever sent there: audio stays local.
  "connect-src 'self' https://huggingface.co https://*.huggingface.co https://*.hf.co",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Permissions-Policy", value: "microphone=(self), camera=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];

// Served under a sub-path when DASHBOARD_BASE_PATH is set (e.g. "/looni-dashboard" or "/starforge-dashboard"
// behind the portal's rewrite); at the root otherwise.
const basePath = process.env.DASHBOARD_BASE_PATH || undefined;

const nextConfig: NextConfig = {
  basePath,
  env: { NEXT_PUBLIC_BASE_PATH: basePath ?? "", NEXT_PUBLIC_DASHBOARD_BRAND: process.env.DASHBOARD_BRAND === "starforge" ? "starforge" : "looni" },
  transpilePackages: ["@looni/episode"],
  poweredByHeader: false,
  // The decryptor only runs in Node route handlers; keep Prisma external.
  serverExternalPackages: ["@prisma/client", "bcryptjs"],
  experimental: {
    // Same Turbopack dev-cache workaround as apps/portal.
    turbopackFileSystemCacheForDev: false,
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  // Served under a sub-path: the bare domain (e.g. Vercel's deployment
  // preview) has nothing at "/", so send it to the dashboard.
  async redirects() {
    return basePath ? [{ source: "/", destination: basePath, basePath: false, permanent: false }] : [];
  },
};

export default nextConfig;
