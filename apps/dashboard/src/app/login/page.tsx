import { redirect } from "next/navigation";
import { Suspense } from "react";

import { AuthShell } from "@/components/auth/AuthShell";
import { LoginForm } from "@/components/auth/forms";
import { gateFor, readSession } from "@/server/auth";

export const metadata = { title: "Sign in" };

export default async function LoginPage() {
  if (gateFor(await readSession()) === "ok") redirect("/");
  return (
    <AuthShell title="Sign in" subtitle="Review recordings from your data collectors.">
      <Suspense>
        <LoginForm />
      </Suspense>
    </AuthShell>
  );
}
