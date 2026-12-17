"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect } from "react";

import { onPopState, recordPage } from "./history";

/** Keeps this tab's trail of dashboard pages for BackLink. Rendered once, in the root layout. */
export function NavTracker() {
  const pathname = usePathname();
  const search = useSearchParams();
  useEffect(() => {
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  useEffect(() => {
    const q = search.toString();
    recordPage(pathname + (q ? `?${q}` : ""));
  }, [pathname, search]);
  return null;
}
