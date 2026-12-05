"use client";

import clsx from "clsx";
import { Copy, KeyRound, LogOut, Plus, Search, UserCog, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { api } from "@/lib/api";
import { fmtRelative } from "@/lib/format";

import { Avatar } from "../ui/Avatar";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";

export interface AdminRow {
  id: string;
  name: string;
  email: string;
  active: boolean;
  lastLoginAt: string | null;
  collectorIds: string[];
  toReview: number;
}

export interface CollectorOption {
  id: string;
  name: string;
  email: string;
  episodes: number;
  teamId: string | null;
  teamName: string | null;
}

export function TeamManager({ admins, collectors, supers }: { admins: AdminRow[]; collectors: CollectorOption[]; supers: string[] }) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ email: string; password: string } | null>(null);
  const editing = admins.find((a) => a.id === editingId) ?? null;
  const unassigned = collectors.filter((c) => !c.teamId).length;

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">
          Super admin{supers.length === 1 ? "" : "s"}: {supers.join(", ")}
          {unassigned > 0 && <span className="text-warn"> · {unassigned} collector{unassigned === 1 ? " is" : "s are"} on no team</span>}
        </p>
        <Button variant="primary" onClick={() => setCreating(true)}>
          <Plus className="size-4" /> Add admin
        </Button>
      </div>

      {secret && <TempPassword email={secret.email} password={secret.password} onClose={() => setSecret(null)} />}

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-[11px] tracking-wider text-muted uppercase">
              <th className="py-2.5 pl-4 font-semibold">Admin</th>
              <th className="py-2.5 font-semibold">Team</th>
              <th className="py-2.5 font-semibold">To review</th>
              <th className="py-2.5 font-semibold">Last seen</th>
              <th className="py-2.5 pr-4 text-right font-semibold" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {admins.map((s) => (
              <tr key={s.id} className={clsx(!s.active && "opacity-50")}>
                <td className="py-3 pl-4">
                  <div className="flex items-center gap-2.5">
                    <Avatar name={s.name} size={32} />
                    <div>
                      <div className="flex items-center gap-1.5 font-semibold">
                        {s.name} {!s.active && <Badge tone="bad">Disabled</Badge>}
                      </div>
                      <div className="text-xs text-muted">{s.email}</div>
                    </div>
                  </div>
                </td>
                <td className="py-3">
                  {s.collectorIds.length ? `${s.collectorIds.length} collector${s.collectorIds.length === 1 ? "" : "s"}` : <span className="text-warn">empty</span>}
                </td>
                <td className="py-3">{s.toReview}</td>
                <td className="py-3 text-muted">{s.lastLoginAt ? fmtRelative(s.lastLoginAt) : "never signed in"}</td>
                <td className="py-3 pr-4 text-right">
                  <Button size="sm" onClick={() => setEditingId(s.id)}>
                    <UserCog className="size-3.5" /> Manage
                  </Button>
                </td>
              </tr>
            ))}
            {!admins.length && (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-sm text-muted">
                  No admins yet. Add one, then give them a team of data collectors to review.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {creating && (
        <CreateDialog
          onClose={() => setCreating(false)}
          onCreated={(id, email, password) => {
            setCreating(false);
            setSecret({ email, password });
            router.refresh();
            setEditingId(id); // straight on to picking their team
          }}
        />
      )}
      {editing && (
        <ManageDialog
          s={editing}
          admins={admins}
          collectors={collectors}
          onClose={() => setEditingId(null)}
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
          <p className="text-sm text-muted">Shown once. Hand it over in person or over a secure channel; they set their own password at first sign-in.</p>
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
      <div className={clsx("card w-full p-5", wide ? "max-w-3xl" : "max-w-md")} onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal aria-label={title}>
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

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string, email: string, password: string) => void }) {
  const [f, setF] = useState({ name: "", email: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Add admin" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const r = await api<{ id: string; email: string; temporaryPassword: string }>("/api/staff", { body: f });
            onCreated(r.id, r.email, r.temporaryPassword);
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <p className="text-sm text-muted">An admin reviews the recordings of the data collectors on their team. You pick the team next.</p>
        <div>
          <label className="label">Full name</label>
          <input className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
        <div>
          <label className="label">Work email</label>
          <input className="input" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        </div>
        {error && <p className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy}>
            Create admin
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ManageDialog({
  s,
  admins,
  collectors,
  onClose,
  onTempPassword,
  onSaved,
}: {
  s: AdminRow;
  admins: AdminRow[];
  collectors: CollectorOption[];
  onClose: () => void;
  onTempPassword: (p: string) => void;
  onSaved: () => void;
}) {
  const [picked, setPicked] = useState(new Set(s.collectorIds));
  const [q, setQ] = useState("");
  const [moveTo, setMoveTo] = useState("");
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = useMemo(() => collectors.filter((c) => !q || `${c.name} ${c.email}`.toLowerCase().includes(q.toLowerCase())), [collectors, q]);
  const others = admins.filter((a) => a.id !== s.id && a.active);
  const stealing = [...picked].filter((id) => {
    const c = collectors.find((x) => x.id === id);
    return c?.teamId && c.teamId !== s.id;
  }).length;
  const changed = picked.size !== s.collectorIds.length || s.collectorIds.some((id) => !picked.has(id));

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
    <Modal title={`${s.name}${s.active ? "" : " (disabled)"}`} onClose={onClose} wide>
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_260px]">
        <div>
          <div className="label">Team</div>
          {s.active ? (
            <>
              <div className="mb-2 flex gap-2">
                <label className="relative flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted" />
                  <input className="input h-8 py-0 pl-8 text-sm" placeholder="Find a collector…" value={q} onChange={(e) => setQ(e.target.value)} />
                </label>
              </div>
              <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-lg border border-line">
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
                        <span className="block truncate text-[11px] text-muted">
                          {c.email} · {c.episodes} episode{c.episodes === 1 ? "" : "s"}
                        </span>
                      </span>
                      {c.teamId && c.teamId !== s.id ? (
                        <span className="text-[11px] text-muted">on {c.teamName}&apos;s team</span>
                      ) : !c.teamId ? (
                        <span className="text-[11px] text-warn">no team</span>
                      ) : null}
                    </label>
                  </li>
                ))}
                {!shown.length && <li className="px-3 py-4 text-center text-sm text-muted">No collectors. People appear here after they record with the app.</li>}
              </ul>
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-xs text-muted">{stealing > 0 ? `${stealing} will move here from another team, with all their recordings.` : "A collector is on one team at a time."}</span>
                <Button
                  variant="primary"
                  loading={busy}
                  disabled={!changed}
                  onClick={() =>
                    run(
                      () =>
                        api(`/api/staff/${s.id}/assignments`, {
                          method: "PATCH",
                          body: { add: [...picked].filter((id) => !s.collectorIds.includes(id)), remove: s.collectorIds.filter((id) => !picked.has(id)) },
                        }),
                      `Team saved: ${picked.size} collector(s).`
                    )
                  }
                >
                  Save team ({picked.size})
                </Button>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted">Disabled admins have no team. Re-enable the account to give them one.</p>
          )}
        </div>

        <div className="space-y-4">
          <div>
            <div className="label">Sign-in</div>
            <div className="flex flex-col items-start gap-2">
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const r = await api<{ temporaryPassword: string }>(`/api/staff/${s.id}`, { method: "PATCH", body: { resetPassword: true } });
                    onTempPassword(r.temporaryPassword);
                  }, "New temporary password issued (top of the page).")
                }
              >
                <KeyRound className="size-3.5" /> Reset password
              </Button>
              <Button size="sm" disabled={busy} onClick={() => run(() => api(`/api/staff/${s.id}`, { method: "PATCH", body: { revokeSessions: true } }), "Signed out of every device.")}>
                <LogOut className="size-3.5" /> Sign out everywhere
              </Button>
            </div>
          </div>

          <div className="border-t border-line pt-4">
            <div className="label">Account</div>
            {!s.active ? (
              <Button size="sm" disabled={busy} onClick={() => run(() => api(`/api/staff/${s.id}`, { method: "PATCH", body: { enable: true } }), "Account enabled. Give them a team.")}>
                Enable account
              </Button>
            ) : confirmDisable ? (
              <div className="space-y-2 text-sm">
                <p>
                  Disable {s.name}? They&apos;re signed out at once.
                  {s.collectorIds.length > 0 && ` Their ${s.collectorIds.length} collector(s) and their recordings go to:`}
                </p>
                {s.collectorIds.length > 0 && (
                  <select className="input h-9 py-0 text-sm" value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
                    <option value="">No team (you review them)</option>
                    {others.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}&apos;s team
                      </option>
                    ))}
                  </select>
                )}
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="danger"
                    loading={busy}
                    onClick={() =>
                      run(() => api(`/api/staff/${s.id}`, { method: "PATCH", body: { disable: { moveTeamTo: moveTo || null } } }), "Disabled.").then(() => setConfirmDisable(false))
                    }
                  >
                    Disable
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmDisable(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <Button size="sm" variant="danger" onClick={() => setConfirmDisable(true)}>
                Disable account…
              </Button>
            )}
          </div>
        </div>
      </div>
      {msg && <p className={clsx("mt-4 rounded-lg px-3 py-2 text-sm", msg.ok ? "bg-ok-soft text-ok" : "bg-bad-soft text-bad")}>{msg.text}</p>}
    </Modal>
  );
}
