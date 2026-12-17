"use client";

import { useEffect } from "react";

import type { PlayerClock } from "./clock";

// Makes recordings hard to capture or save from the page. A website can't
// stop OS-level screen recording or a camera pointed at the screen; this
// takes away the easy routes and keeps leaks traceable (with the watermark):
//   - everything marked [data-protected] goes black, and playback pauses,
//     whenever this window loses focus or is hidden (starting a screen
//     recorder or snipping tool means clicking away first);
//   - PrintScreen blanks the view for a moment and overwrites the clipboard;
//   - no right-click menu ("Save image as") and no dragging on the data;
//   - Ctrl/Cmd+S (save page) and Ctrl/Cmd+P (print) do nothing; printing
//     shows a blank page (globals.css).
// The CSS for html[data-shield] is in globals.css.

const SHIELD = "shield";

export function useCaptureGuard(clock: PlayerClock) {
  useEffect(() => {
    const root = document.documentElement;
    let flash: ReturnType<typeof setTimeout> | null = null;
    const shield = () => {
      clock.pause();
      root.dataset[SHIELD] = "1";
    };
    const unshield = () => {
      if (flash || document.hidden || !document.hasFocus()) return;
      delete root.dataset[SHIELD];
    };
    const onVisibility = () => (document.hidden ? shield() : unshield());
    const protectedTarget = (e: Event) => e.target instanceof Element && !!e.target.closest("[data-protected]");
    const onContext = (e: MouseEvent) => protectedTarget(e) && e.preventDefault();
    const onDrag = (e: DragEvent) => protectedTarget(e) && e.preventDefault();
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && (k === "s" || k === "p")) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (e.key === "PrintScreen") {
        shield();
        void navigator.clipboard?.writeText("").catch(() => undefined);
        if (flash) clearTimeout(flash);
        flash = setTimeout(() => {
          flash = null;
          unshield();
        }, 1500);
      }
    };
    if (document.hidden || !document.hasFocus()) shield();
    window.addEventListener("blur", shield);
    window.addEventListener("focus", unshield);
    // "Click to continue": focus can come back without a focus event.
    document.addEventListener("pointerdown", unshield, true);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("contextmenu", onContext);
    document.addEventListener("dragstart", onDrag);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    return () => {
      if (flash) clearTimeout(flash);
      delete root.dataset[SHIELD];
      window.removeEventListener("blur", shield);
      window.removeEventListener("focus", unshield);
      document.removeEventListener("pointerdown", unshield, true);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("contextmenu", onContext);
      document.removeEventListener("dragstart", onDrag);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
    };
  }, [clock]);
}
