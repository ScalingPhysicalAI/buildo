"use client";

import clsx from "clsx";
import { Maximize2, Minimize2 } from "lucide-react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

// One panel of the sensor viewer: a title, optional toggles on the right, and
// an expand button that fills the viewer with it (Esc closes).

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
  title,
  actions,
  className,
  bodyClassName,
  children,
}: {
  id: string;
  title: string;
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
        "flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[var(--r-2)] border border-line bg-surface",
        big ? "fixed inset-3 z-50 shadow-pop" : className
      )}
      aria-label={title}
    >
      <header className="flex h-8 shrink-0 items-center gap-2 border-b border-line bg-surface-2 px-2.5">
        <h3 className="label min-w-fit truncate">{title}</h3>
        <div className="ml-auto flex min-w-0 items-center gap-1 overflow-x-auto">
          {actions}
          <button
            className="shrink-0 rounded-[var(--r-1)] p-1 text-muted hover:bg-bg-alt hover:text-ink"
            title={big ? "Back to the grid (Esc)" : "Expand"}
            aria-label={big ? "Back to the grid" : "Expand"}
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
    <div className="flex shrink-0 rounded-[var(--r-1)] border border-line bg-bg-alt p-px font-mono text-[10.5px] font-medium">
      {options.map(([v, label, disabled]) => (
        <button
          key={v}
          disabled={disabled}
          onClick={() => onChange(v)}
          className={clsx("rounded-[var(--r-1)] px-1.5 py-0.5 disabled:opacity-30", value === v ? "bg-accent text-accent-ink" : "text-muted hover:text-ink")}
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
