import { BrandLogo } from "@/components/BrandLogo";
import { Nav, SignOut } from "@/components/shell/Nav";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Avatar } from "@/components/ui/Avatar";
import { isSuper, ROLE_LABEL, visibleCollectorIds } from "@/server/access";
import { requireStaffPage } from "@/server/auth";
import { countToReview } from "@/server/queries";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { staff } = await requireStaffPage();
  // Admins: episodes from their team still to review (super admins have no queue).
  const team = isSuper(staff) ? "all" : await visibleCollectorIds(staff);
  const queueCount = team === "all" ? 0 : await countToReview(team);
  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-line bg-surface-2 px-3 py-4 md:flex">
        <div className="mb-6 px-2">
          <BrandLogo />
        </div>
        <Nav superAdmin={isSuper(staff)} queueCount={queueCount} />
        <div className="mt-auto space-y-3 px-1">
          <ThemeToggle />
          <div className="flex items-center gap-2.5 border-t border-line pt-3">
            <Avatar name={staff.name} size={28} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium">{staff.name}</div>
              <div className="font-mono text-[11px] text-muted">{ROLE_LABEL[staff.role]}</div>
            </div>
            <SignOut />
          </div>
        </div>
      </aside>
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-20 border-b border-line bg-surface-2 px-4 pt-2.5 pb-2 md:hidden">
          <div className="mb-2 flex items-center justify-between">
            <BrandLogo size="sm" />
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
