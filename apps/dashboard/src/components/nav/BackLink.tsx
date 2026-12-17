"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { hasPreviousPage } from "./history";

/**
 * "← Back" to the page you came from in this tab (keeping its filters and
 * scroll). Opened from a shared link or a new tab, it goes to `href` with
 * `label` instead. Still a real link, so open-in-new-tab works.
 */
export function BackLink({ href, label, className, iconClassName = "size-4" }: { href: string; label: string; className?: string; iconClassName?: string }) {
  const router = useRouter();
  const [inApp, setInApp] = useState(false);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- sessionStorage is only readable after mount
  useEffect(() => setInApp(hasPreviousPage()), []);
  return (
    <Link
      href={href}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0 || !hasPreviousPage()) return;
        e.preventDefault();
        router.back();
      }}
    >
      <ArrowLeft className={iconClassName} /> {inApp ? "Back" : label}
    </Link>
  );
}
