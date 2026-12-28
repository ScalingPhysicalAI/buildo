import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { AuthShell } from "@/components/auth/AuthShell";
import { LoginForm } from "@/components/auth/forms";
import { gateFor, readSession } from "@/server/auth";

export const metadata = { title: "Sign in" };

export default async function LoginPage() {
  if (gateFor(await readSession()) === "ok") redirect("/");
  return (
    <AuthShell title="Sign in">
      <Suspense>
        <LoginForm />
      </Suspense>
      <p className="mt-4 border-t border-line pt-3 text-xs">
        <Link href="/samples" className="text-accent-text hover:underline">
          Public samples
        </Link>
      </p>
    </AuthShell>
  );
}
