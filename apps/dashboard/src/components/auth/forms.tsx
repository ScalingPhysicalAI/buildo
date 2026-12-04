"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

import { api } from "@/lib/api";

import { Button } from "../ui/Button";

const GATE_PATH: Record<string, string> = { ok: "/", mfa: "/login/verify", "setup-2fa": "/setup-2fa", "change-password": "/change-password", login: "/login" };

function useGo() {
  const router = useRouter();
  const params = useSearchParams();
  return (gate: string) => {
    const next = params.get("next");
    // Only same-site relative paths (no open redirect).
    const safeNext = next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
    router.replace(gate === "ok" ? safeNext : (GATE_PATH[gate] ?? "/login"));
    router.refresh();
  };
}

function ErrorText({ error }: { error: string | null }) {
  return error ? <p className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p> : null;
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
      <p className="text-xs text-muted">No self sign-up. Ask a super admin for an account.</p>
    </form>
  );
}

function CodeInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input
      className="input text-center font-mono text-2xl tracking-[0.5em]"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]{6}"
      maxLength={6}
      placeholder="000000"
      required
      autoFocus
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
    />
  );
}

export function VerifyForm() {
  const go = useGo();
  const [code, setCode] = useState("");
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
          const { gate } = await api<{ gate: string }>("/api/auth/verify", { body: { code } });
          go(gate);
        } catch (err) {
          setError((err as Error).message);
          setCode("");
          setBusy(false);
        }
      }}
    >
      <CodeInput value={code} onChange={setCode} />
      <ErrorText error={error} />
      <Button variant="primary" className="w-full" loading={busy} type="submit" disabled={code.length !== 6}>
        Verify
      </Button>
    </form>
  );
}

export function SetupTotpForm() {
  const go = useGo();
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!setup) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted">
          You&apos;ll need an authenticator app (Google Authenticator, 1Password, Authy, Microsoft Authenticator…).
        </p>
        <ErrorText error={error} />
        <Button
          variant="primary"
          className="w-full"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              setSetup(await api("/api/auth/totp/setup", { method: "POST" }));
            } catch (err) {
              setError((err as Error).message);
            }
            setBusy(false);
          }}
        >
          Set up two-factor
        </Button>
      </div>
    );
  }
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const { gate } = await api<{ gate: string }>("/api/auth/totp/enable", { body: { code } });
          go(gate);
        } catch (err) {
          setError((err as Error).message);
          setBusy(false);
        }
      }}
    >
      <div className="flex justify-center rounded-xl bg-white p-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- data: URL QR code */}
        <img src={setup.qr} alt="Scan with your authenticator app" width={200} height={200} />
      </div>
      <details className="text-xs text-muted">
        <summary className="cursor-pointer">Can&apos;t scan? Enter this key instead</summary>
        <code className="mt-2 block rounded-lg bg-bg-alt p-2 font-mono text-[11px] break-all text-ink">{setup.secret}</code>
      </details>
      <div>
        <label className="label">6-digit code from the app</label>
        <CodeInput value={code} onChange={setCode} />
      </div>
      <ErrorText error={error} />
      <Button variant="primary" className="w-full" loading={busy} type="submit" disabled={code.length !== 6}>
        Turn on two-factor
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
        <label className="label">Current password</label>
        <input className="input" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
      </div>
      <div>
        <label className="label">New password</label>
        <input className="input" type="password" autoComplete="new-password" required minLength={12} value={next} onChange={(e) => setNext(e.target.value)} />
        <p className="mt-1 text-xs text-muted">At least 12 characters, letters and numbers. A passphrase works well.</p>
      </div>
      <div>
        <label className="label">Confirm new password</label>
        <input className="input" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </div>
      <ErrorText error={error} />
      {done && stayOnPage && <p className="rounded-lg bg-ok-soft px-3 py-2 text-sm text-ok">Password changed. Your other sessions were signed out.</p>}
      <Button variant="primary" className="w-full" loading={busy} type="submit">
        Change password
      </Button>
    </form>
  );
}
