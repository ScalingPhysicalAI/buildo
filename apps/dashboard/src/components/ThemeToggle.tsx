"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";

import { BRAND } from "@/lib/brand";

type Mode = "light" | "dark" | "system";

function apply(mode: Mode) {
  const dark = mode === "dark" || (mode === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

export function ThemeToggle() {
  const [mode, setMode] = useState<Mode>("system");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read persisted preference once on mount
    setMode((localStorage.getItem(`${BRAND.storage}-theme`) as Mode) || "system");
  }, []);
  // "System" follows the OS when it switches between light and dark.
  useEffect(() => {
    if (mode !== "system") return;
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const on = () => apply("system");
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [mode]);
  const set = (m: Mode) => {
    setMode(m);
    localStorage.setItem(`${BRAND.storage}-theme`, m);
    apply(m);
  };
  if (BRAND.darkOnly) return null;
  const items: [Mode, typeof Sun, string][] = [
    ["light", Sun, "Light"],
    ["system", Monitor, "System"],
    ["dark", Moon, "Dark"],
  ];
  return (
    <div className="inline-flex rounded-[var(--r-2)] border border-line bg-surface-2 p-0.5" role="radiogroup" aria-label="Theme">
      {items.map(([m, Icon, label]) => (
        <button
          key={m}
          role="radio"
          aria-checked={mode === m}
          title={label}
          aria-label={label}
          onClick={() => set(m)}
          className={`rounded-[var(--r-1)] p-1.5 transition-colors ${mode === m ? "bg-accent-soft text-accent-text" : "text-muted hover:text-ink"}`}
        >
          <Icon className="size-3.5" />
        </button>
      ))}
    </div>
  );
}
