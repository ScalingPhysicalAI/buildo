"use client";

import { useEffect, useRef } from "react";

import { type PlayerClock, SPEEDS } from "./clock";

export const SHORTCUTS: [string, string][] = [
  ["Space / K", "Play · pause"],
  ["J / L", "Slower · faster"],
  ["← / →", "−5 s · +5 s (Shift: 1 s)"],
  [", / .", "Previous · next frame"],
  ["0–9", "Jump to 0–90 %"],
  ["O", "Hand-tracker overlay"],
  ["F", "Full screen viewer"],
];

/** The player's keyboard shortcuts (ignored while typing). */
export function usePlayerKeys(
  clock: PlayerClock,
  actions: { stepFrame: (dir: 1 | -1) => void; toggleOverlay: () => void; fullscreen: () => void; toggleHelp?: () => void }
) {
  const ref = useRef(actions);
  useEffect(() => {
    ref.current = actions;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
      // Space always drives the player, never "clicks" a focused button or scrolls.
      if (e.key === " " && el.closest("button")) (el.closest("button") as HTMLButtonElement).blur();
      const a = ref.current;
      const r = clock.state.rate;
      switch (e.key) {
        case " ":
        case "k":
          e.preventDefault();
          clock.toggle();
          break;
        case "j":
          clock.setRate([...SPEEDS].reverse().find((s) => s < r) ?? 0.25);
          break;
        case "l":
          clock.setRate(SPEEDS.find((s) => s > r) ?? 5);
          break;
        case "ArrowLeft":
          e.preventDefault();
          clock.seek(clock.state.timeMs - (e.shiftKey ? 1000 : 5000));
          break;
        case "ArrowRight":
          e.preventDefault();
          clock.seek(clock.state.timeMs + (e.shiftKey ? 1000 : 5000));
          break;
        case ",":
          a.stepFrame(-1);
          break;
        case ".":
          a.stepFrame(1);
          break;
        case "o":
          a.toggleOverlay();
          break;
        case "f":
          a.fullscreen();
          break;
        case "?":
          a.toggleHelp?.();
          break;
        default:
          if (/^[0-9]$/.test(e.key)) clock.seek((Number(e.key) / 10) * clock.state.durationMs);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " " && !(e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [clock]);
}
