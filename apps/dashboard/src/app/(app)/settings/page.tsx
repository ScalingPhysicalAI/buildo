import { ShieldCheck, ShieldOff } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";

import { SttProviders } from "@/components/admin/SttProviders";
import { ChangePasswordForm } from "@/components/auth/forms";
import { ThemeToggle } from "@/components/ThemeToggle";
import { PageHeader } from "@/components/ui/PageHeader";
import { fmtRelative } from "@/lib/format";
import { isSuper } from "@/server/access";
import { requireStaffPage } from "@/server/auth";
import { prisma } from "@/server/db";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const { staff, session } = await requireStaffPage();
  const [providers, sessions] = await Promise.all([
    isSuper(staff)
      ? prisma.sttProvider.findMany({ select: { id: true, name: true, kind: true, model: true, baseUrl: true, enabled: true }, orderBy: { name: "asc" } })
      : Promise.resolve([]),
    prisma.staffSession.findMany({
      where: { staffId: staff.id, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastSeenAt: "desc" },
      take: 10,
    }),
  ]);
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
            <dd>{isSuper(staff) ? "Super admin" : "Executive"}</dd>
            <dt className="text-muted">Two-factor</dt>
            <dd>
              {staff.totpEnabledAt ? (
                <span className="inline-flex items-center gap-1 text-ok">
                  <ShieldCheck className="size-4" /> On
                </span>
              ) : (
                <span className="inline-flex items-center gap-2 text-warn">
                  <ShieldOff className="size-4" /> Off ·{" "}
                  <Link className="text-accent underline" href="/setup-2fa">
                    turn it on
                  </Link>
                </span>
              )}
            </dd>
            <dt className="text-muted">Theme</dt>
            <dd>
              <ThemeToggle />
            </dd>
          </dl>
          <h3 className="label mt-6">Signed-in devices</h3>
          <ul className="space-y-1.5 text-sm">
            {sessions.map((s) => (
              <li key={s.id} className="flex justify-between gap-3">
                <span className="truncate text-muted">{s.userAgent?.replace(/\(.*?\)/g, "").slice(0, 60) ?? "unknown"}</span>
                <span className="shrink-0 text-xs">{s.id === session.id ? "this device" : fmtRelative(s.lastSeenAt)}</span>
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
        {isSuper(staff) && (
          <section className="card p-5 lg:col-span-2">
            <h2 className="font-semibold">Speech-to-text providers</h2>
            <p className="mb-4 text-sm text-muted">
              Chrome&apos;s built-in recognition is the default. Plug in any other service here; reviewers pick one in the annotation panel. Audio is sent to the provider by
              the server, so keys stay private.
            </p>
            <SttProviders providers={providers} />
          </section>
        )}
      </div>
    </>
  );
}
