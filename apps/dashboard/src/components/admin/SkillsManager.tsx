"use client";

import clsx from "clsx";
import { BellRing, ChevronDown, ChevronUp, Eye, EyeOff, Pencil, Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "@/lib/api";

import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";

export interface SkillRow {
  id: string;
  slug: string;
  name: string;
  summary: string;
  instructions: string;
  reward: number;
  active: boolean;
  recordings: number;
}
export interface GroupRow {
  id: string;
  key: string;
  title: string;
  description: string;
  active: boolean;
  skills: SkillRow[];
}

type Msg = { ok: boolean; text: string } | null;
type PushResult = { devices: number; sent: number; failed: number } | null;

const input = "w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm outline-none focus:border-accent";
const pushText = (p: PushResult) => (p ? ` Notification sent to ${p.sent} of ${p.devices} phone${p.devices === 1 ? "" : "s"}.` : "");

export function SkillsManager({ groups, devices }: { groups: GroupRow[]; devices: number }) {
  const router = useRouter();
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [editingGroup, setEditingGroup] = useState<string | null>(null);

  const run = async <T,>(fn: () => Promise<T>, ok: (r: T) => string) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      setMsg({ ok: true, text: ok(r) });
      router.refresh();
      return true;
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const move = (g: GroupRow, i: number, dir: -1 | 1) => {
    const a = g.skills[i];
    const b = g.skills[i + dir];
    if (!a || !b) return;
    void run(
      () => Promise.all([api(`/api/skills/${a.id}`, { method: "PATCH", body: { sortOrder: i + dir } }), api(`/api/skills/${b.id}`, { method: "PATCH", body: { sortOrder: i } })]),
      () => "Order saved."
    );
  };
  const moveGroup = (i: number, dir: -1 | 1) => {
    const a = groups[i];
    const b = groups[i + dir];
    if (!a || !b) return;
    void run(
      () =>
        Promise.all([api(`/api/skill-groups/${a.id}`, { method: "PATCH", body: { sortOrder: i + dir } }), api(`/api/skill-groups/${b.id}`, { method: "PATCH", body: { sortOrder: i } })]),
      () => "Order saved."
    );
  };

  return (
    <div className="space-y-4">
      {msg && <div className={clsx("rounded-lg px-4 py-2.5 text-sm", msg.ok ? "bg-ok-soft text-ok" : "bg-bad-soft text-bad")}>{msg.text}</div>}

      {groups.map((g, gi) => (
        <section key={g.id} className={clsx("card overflow-hidden", !g.active && "opacity-60")}>
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3">
            {editingGroup === g.id ? (
              <GroupForm
                initial={g}
                busy={busy}
                onCancel={() => setEditingGroup(null)}
                onSubmit={async (v) => {
                  if (await run(() => api(`/api/skill-groups/${g.id}`, { method: "PATCH", body: v }), () => "Group saved.")) setEditingGroup(null);
                }}
              />
            ) : (
              <>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">{g.title}</span>
                    {!g.active && <Badge>hidden in app</Badge>}
                    {g.active && !g.skills.some((s) => s.active) && <Badge tone="warn">not shown: no live skills</Badge>}
                  </div>
                  <div className="text-xs text-muted">{g.description}</div>
                </div>
                <div className="flex items-center gap-1">
                  <IconBtn title="Move up" disabled={busy || gi === 0} onClick={() => moveGroup(gi, -1)} icon={ChevronUp} />
                  <IconBtn title="Move down" disabled={busy || gi === groups.length - 1} onClick={() => moveGroup(gi, 1)} icon={ChevronDown} />
                  <IconBtn title="Edit group" disabled={busy} onClick={() => setEditingGroup(g.id)} icon={Pencil} />
                  <IconBtn
                    title={g.active ? "Hide group in app" : "Show group in app"}
                    disabled={busy}
                    onClick={() => run(() => api(`/api/skill-groups/${g.id}`, { method: "PATCH", body: { active: !g.active } }), () => (g.active ? "Group hidden in the app." : "Group visible in the app."))}
                    icon={g.active ? EyeOff : Eye}
                  />
                  <Button size="sm" variant="primary" disabled={busy} onClick={() => setAddingTo(addingTo === g.id ? null : g.id)}>
                    <Plus className="size-3.5" /> Add skill
                  </Button>
                </div>
              </>
            )}
          </div>

          <ul className="divide-y divide-line">
            {g.skills.map((s, i) =>
              editing === s.id ? (
                <li key={s.id} className="bg-bg-alt/40 px-5 py-4">
                  <SkillForm
                    initial={s}
                    groups={groups}
                    groupId={g.id}
                    busy={busy}
                    devices={devices}
                    onCancel={() => setEditing(null)}
                    onSubmit={async ({ notify: _notify, ...v }) => {
                      void _notify;
                      if (await run(() => api(`/api/skills/${s.id}`, { method: "PATCH", body: v }), () => "Skill saved.")) setEditing(null);
                    }}
                  />
                </li>
              ) : (
                <li key={s.id} className={clsx("flex items-start gap-3 px-5 py-3", !s.active && "opacity-60")}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{s.name}</span>
                      {!s.active && <Badge>hidden in app</Badge>}
                      {s.reward > 0 && <Badge tone="accent">${s.reward}</Badge>}
                      <span className="text-xs text-muted">
                        {s.recordings} recording{s.recordings === 1 ? "" : "s"}
                      </span>
                    </div>
                    <div className="truncate text-xs text-muted">{s.summary}</div>
                  </div>
                  <div className="flex items-center gap-1">
                    <IconBtn title="Move up" disabled={busy || i === 0} onClick={() => move(g, i, -1)} icon={ChevronUp} />
                    <IconBtn title="Move down" disabled={busy || i === g.skills.length - 1} onClick={() => move(g, i, 1)} icon={ChevronDown} />
                    <IconBtn title="Edit skill" disabled={busy} onClick={() => setEditing(s.id)} icon={Pencil} />
                    <IconBtn
                      title={s.active ? "Hide in app" : "Show in app"}
                      disabled={busy}
                      onClick={() => run(() => api(`/api/skills/${s.id}`, { method: "PATCH", body: { active: !s.active } }), () => (s.active ? "Skill hidden in the app." : "Skill visible in the app."))}
                      icon={s.active ? EyeOff : Eye}
                    />
                  </div>
                </li>
              )
            )}
            {!g.skills.length && <li className="px-5 py-4 text-sm text-muted">No skills yet. Add one to show this group in the app.</li>}
            {addingTo === g.id && (
              <li className="bg-bg-alt/40 px-5 py-4">
                <SkillForm
                  groups={groups}
                  groupId={g.id}
                  busy={busy}
                  devices={devices}
                  onCancel={() => setAddingTo(null)}
                  onSubmit={async (v) => {
                    if (
                      await run(
                        () => api<{ push: PushResult }>("/api/skills", { body: v }),
                        (r) => `Skill added; it's live in the app.${pushText(r.push)}`
                      )
                    )
                      setAddingTo(null);
                  }}
                />
              </li>
            )}
          </ul>
        </section>
      ))}

      <section className="card p-5">
        <div className="mb-3 font-semibold">New group</div>
        <GroupForm
          busy={busy}
          onSubmit={(v) => run(() => api("/api/skill-groups", { body: v }), () => "Group added. Add a skill to it to show it in the app.")}
        />
      </section>

      <section className="card p-5">
        <div className="mb-1 flex items-center gap-2 font-semibold">
          <BellRing className="size-4 text-accent" /> Notify all collectors
        </div>
        <p className="mb-3 text-xs text-muted">
          Sends a push notification to {devices} phone{devices === 1 ? "" : "s"} with the app signed in.
        </p>
        <NotifyForm busy={busy || devices === 0} onSubmit={(v) => run(() => api<{ push: PushResult }>("/api/skills/notify", { body: v }), (r) => `Sent.${pushText(r.push)}`)} />
      </section>
    </div>
  );
}

function IconBtn({ icon: Icon, title, onClick, disabled }: { icon: typeof Plus; title: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" title={title} aria-label={title} disabled={disabled} onClick={onClick} className="rounded-md p-1.5 text-muted transition hover:bg-bg-alt hover:text-ink disabled:opacity-30">
      <Icon className="size-4" />
    </button>
  );
}

function GroupForm({
  initial,
  busy,
  onSubmit,
  onCancel,
}: {
  initial?: { title: string; description: string };
  busy: boolean;
  onSubmit: (v: { title: string; description: string }) => unknown;
  onCancel?: () => void;
}) {
  const [v, setV] = useState({ title: initial?.title ?? "", description: initial?.description ?? "" });
  return (
    <form
      className="flex w-full flex-wrap items-end gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        await onSubmit(v);
        if (!initial) setV({ title: "", description: "" });
      }}
    >
      <label className="w-48 text-xs text-muted">
        Title
        <input className={input} required minLength={2} maxLength={60} placeholder="Kitchen" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
      </label>
      <label className="min-w-64 flex-1 text-xs text-muted">
        Description (shown under the title in the app)
        <input className={input} required minLength={2} maxLength={160} placeholder="Collect data for kitchen tasks" value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
      </label>
      <Button type="submit" size="md" variant="primary" loading={busy}>
        {initial ? "Save" : "Add group"}
      </Button>
      {onCancel && (
        <Button type="button" size="md" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      )}
    </form>
  );
}

type SkillValues = { groupId: string; name: string; summary: string; instructions: string; reward: number; notify: boolean };

function SkillForm({
  initial,
  groups,
  groupId,
  busy,
  devices,
  onSubmit,
  onCancel,
}: {
  initial?: SkillRow;
  groups: GroupRow[];
  groupId: string;
  busy: boolean;
  devices: number;
  onSubmit: (v: SkillValues) => unknown;
  onCancel: () => void;
}) {
  const [v, setV] = useState<SkillValues>({
    groupId,
    name: initial?.name ?? "",
    summary: initial?.summary ?? "",
    instructions: initial?.instructions ?? "",
    reward: initial?.reward ?? 5,
    notify: !initial && devices > 0,
  });
  return (
    <form
      className="grid gap-3 md:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit(v);
      }}
    >
      <label className="text-xs text-muted">
        Skill name
        <input className={input} required minLength={2} maxLength={80} placeholder="Load the dishwasher" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-xs text-muted">
          Group
          <select className={input} value={v.groupId} onChange={(e) => setV({ ...v, groupId: e.target.value })}>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted">
          Reward ($ credit)
          <input className={input} type="number" min={0} max={1000} value={v.reward} onChange={(e) => setV({ ...v, reward: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
        </label>
      </div>
      <label className="text-xs text-muted md:col-span-2">
        Summary (one line, shown in the list)
        <input className={input} required minLength={2} maxLength={200} placeholder="Rinse and load plates and cups into a dishwasher." value={v.summary} onChange={(e) => setV({ ...v, summary: e.target.value })} />
      </label>
      <label className="text-xs text-muted md:col-span-2">
        Instructions (shown before recording)
        <textarea
          className={clsx(input, "min-h-28")}
          required
          minLength={10}
          maxLength={2000}
          placeholder="Wear your capture gloves and glasses. Start the recording, then…"
          value={v.instructions}
          onChange={(e) => setV({ ...v, instructions: e.target.value })}
        />
      </label>
      <div className="flex flex-wrap items-center gap-3 md:col-span-2">
        {!initial && (
          <label className={clsx("flex items-center gap-2 text-sm", devices === 0 && "opacity-50")}>
            <input type="checkbox" disabled={devices === 0} checked={v.notify} onChange={(e) => setV({ ...v, notify: e.target.checked })} />
            Notify all collectors ({devices} phone{devices === 1 ? "" : "s"})
          </label>
        )}
        <div className="flex-1" />
        <Button type="button" variant="ghost" onClick={onCancel}>
          <X className="size-3.5" /> Cancel
        </Button>
        <Button type="submit" variant="primary" loading={busy}>
          {initial ? "Save skill" : "Add skill"}
        </Button>
      </div>
    </form>
  );
}

function NotifyForm({ busy, onSubmit }: { busy: boolean; onSubmit: (v: { title: string; body: string }) => Promise<boolean> }) {
  const [v, setV] = useState({ title: "New skills to train", body: "New skills have been added in the app. Open Train to record them." });
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit(v);
      }}
    >
      <label className="w-56 text-xs text-muted">
        Title
        <input className={input} required minLength={2} maxLength={80} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
      </label>
      <label className="min-w-64 flex-1 text-xs text-muted">
        Message
        <input className={input} required minLength={2} maxLength={200} value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} />
      </label>
      <Button type="submit" variant="primary" loading={busy} disabled={busy}>
        <BellRing className="size-3.5" /> Send
      </Button>
    </form>
  );
}
