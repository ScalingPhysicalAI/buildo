import { redirect } from "next/navigation";
import { Suspense } from "react";

import { AuthShell } from "@/components/auth/AuthShell";
import { VerifyForm } from "@/components/auth/forms";
import { gateFor, readSession } from "@/server/auth";

export const metadata = { title: "Two-factor" };

export default async function VerifyPage() {
  const gate = gateFor(await readSession());
  if (gate === "login") redirect("/login");
  if (gate !== "mfa") redirect("/");
  return (
    <AuthShell title="Two-factor check" subtitle="Enter the 6-digit code from your authenticator app.">
      <Suspense>
        <VerifyForm />
      </Suspense>
    </AuthShell>
  );
}
