import { withBase } from "@/lib/base-path";
import Image from "next/image";

import { ThemeToggle } from "../ThemeToggle";

export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden px-4 py-10">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-70"
        style={{ background: "radial-gradient(60rem 30rem at 85% -10%, var(--accent-soft), transparent 60%), radial-gradient(40rem 24rem at -10% 110%, var(--bg-alt), transparent 60%)" }}
      />
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <div className="relative w-full max-w-[400px]">
        <div className="mb-6 flex items-center gap-3">
          <Image src={withBase("/looni-mark.png")} alt="" width={40} height={40} className="rounded-xl" priority />
          <div>
            <div className="font-display text-2xl leading-none tracking-wider">LOONI DASHBOARD</div>
            <div className="text-xs text-muted">Internal · staff only</div>
          </div>
        </div>
        <div className="card p-6">
          <h1 className="text-xl font-semibold">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
          <div className="mt-5">{children}</div>
        </div>
        <p className="mt-4 text-center text-xs text-muted">Access is logged. Recordings are decrypted only for authorised staff.</p>
      </div>
    </div>
  );
}
