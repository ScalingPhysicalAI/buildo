export function fmtDuration(totalSec: number | null | undefined): string {
  if (totalSec == null || !Number.isFinite(totalSec)) return "—";
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}h ${m.toString().padStart(2, "0")}m` : m ? `${m}m ${r.toString().padStart(2, "0")}s` : `${r}s`;
}

export function fmtClock(ms: number): string {
  // Round to tenths first so 59.97 s shows as 1:00.0, not 0:60.0.
  const t = Math.round(Math.max(0, ms) / 100) / 10;
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

export function fmtBytes(n: number | null | undefined): string {
  if (n == null) return "—";
  const u = ["B", "KB", "MB", "GB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${u[i]}`;
}

export function fmtDate(d: Date | string, timeZone?: string): string {
  // With a fixed zone (the server-rendered fallback) the locale is fixed too, so server and browser print the same text.
  return new Date(d).toLocaleString(timeZone ? "en-US" : undefined, { dateStyle: "medium", timeStyle: "short", timeZone });
}

export function fmtRelative(d: Date | string): string {
  const diff = Date.now() - new Date(d).getTime();
  const m = Math.round(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const days = Math.round(h / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(d).toLocaleDateString();
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
}
