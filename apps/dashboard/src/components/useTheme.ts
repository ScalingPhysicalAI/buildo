"use client";

import { useSyncExternalStore } from "react";

/** The page's current theme ("light" | "dark"), for canvases that read CSS colours once. */
export function useTheme(): string {
  return useSyncExternalStore(
    (onChange) => {
      const mo = new MutationObserver(onChange);
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      return () => mo.disconnect();
    },
    () => document.documentElement.dataset.theme ?? "light",
    () => "dark"
  );
}
