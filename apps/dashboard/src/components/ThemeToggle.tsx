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
  const set = (m: Mode) => {
    setMode(m);
    localStorage.setItem(`${BRAND.storage}-theme`, m);
    apply(m);
  };
  if (BRAND.darkOnly) return null; // e.g. Starforge: dark only, like the developer portal
  const items: [Mode, typeof Sun, string][] = [
    ["light", Sun, "Light"],
    ["system", Monitor, "System"],
    ["dark", Moon, "Dark"],
  ];
  return (
    <div className="inline-flex rounded-lg border border-line bg-surface-2 p-0.5" role="radiogroup" aria-label="Theme">
      {items.map(([m, Icon, label]) => (
        <button
          key={m}
          role="radio"
          aria-checked={mode === m}
          title={label}
          onClick={() => set(m)}
          className={`rounded-md p-1.5 transition ${mode === m ? "bg-accent-soft text-accent-text" : "text-muted hover:text-ink"}`}
        >
          <Icon className="size-3.5" />
        </button>
      ))}
    </div>
  );
}
