import { withBase } from "@/lib/base-path";
import { ShieldCheck } from "lucide-react";
import Image from "next/image";

import { Nav, SignOut } from "@/components/shell/Nav";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Avatar } from "@/components/ui/Avatar";
import { isSuper, ROLE_LABEL } from "@/server/access";
import { requireStaffPage } from "@/server/auth";
import { queueSummary } from "@/server/queries";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { staff } = await requireStaffPage();
  // Admins: episodes from their team still to review (super admins have no queue).
  const queueCount = isSuper(staff) ? 0 : (await queueSummary(staff)).toReview;
  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-line bg-surface-2/60 px-3 py-4 backdrop-blur md:flex">
        <div className="mb-6 flex items-center gap-2.5 px-2">
          <Image src={withBase("/looni-mark.png")} alt="" width={30} height={30} className="rounded-lg" />
          <div className="font-display text-xl leading-none tracking-wider">LOONI DASHBOARD</div>
        </div>
        <Nav superAdmin={isSuper(staff)} queueCount={queueCount} />
        <div className="mt-auto space-y-3 px-1">
          <ThemeToggle />
          <div className="flex items-center gap-2.5 rounded-xl border border-line bg-surface p-2">
            <Avatar name={staff.name} size={30} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{staff.name}</div>
              <div className="flex items-center gap-1 text-[11px] text-muted">
                {isSuper(staff) && <ShieldCheck className="size-3 text-accent" />}
                {ROLE_LABEL[staff.role]}
              </div>
            </div>
            <SignOut />
          </div>
        </div>
      </aside>
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-20 border-b border-line bg-bg/85 px-4 pt-2.5 pb-2 backdrop-blur md:hidden">
          <div className="mb-2 flex items-center justify-between">
            <div className="font-display text-lg tracking-wider">LOONI DASHBOARD</div>
            <div className="flex items-center gap-2">
              <ThemeToggle />
              <SignOut />
            </div>
          </div>
          <Nav superAdmin={isSuper(staff)} queueCount={queueCount} row />
        </header>
        <main className="mx-auto w-full max-w-[1400px] px-4 py-6 md:px-8 md:py-8">{children}</main>
      </div>
    </div>
  );
}
