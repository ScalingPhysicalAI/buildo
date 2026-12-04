import { redirect } from "next/navigation";
import { Suspense } from "react";

import { AuthShell } from "@/components/auth/AuthShell";
import { ChangePasswordForm } from "@/components/auth/forms";
import { gateFor, readSession } from "@/server/auth";

export const metadata = { title: "Choose a password" };

export default async function ChangePasswordPage() {
  const gate = gateFor(await readSession());
  if (gate === "login") redirect("/login");
  if (gate === "mfa") redirect("/login/verify");
  if (gate === "setup-2fa") redirect("/setup-2fa");
  if (gate === "ok") redirect("/settings");
  return (
    <AuthShell title="Choose your password" subtitle="You signed in with a temporary password. Replace it to continue.">
      <Suspense>
        <ChangePasswordForm />
      </Suspense>
    </AuthShell>
  );
}
