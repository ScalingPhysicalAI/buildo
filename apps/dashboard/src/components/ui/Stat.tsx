import type { LucideIcon } from "lucide-react";

export function Stat({ label, value, hint, icon: Icon }: { label: string; value: React.ReactNode; hint?: React.ReactNode; icon?: LucideIcon }) {
  return (
    <div className="card p-4">
      <div className="flex items-center justify-between text-muted">
        <span className="text-[11px] font-semibold tracking-[0.08em] uppercase">{label}</span>
        {Icon && <Icon className="size-4" />}
      </div>
      <div className="mt-2 font-display text-[34px] leading-none tracking-wide">{value}</div>
      {hint && <div className="mt-1.5 text-xs text-muted">{hint}</div>}
    </div>
  );
}
