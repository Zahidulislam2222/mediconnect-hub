import { useSyncExternalStore } from "react";

/** Whether the window is at least this many CSS pixels wide, kept up to date. */
export function useMinWidth(pixels: number): boolean {
  const query = `(min-width: ${pixels}px)`;
  return useSyncExternalStore(
    changed => { const list = window.matchMedia?.(query); list?.addEventListener("change", changed); return () => list?.removeEventListener("change", changed); },
    () => window.matchMedia?.(query).matches ?? window.innerWidth >= pixels,
  );
}
