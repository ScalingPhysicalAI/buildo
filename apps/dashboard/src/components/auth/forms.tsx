"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

import { api } from "@/lib/api";

import { Button } from "../ui/Button";

const GATE_PATH: Record<string, string> = { ok: "/", "change-password": "/change-password", login: "/login" };

function useGo() {
  const router = useRouter();
  const params = useSearchParams();
  return (gate: string) => {
    const next = params.get("next");
    // Only same-site relative paths (no open redirect).
    const safeNext = next && /^\/(?![/\\])/.test(next) && !next.includes("\\") ? next : "/";
    router.replace(gate === "ok" ? safeNext : (GATE_PATH[gate] ?? "/login"));
    router.refresh();
  };
}

function ErrorText({ error }: { error: string | null }) {
  return error ? <p className="rounded-[var(--r-2)] bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p> : null;
}

export function LoginForm() {
  const go = useGo();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const { gate } = await api<{ gate: string }>("/api/auth/login", { body: { email, password } });
          go(gate);
        } catch (err) {
          setError((err as Error).message);
          setBusy(false);
        }
      }}
    >
      <div>
        <label className="label" htmlFor="email">Work email</label>
        <input id="email" className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
      </div>
      <div>
        <label className="label" htmlFor="password">Password</label>
        <input id="password" className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </div>
      <ErrorText error={error} />
      <Button variant="primary" className="w-full" loading={busy} type="submit">
        Sign in
      </Button>
    </form>
  );
}

export function ChangePasswordForm({ stayOnPage = false }: { stayOnPage?: boolean }) {
  const go = useGo();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (next !== confirm) return setError("The two new passwords don't match.");
        setBusy(true);
        setError(null);
        try {
          await api("/api/auth/password", { body: { current, next } });
          setDone(true);
          setCurrent("");
          setNext("");
          setConfirm("");
          if (!stayOnPage) go("ok");
        } catch (err) {
          setError((err as Error).message);
        }
        setBusy(false);
      }}
    >
      <div>
        <label className="label" htmlFor="current-password">Current password</label>
        <input id="current-password" className="input" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
      </div>
      <div>
        <label className="label" htmlFor="new-password">New password</label>
        <input id="new-password" className="input" type="password" autoComplete="new-password" required minLength={12} value={next} onChange={(e) => setNext(e.target.value)} />
        <p className="mt-1 text-xs text-muted">12+ characters, letters and numbers</p>
      </div>
      <div>
        <label className="label" htmlFor="confirm-password">Confirm new password</label>
        <input id="confirm-password" className="input" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </div>
      <ErrorText error={error} />
      {done && stayOnPage && <p className="rounded-[var(--r-2)] bg-ok-soft px-3 py-2 text-sm text-ok">Password changed. Your other sessions were signed out.</p>}
      <Button variant="primary" className="w-full" loading={busy} type="submit">
        Change password
      </Button>
    </form>
  );
}
