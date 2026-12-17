import clsx from "clsx";

export type Tone = "muted" | "info" | "ok" | "bad" | "warn" | "accent";

const tones: Record<Tone, string> = {
  muted: "bg-bg-alt text-muted",
  info: "bg-info-soft text-info",
  ok: "bg-ok-soft text-ok",
  bad: "bg-bad-soft text-bad",
  warn: "bg-warn-soft text-warn",
  accent: "bg-accent-soft text-accent-text",
};

export function Badge({ tone = "muted", children, className }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  return (
    <span className={clsx("inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-semibold whitespace-nowrap", tones[tone], className)}>
      {children}
    </span>
  );
}
