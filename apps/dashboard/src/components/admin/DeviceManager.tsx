"use client";

import { KeyRound, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "@/lib/api";

import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";

export interface PairRow {
  id: string;
  pairNumber: number;
  label: string | null;
  active: boolean;
  glassesFingerprint: string | null;
  glovesFingerprint: string | null;
  issuedToUserId: string | null;
}

const HEX = /^[0-9a-fA-F]{32}$/;

export function DeviceManager({ pairs, collectors }: { pairs: PairRow[]; collectors: { id: string; name: string }[] }) {
  const router = useRouter();
  const [f, setF] = useState({ pairNumber: "", label: "", glassesKeyHex: "", glovesKeyHex: "", issuedToUserId: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const name = new Map(collectors.map((c) => [c.id, c.name]));

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: ok });
      router.refresh();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(false);
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
      <div className="card overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-[11px] tracking-wider text-muted uppercase">
              <th className="py-2.5 pl-4 font-semibold">Kit</th>
              <th className="py-2.5 font-semibold">Glasses key</th>
              <th className="py-2.5 font-semibold">Gloves key</th>
              <th className="py-2.5 font-semibold">Issued to</th>
              <th className="py-2.5 pr-4" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {pairs.map((p) => (
              <tr key={p.id} className={p.active ? "" : "opacity-50"}>
                <td className="py-3 pl-4">
                  <div className="font-semibold">#{p.pairNumber}</div>
                  <div className="text-xs text-muted">{p.label}</div>
                </td>
                <td className="py-3 font-mono text-xs">{p.glassesFingerprint ?? <span className="text-muted">—</span>}</td>
                <td className="py-3 font-mono text-xs">{p.glovesFingerprint ?? <span className="text-muted">—</span>}</td>
                <td className="py-3">
                  <select
                    className="input h-8 w-40 py-0 text-xs"
                    value={p.issuedToUserId ?? ""}
                    disabled={busy}
                    onChange={(e) => run(() => api(`/api/devices/${p.id}`, { method: "PATCH", body: { issuedToUserId: e.target.value || null } }), "Kit assignment saved.")}
                  >
                    <option value="">—</option>
                    {collectors.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  {p.issuedToUserId && !name.has(p.issuedToUserId) && <div className="text-xs text-muted">unknown user</div>}
                </td>
                <td className="py-3 pr-4 text-right whitespace-nowrap">
                  {!p.active && <Badge tone="bad">disabled</Badge>}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => run(() => api(`/api/devices/${p.id}`, { method: "PATCH", body: { active: !p.active } }), p.active ? "Kit disabled: its episodes won't decrypt." : "Kit enabled.")}
                  >
                    {p.active ? "Disable" : "Enable"}
                  </Button>
                  <button
                    className="rounded p-1.5 text-muted hover:text-bad"
                    title="Delete key"
                    disabled={busy}
                    onClick={() => {
                      if (window.prompt(`Type ${p.pairNumber} to delete pair #${p.pairNumber}'s keys. Episodes recorded with it can't be decrypted until they're re-added.`) === String(p.pairNumber))
                        void run(() => api(`/api/devices/${p.id}`, { method: "DELETE" }), "Deleted.");
                    }}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </td>
              </tr>
            ))}
            {!pairs.length && (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-sm text-muted">
                  No keys yet. Import the hardware team&apos;s server_keys.json with the CLI, or add a pair here.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <form
        className="card space-y-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(
            () =>
              api("/api/devices", {
                body: {
                  pairNumber: Number(f.pairNumber),
                  label: f.label || null,
                  glassesKeyHex: f.glassesKeyHex || null,
                  glovesKeyHex: f.glovesKeyHex || null,
                  issuedToUserId: f.issuedToUserId || null,
                },
              }).then(() => setF({ pairNumber: "", label: "", glassesKeyHex: "", glovesKeyHex: "", issuedToUserId: "" })),
            "Pair added. Its keys are encrypted at rest and can't be viewed again."
          );
        }}
      >
        <div className="flex items-center gap-2 font-semibold">
          <KeyRound className="size-4 text-accent" /> Add a device pair
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label">Pair #</label>
            <input className="input" required inputMode="numeric" value={f.pairNumber} onChange={(e) => setF({ ...f, pairNumber: e.target.value.replace(/\D/g, "") })} />
          </div>
          <div>
            <label className="label">Label</label>
            <input className="input" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="Kit A" />
          </div>
        </div>
        {(["glassesKeyHex", "glovesKeyHex"] as const).map((k) => (
          <div key={k}>
            <label className="label">{k === "glassesKeyHex" ? "Glasses" : "Gloves"} key (32 hex)</label>
            <input
              className="input font-mono text-xs"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={f[k]}
              onChange={(e) => setF({ ...f, [k]: e.target.value.trim() })}
              aria-invalid={!!f[k] && !HEX.test(f[k])}
            />
          </div>
        ))}
        <div>
          <label className="label">Issued to</label>
          <select className="input" value={f.issuedToUserId} onChange={(e) => setF({ ...f, issuedToUserId: e.target.value })}>
            <option value="">—</option>
            {collectors.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <Button variant="primary" className="w-full" loading={busy} disabled={!f.pairNumber || [f.glassesKeyHex, f.glovesKeyHex].some((x) => x && !HEX.test(x))}>
          <Plus className="size-4" /> Add pair
        </Button>
        {msg && <p className={`rounded-lg px-3 py-2 text-xs ${msg.ok ? "bg-ok-soft text-ok" : "bg-bad-soft text-bad"}`}>{msg.text}</p>}
        <p className="text-[11px] leading-snug text-muted">
          Keys are wrapped with the server&apos;s key-encryption key (AES-256-GCM) before they&apos;re stored, and are write-only: only a fingerprint is ever shown. Episodes find
          their pair automatically by checking each key&apos;s MAC.
        </p>
      </form>
    </div>
  );
}
