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

export function Badge({ tone = "muted", children }: { tone?: Tone; children: React.ReactNode }) {
  return (
    <span className={clsx("inline-flex items-center gap-1 rounded-[var(--r-1)] px-1.5 py-px font-mono text-[11px] font-medium tracking-wide whitespace-nowrap uppercase", tones[tone])}>
      {children}
    </span>
  );
}
