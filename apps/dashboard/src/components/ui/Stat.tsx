export function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="card p-3.5">
      <div className="label mb-0">{label}</div>
      <div className="mt-2 font-mono text-2xl leading-7 font-medium tabular-nums">{value}</div>
      {hint && <div className="mt-1 font-mono text-[11px] text-muted">{hint}</div>}
    </div>
  );
}
