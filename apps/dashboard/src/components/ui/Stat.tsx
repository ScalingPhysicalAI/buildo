import type { LucideIcon } from "lucide-react";

export function Stat({ label, value, hint, icon: Icon }: { label: string; value: React.ReactNode; hint?: React.ReactNode; icon?: LucideIcon }) {
  return (
    <div className="card p-4">
      <div className="flex items-center justify-between text-muted">
        <span className="text-[13px] font-semibold">{label}</span>
        {Icon && <Icon className="size-4" />}
      </div>
      <div className="mt-2 text-[28px] leading-none font-semibold tabular-nums">{value}</div>
      {hint && <div className="mt-1.5 text-xs text-muted">{hint}</div>}
    </div>
  );
}
