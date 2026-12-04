"use client";

import clsx from "clsx";
import { Copy, KeyRound, LogOut, Plus, Search, ShieldCheck, ShieldOff, UserCog, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { api } from "@/lib/api";
import { fmtRelative } from "@/lib/format";

import { Avatar } from "../ui/Avatar";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";

export interface StaffRow {
  id: string;
  name: string;
  email: string;
  role: "SUPER_ADMIN" | "EXECUTIVE";
  active: boolean;
  canAnnotate: boolean;
  canReview: boolean;
  totp: boolean;
  lastLoginAt: string | null;
  collectorIds: string[];
  expiresAt: string | null;
  openReviews: number;
}

export function TeamManager({ staff, collectors, selfId }: { staff: StaffRow[]; collectors: { id: string; name: string; email: string; episodes: number }[]; selfId: string }) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<StaffRow | null>(null);
  const [secret, setSecret] = useState<{ email: string; password: string } | null>(null);

  return (
    <>
      <div className="mb-3 flex justify-end">
        <Button variant="primary" onClick={() => setCreating(true)}>
          <Plus className="size-4" /> Add team member
        </Button>
      </div>

      {secret && <TempPassword email={secret.email} password={secret.password} onClose={() => setSecret(null)} />}

      <div className="card overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-[11px] tracking-wider text-muted uppercase">
              <th className="py-2.5 pl-4 font-semibold">Person</th>
              <th className="py-2.5 font-semibold">Role & rights</th>
              <th className="py-2.5 font-semibold">Can see</th>
              <th className="py-2.5 font-semibold">Security</th>
              <th className="py-2.5 pr-4 text-right font-semibold" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {staff.map((s) => (
              <tr key={s.id} className={clsx(!s.active && "opacity-50")}>
                <td className="py-3 pl-4">
                  <div className="flex items-center gap-2.5">
                    <Avatar name={s.name} size={32} />
                    <div>
                      <div className="font-semibold">
                        {s.name} {s.id === selfId && <span className="text-xs font-normal text-muted">(you)</span>}
                      </div>
                      <div className="text-xs text-muted">{s.email}</div>
                    </div>
                  </div>
                </td>
                <td className="py-3">
                  <div className="flex flex-wrap gap-1">
                    {s.role === "SUPER_ADMIN" ? <Badge tone="accent">Super admin</Badge> : <Badge>Executive</Badge>}
                    {!s.active && <Badge tone="bad">Disabled</Badge>}
                    {s.role === "EXECUTIVE" && s.canReview && <Badge tone="info">verify</Badge>}
                    {s.role === "EXECUTIVE" && s.canAnnotate && <Badge tone="info">annotate</Badge>}
                  </div>
                </td>
                <td className="py-3 text-muted">
                  {s.role === "SUPER_ADMIN" ? (
                    "Everyone"
                  ) : (
                    <>
                      {s.collectorIds.length} collector{s.collectorIds.length === 1 ? "" : "s"}
                      {s.expiresAt && <div className="text-xs">until {new Date(s.expiresAt).toLocaleDateString()}</div>}
                    </>
                  )}
                  {s.openReviews > 0 && <div className="text-xs">{s.openReviews} in queue</div>}
                </td>
                <td className="py-3 text-xs">
                  <div className={clsx("inline-flex items-center gap-1", s.totp ? "text-ok" : "text-warn")}>
                    {s.totp ? <ShieldCheck className="size-3.5" /> : <ShieldOff className="size-3.5" />} {s.totp ? "2FA on" : "no 2FA"}
                  </div>
                  <div className="text-muted">{s.lastLoginAt ? `seen ${fmtRelative(s.lastLoginAt)}` : "never signed in"}</div>
                </td>
                <td className="py-3 pr-4 text-right">
                  <Button size="sm" onClick={() => setEditing(s)}>
                    <UserCog className="size-3.5" /> Manage
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {creating && (
        <CreateDialog
          onClose={() => setCreating(false)}
          onCreated={(email, password) => {
            setCreating(false);
            setSecret({ email, password });
            router.refresh();
          }}
        />
      )}
      {editing && (
        <ManageDialog
          s={editing}
          self={editing.id === selfId}
          collectors={collectors}
          onClose={() => setEditing(null)}
          onTempPassword={(password) => setSecret({ email: editing.email, password })}
          onSaved={() => router.refresh()}
        />
      )}
    </>
  );
}

function TempPassword({ email, password, onClose }: { email: string; password: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="card mb-4 border-accent p-4">
      <div className="flex items-start gap-3">
        <KeyRound className="mt-0.5 size-5 text-accent" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">Temporary password for {email}</div>
          <p className="text-sm text-muted">Shown once. Hand it over in person or over a secure channel; they must change it and set up 2FA at first sign-in.</p>
          <div className="mt-2 flex items-center gap-2">
            <code className="rounded-lg bg-bg-alt px-3 py-1.5 font-mono text-sm">{password}</code>
            <Button
              size="sm"
              onClick={async () => {
                await navigator.clipboard.writeText(password);
                setCopied(true);
              }}
            >
              <Copy className="size-3.5" /> {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </div>
        <button onClick={onClose} className="text-muted hover:text-ink" aria-label="Dismiss">
          <X className="size-4" />
        </button>
      </div>
    </div>
  );
}

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-[8vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div className={clsx("card w-full p-5", wide ? "max-w-2xl" : "max-w-md")} onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal aria-label={title}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button onClick={onClose} className="text-muted hover:text-ink" aria-label="Close">
            <X className="size-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <input type="checkbox" className="mt-1 accent-[var(--accent)]" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="text-sm font-medium">{label}</span>
        {hint && <span className="block text-xs text-muted">{hint}</span>}
      </span>
    </label>
  );
}

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (email: string, password: string) => void }) {
  const [f, setF] = useState({ name: "", email: "", role: "EXECUTIVE" as StaffRow["role"], canAnnotate: true, canReview: true });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Add team member" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const r = await api<{ email: string; temporaryPassword: string }>("/api/staff", { body: f });
            onCreated(r.email, r.temporaryPassword);
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <div>
          <label className="label">Full name</label>
          <input className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
        <div>
          <label className="label">Work email</label>
          <input className="input" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        </div>
        <div>
          <label className="label">Role</label>
          <div className="grid grid-cols-2 gap-2">
            {(["EXECUTIVE", "SUPER_ADMIN"] as const).map((r) => (
              <button
                type="button"
                key={r}
                onClick={() => setF({ ...f, role: r })}
                className={clsx("rounded-lg border p-2.5 text-left text-sm", f.role === r ? "border-accent bg-accent-soft" : "border-line hover:border-accent")}
              >
                <div className="font-semibold">{r === "EXECUTIVE" ? "Executive" : "Super admin"}</div>
                <div className="text-xs text-muted">{r === "EXECUTIVE" ? "Only collectors you assign" : "Everything, incl. keys & team"}</div>
              </button>
            ))}
          </div>
        </div>
        {f.role === "EXECUTIVE" && (
          <div className="space-y-2">
            <Toggle label="Can verify" hint="Approve / reject / ask for re-recording" checked={f.canReview} onChange={(v) => setF({ ...f, canReview: v })} />
            <Toggle label="Can annotate" hint="Add notes and speech-to-text annotations" checked={f.canAnnotate} onChange={(v) => setF({ ...f, canAnnotate: v })} />
          </div>
        )}
        {error && <p className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy}>
            Create & get temporary password
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ManageDialog({
  s,
  self,
  collectors,
  onClose,
  onTempPassword,
  onSaved,
}: {
  s: StaffRow;
  self: boolean;
  collectors: { id: string; name: string; email: string; episodes: number }[];
  onClose: () => void;
  onTempPassword: (p: string) => void;
  onSaved: () => void;
}) {
  const [role, setRole] = useState(s.role);
  const [active, setActive] = useState(s.active);
  const [canReview, setCanReview] = useState(s.canReview);
  const [canAnnotate, setCanAnnotate] = useState(s.canAnnotate);
  const [picked, setPicked] = useState(new Set(s.collectorIds));
  const [expires, setExpires] = useState(s.expiresAt ? s.expiresAt.slice(0, 10) : "");
  const [q, setQ] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = useMemo(() => collectors.filter((c) => !q || `${c.name} ${c.email}`.toLowerCase().includes(q.toLowerCase())), [collectors, q]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: ok });
      onSaved();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(false);
  };

  return (
    <Modal title={`Manage ${s.name}`} onClose={onClose} wide>
      <div className="grid gap-5 md:grid-cols-2">
        <div className="space-y-4">
          <div>
            <label className="label">Role</label>
            <select className="input" value={role} disabled={self} onChange={(e) => setRole(e.target.value as StaffRow["role"])}>
              <option value="EXECUTIVE">Executive</option>
              <option value="SUPER_ADMIN">Super admin</option>
            </select>
          </div>
          {role === "EXECUTIVE" && (
            <div className="space-y-2">
              <Toggle label="Can verify" checked={canReview} onChange={setCanReview} />
              <Toggle label="Can annotate" checked={canAnnotate} onChange={setCanAnnotate} />
            </div>
          )}
          <Toggle label="Account active" hint="Disabling signs them out immediately" checked={active} onChange={setActive} />
          <Button
            variant="primary"
            loading={busy}
            onClick={() => {
              if (
                role === "SUPER_ADMIN" &&
                s.role !== "SUPER_ADMIN" &&
                !window.confirm(`Make ${s.name} a super admin? They will see every collector and recording, and can manage the team, device keys and the audit log.`)
              )
                return;
              void run(
                () => api(`/api/staff/${s.id}`, { method: "PATCH", body: { ...(self ? {} : { role, active }), canReview, canAnnotate } }),
                "Saved. Role/status changes sign the person out everywhere."
              );
            }}
          >
            Save role & rights
          </Button>
          <div className="border-t border-line pt-4">
            <div className="label">Security</div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const r = await api<{ temporaryPassword: string }>(`/api/staff/${s.id}`, { method: "PATCH", body: { resetPassword: true } });
                    onTempPassword(r.temporaryPassword);
                  }, "New temporary password issued (see the top of the page).")
                }
              >
                <KeyRound className="size-3.5" /> Reset password
              </Button>
              {s.totp && (
                <Button size="sm" disabled={busy} onClick={() => run(() => api(`/api/staff/${s.id}`, { method: "PATCH", body: { resetTotp: true } }), "2FA reset; they'll enrol again at next sign-in.")}>
                  <ShieldOff className="size-3.5" /> Reset 2FA
                </Button>
              )}
              <Button size="sm" disabled={busy} onClick={() => run(() => api(`/api/staff/${s.id}`, { method: "PATCH", body: { revokeSessions: true } }), "Signed out of every device.")}>
                <LogOut className="size-3.5" /> Sign out everywhere
              </Button>
            </div>
          </div>
        </div>

        <div>
          <div className="label">Collectors they can see</div>
          {role === "SUPER_ADMIN" ? (
            <p className="text-sm text-muted">Super admins see every collector.</p>
          ) : (
            <>
              <div className="mb-2 flex gap-2">
                <label className="relative flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted" />
                  <input className="input h-8 py-0 pl-8 text-sm" placeholder="Filter…" value={q} onChange={(e) => setQ(e.target.value)} />
                </label>
                <Button size="sm" variant="ghost" onClick={() => setPicked(new Set([...picked, ...shown.map((c) => c.id)]))}>
                  All
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setPicked(new Set([...picked].filter((id) => !shown.some((c) => c.id === id))))}>
                  None
                </Button>
              </div>
              <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-lg border border-line">
                {shown.map((c) => (
                  <li key={c.id}>
                    <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 hover:bg-bg-alt/60">
                      <input
                        type="checkbox"
                        checked={picked.has(c.id)}
                        onChange={() => setPicked((p) => (p.has(c.id) ? new Set([...p].filter((x) => x !== c.id)) : new Set([...p, c.id])))}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">{c.name}</span>
                        <span className="block truncate text-[11px] text-muted">{c.email}</span>
                      </span>
                      <span className="text-[11px] text-muted">{c.episodes} ep</span>
                    </label>
                  </li>
                ))}
                {!shown.length && <li className="px-3 py-4 text-center text-sm text-muted">No collectors.</li>}
              </ul>
              <div className="mt-2 flex items-end gap-2">
                <div className="flex-1">
                  <label className="label">Access expires (optional)</label>
                  <input className="input h-9 py-0 text-sm" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
                </div>
                <Button
                  variant="primary"
                  loading={busy}
                  onClick={() =>
                    run(
                      () =>
                        api(`/api/staff/${s.id}/assignments`, {
                          method: "PUT",
                          body: { collectorIds: [...picked], expiresAt: expires ? new Date(`${expires}T23:59:59`).toISOString() : null },
                        }),
                      `Access updated: ${picked.size} collector(s).`
                    )
                  }
                >
                  Save access ({picked.size})
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
      {msg && <p className={clsx("mt-4 rounded-lg px-3 py-2 text-sm", msg.ok ? "bg-ok-soft text-ok" : "bg-bad-soft text-bad")}>{msg.text}</p>}
    </Modal>
  );
}
