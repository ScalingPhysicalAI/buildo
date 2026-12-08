"use client";

import clsx from "clsx";
import { Ban, ShieldCheck, Trash2, UserMinus, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "@/lib/api";
import { BRAND } from "@/lib/brand";

import { Button } from "../ui/Button";

interface Collector {
  id: string;
  name: string;
  email: string;
  banned: boolean;
  deleted: boolean;
  teamId: string | null;
  toReview: number;
}

type Msg = { ok: boolean; text: string } | null;

function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const run = async (fn: () => Promise<unknown>, ok: string, after?: () => void) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: ok });
      after?.();
      router.refresh();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(false);
  };
  return { busy, msg, run };
}

function Note({ msg }: { msg: Msg }) {
  return msg ? <p className={clsx("rounded-lg px-3 py-2 text-sm", msg.ok ? "bg-ok-soft text-ok" : "bg-bad-soft text-bad")}>{msg.text}</p> : null;
}

/** Admin view: the only thing an admin can do to a collector is take them off their own team. */
export function RemoveFromTeam({ c }: { c: Collector }) {
  const router = useRouter();
  const { busy, msg, run } = useAction();
  const [sure, setSure] = useState(false);
  return (
    <div className="card space-y-3 p-4">
      <div className="flex items-center gap-2 font-semibold">
        <UserMinus className="size-4" /> Remove from my team
      </div>
      <p className="text-sm text-muted">
        You&apos;ll stop seeing {c.name}&apos;s recordings{c.toReview ? `, including ${c.toReview} still to review` : ""}. A super admin can put them on another team.
      </p>
      {sure ? (
        <div className="flex gap-2">
          <Button
            variant="danger"
            loading={busy}
            onClick={() => run(() => api(`/api/collectors/${c.id}/team`, { method: "PUT", body: { adminId: null } }), "Removed.", () => router.replace("/collectors"))}
          >
            Yes, remove {c.name.split(" ")[0]}
          </Button>
          <Button variant="ghost" onClick={() => setSure(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button onClick={() => setSure(true)}>Remove from team</Button>
      )}
      <Note msg={msg} />
    </div>
  );
}

/** Super admin view: team, ban, delete. */
export function CollectorAdminPanel({ c, admins }: { c: Collector; admins: { id: string; name: string; active: boolean }[] }) {
  const team = useAction();
  const acct = useAction();
  const [adminId, setAdminId] = useState(c.teamId ?? "");
  const [confirm, setConfirm] = useState<"ban" | "erase" | null>(null);
  const [typed, setTyped] = useState("");
  const current = admins.find((a) => a.id === c.teamId);

  return (
    <div className="space-y-3">
      <div className="card space-y-3 p-4">
        <div className="flex items-center gap-2 font-semibold">
          <Users className="size-4" /> Team
        </div>
        <p className="text-sm text-muted">
          {current ? (
            <>
              On <b className="text-ink">{current.name}</b>&apos;s team. They review all of {c.name.split(" ")[0]}&apos;s recordings.
            </>
          ) : (
            <span className="text-warn">Not on any team, so nobody is reviewing these recordings.</span>
          )}{" "}
          Moving a collector hands all their recordings, past and future, to the new team.
        </p>
        <div className="flex gap-2">
          <select className="input" value={adminId} onChange={(e) => setAdminId(e.target.value)}>
            <option value="">No team</option>
            {admins
              .filter((a) => a.active || a.id === c.teamId)
              .map((a) => (
                <option key={a.id} value={a.id} disabled={!a.active}>
                  {a.name}
                  {a.active ? "" : " (disabled)"}
                </option>
              ))}
          </select>
          <Button
            variant="primary"
            loading={team.busy}
            disabled={adminId === (c.teamId ?? "")}
            onClick={() =>
              team.run(
                () => api(`/api/collectors/${c.id}/team`, { method: "PUT", body: { adminId: adminId || null } }),
                adminId ? `Moved to ${admins.find((a) => a.id === adminId)?.name}'s team.` : "Removed from their team."
              )
            }
          >
            Save
          </Button>
        </div>
        {!admins.some((a) => a.active) && <p className="text-xs text-muted">Add an admin first (Admins &amp; teams).</p>}
        <Note msg={team.msg} />
      </div>

      {!c.deleted && BRAND.ownsCollectorApp && (
        <div className="card space-y-3 p-4">
          <div className="flex items-center gap-2 font-semibold">
            <Ban className="size-4" /> Account
          </div>
          {c.banned ? (
            <>
              <p className="text-sm text-muted">Banned: they can&apos;t sign in to the app or upload. Their recordings stay with their team.</p>
              <Button disabled={acct.busy} onClick={() => acct.run(() => api(`/api/collectors/${c.id}`, { method: "PATCH", body: { action: "unban" } }), "Ban lifted.")}>
                <ShieldCheck className="size-4" /> Lift ban
              </Button>
            </>
          ) : confirm === "ban" ? (
            <div className="space-y-2">
              <p className="text-sm">
                Ban {c.name}? They&apos;re signed out of the app immediately and can&apos;t sign in or upload. Recordings already uploaded are kept.
              </p>
              <div className="flex gap-2">
                <Button
                  variant="danger"
                  loading={acct.busy}
                  onClick={() => acct.run(() => api(`/api/collectors/${c.id}`, { method: "PATCH", body: { action: "ban" } }), "Banned.", () => setConfirm(null))}
                >
                  Ban account
                </Button>
                <Button variant="ghost" onClick={() => setConfirm(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button onClick={() => setConfirm("ban")}>
              <Ban className="size-4" /> Ban account
            </Button>
          )}

          <div className="border-t border-line pt-3">
            {confirm === "erase" ? (
              <div className="space-y-2">
                <p className="text-sm">
                  This permanently deletes {c.name}&apos;s account: their name, email, password, wallet address and ID-photo link are erased, they&apos;re signed out, and
                  that email can never sign up again. Their recordings (which may show them) and reviews are <b>kept</b> and stay with their team. Past gadget orders
                  aren&apos;t changed. Type their email to confirm.
                </p>
                <input className="input" placeholder={c.email} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
                <div className="flex gap-2">
                  <Button
                    variant="danger"
                    loading={acct.busy}
                    disabled={typed.trim().toLowerCase() !== c.email.toLowerCase()}
                    onClick={() =>
                      acct.run(() => api(`/api/collectors/${c.id}`, { method: "PATCH", body: { action: "erase", confirmEmail: typed } }), "Account deleted. Recordings kept.", () =>
                        setConfirm(null)
                      )
                    }
                  >
                    <Trash2 className="size-4" /> Delete account permanently
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirm(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <button className="inline-flex items-center gap-1.5 text-sm font-medium text-bad hover:underline" onClick={() => setConfirm("erase")}>
                <Trash2 className="size-4" /> Delete account…
              </button>
            )}
          </div>
          <Note msg={acct.msg} />
        </div>
      )}
    </div>
  );
}
