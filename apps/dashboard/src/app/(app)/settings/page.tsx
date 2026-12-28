import { Suspense } from "react";

import { ChangePasswordForm } from "@/components/auth/forms";
import { ThemeToggle } from "@/components/ThemeToggle";
import { BRAND } from "@/lib/brand";
import { PageHeader } from "@/components/ui/PageHeader";
import { When } from "@/components/ui/When";
import { ROLE_LABEL } from "@/server/access";
import { requireStaffPage } from "@/server/auth";
import { prisma } from "@/server/db";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const { staff, session } = await requireStaffPage();
  const sessions = await prisma.staffSession.findMany({
    where: { staffId: staff.id, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { lastSeenAt: "desc" },
    take: 10,
  });
  return (
    <>
      <PageHeader title="Settings" />
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card p-5">
          <h2 className="mb-4 font-semibold">Account</h2>
          <dl className="mb-4 grid grid-cols-[120px_1fr] gap-y-2 text-sm">
            <dt className="text-muted">Name</dt>
            <dd>{staff.name}</dd>
            <dt className="text-muted">Email</dt>
            <dd>{staff.email}</dd>
            <dt className="text-muted">Role</dt>
            <dd>{ROLE_LABEL[staff.role]}</dd>
            {!BRAND.darkOnly && (
              <>
                <dt className="text-muted">Theme</dt>
                <dd>
                  <ThemeToggle />
                </dd>
              </>
            )}
          </dl>
          <h3 className="label mt-6">Signed-in devices</h3>
          <ul className="space-y-1.5 text-sm">
            {sessions.map((s) => (
              <li key={s.id} className="flex justify-between gap-3">
                <span className="truncate text-muted">{s.userAgent?.replace(/\(.*?\)/g, "").slice(0, 60) ?? "unknown"}</span>
                <span className="shrink-0 text-xs">{s.id === session.id ? "this device" : <When at={s.lastSeenAt} relative />}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="card p-5">
          <h2 className="mb-4 font-semibold">Change password</h2>
          <Suspense>
            <ChangePasswordForm stayOnPage />
          </Suspense>
        </section>
      </div>
    </>
  );
}
