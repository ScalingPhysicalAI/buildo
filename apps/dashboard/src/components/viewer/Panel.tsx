"use client";

import clsx from "clsx";
import { Maximize2, Minimize2 } from "lucide-react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

// One panel of the sensor viewer: a numbered title, optional toggles on the
// right, and an expand button that fills the viewer with it (Esc closes).

const ExpandContext = createContext<{ expanded: string | null; setExpanded: (id: string | null) => void }>({ expanded: null, setExpanded: () => {} });

export function PanelGroup({ children }: { children: ReactNode }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setExpanded(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);
  return <ExpandContext.Provider value={{ expanded, setExpanded }}>{children}</ExpandContext.Provider>;
}

export function Panel({
  id,
  n,
  title,
  hint,
  info,
  actions,
  className,
  bodyClassName,
  children,
}: {
  id: string;
  n?: number;
  title: string;
  hint?: string;
  /** Longer explanation, shown on hovering the title. */
  info?: string;
  actions?: ReactNode;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  const { expanded, setExpanded } = useContext(ExpandContext);
  const big = expanded === id;
  return (
    <section
      className={clsx(
        "flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-surface",
        big ? "fixed inset-3 z-50 shadow-2xl" : className
      )}
      aria-label={title}
    >
      <header className="flex min-h-10 shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <h3 className="min-w-0 truncate text-sm leading-none font-semibold" title={info}>
          {n !== undefined && <span className="text-accent-text">{n}. </span>}
          {title}
          {hint && <span className="ml-1.5 font-sans text-[11px] tracking-normal text-muted normal-case">{hint}</span>}
        </h3>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {actions}
          <button
            className="rounded-md p-1 text-muted hover:bg-bg-alt hover:text-ink"
            title={big ? "Back to the grid (Esc)" : "Expand"}
            onClick={() => setExpanded(big ? null : id)}
          >
            {big ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
          </button>
        </div>
      </header>
      <div className={clsx("relative min-h-0 flex-1", bodyClassName)}>{children}</div>
    </section>
  );
}

/** Small segmented toggle used in panel headers. */
export function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string, boolean?][]; onChange: (v: T) => void }) {
  return (
    <div className="flex rounded-md border border-line bg-bg-alt p-0.5 text-[11px] font-semibold">
      {options.map(([v, label, disabled]) => (
        <button
          key={v}
          disabled={disabled}
          onClick={() => onChange(v)}
          className={clsx("rounded px-1.5 py-0.5 disabled:opacity-30", value === v ? "bg-accent text-accent-ink" : "text-muted hover:text-ink")}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <div className="flex h-full min-h-24 items-center justify-center p-4 text-center text-xs text-muted">{children}</div>;
}
