import { redirect } from "next/navigation";
import { Suspense } from "react";

import { AuthShell } from "@/components/auth/AuthShell";
import { SetupTotpForm } from "@/components/auth/forms";
import { gateFor, readSession } from "@/server/auth";

export const metadata = { title: "Set up two-factor" };

export default async function SetupTotpPage() {
  const ctx = await readSession();
  const gate = gateFor(ctx);
  if (gate === "login") redirect("/login");
  if (gate === "mfa") redirect("/login/verify");
  if (ctx?.staff.totpEnabledAt) redirect("/");
  return (
    <AuthShell title="Protect your account" subtitle="Two-factor sign-in is required for staff who can see decrypted recordings.">
      <Suspense>
        <SetupTotpForm />
      </Suspense>
    </AuthShell>
  );
}
