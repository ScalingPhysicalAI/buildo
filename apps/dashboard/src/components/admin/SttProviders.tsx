"use client";

import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "@/lib/api";

import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";

interface Provider {
  id: string;
  name: string;
  kind: "OPENAI_COMPATIBLE" | "DEEPGRAM";
  model: string | null;
  baseUrl: string | null;
  enabled: boolean;
}

const PRESETS = {
  openai: { name: "OpenAI Whisper", kind: "OPENAI_COMPATIBLE", baseUrl: "https://api.openai.com/v1", model: "whisper-1" },
  groq: { name: "Groq Whisper", kind: "OPENAI_COMPATIBLE", baseUrl: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo" },
  deepgram: { name: "Deepgram", kind: "DEEPGRAM", baseUrl: "https://api.deepgram.com", model: "nova-3" },
  custom: { name: "", kind: "OPENAI_COMPATIBLE", baseUrl: "", model: "" },
} as const;

export function SttProviders({ providers }: { providers: Provider[] }) {
  const router = useRouter();
  const [f, setF] = useState({ ...PRESETS.openai, apiKey: "" } as { name: string; kind: Provider["kind"]; baseUrl: string; model: string; apiKey: string });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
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
    <div className="space-y-4">
      <ul className="divide-y divide-line rounded-xl border border-line">
        <li className="flex items-center gap-3 px-4 py-3">
          <div className="flex-1">
            <div className="text-sm font-semibold">Chrome (built-in)</div>
            <div className="text-xs text-muted">Web Speech API · default · free · runs in the reviewer&apos;s browser</div>
          </div>
          <Badge tone="ok">always on</Badge>
        </li>
        {providers.map((p) => (
          <li key={p.id} className="flex items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold">{p.name}</div>
              <div className="truncate text-xs text-muted">
                {p.kind === "DEEPGRAM" ? "Deepgram" : "OpenAI-compatible"} · {p.model ?? "default model"} · {p.baseUrl ?? "default URL"}
              </div>
            </div>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => api(`/api/stt/providers/${p.id}`, { method: "PATCH", body: { enabled: !p.enabled } }), "Saved.")}>
              {p.enabled ? "Disable" : "Enable"}
            </Button>
            <button className="rounded p-1.5 text-muted hover:text-bad" disabled={busy} title="Remove" onClick={() => run(() => api(`/api/stt/providers/${p.id}`, { method: "DELETE" }), "Removed.")}>
              <Trash2 className="size-3.5" />
            </button>
          </li>
        ))}
      </ul>

      <form
        className="space-y-3 rounded-xl border border-dashed border-line-strong p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(
            () => api("/api/stt/providers", { body: { ...f, baseUrl: f.baseUrl || null, model: f.model || null } }).then(() => setF({ ...PRESETS.openai, apiKey: "" })),
            "Provider added. Its API key is encrypted and never sent to browsers."
          );
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold">Add a provider</span>
          {(Object.keys(PRESETS) as (keyof typeof PRESETS)[]).map((k) => (
            <button key={k} type="button" className="rounded-full border border-line px-2 py-0.5 text-xs hover:border-accent" onClick={() => setF({ ...PRESETS[k], apiKey: f.apiKey })}>
              {k === "custom" ? "Custom" : PRESETS[k].name}
            </button>
          ))}
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <input className="input" placeholder="Display name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as Provider["kind"] })}>
            <option value="OPENAI_COMPATIBLE">OpenAI-compatible (/audio/transcriptions)</option>
            <option value="DEEPGRAM">Deepgram (/v1/listen)</option>
          </select>
          <input className="input" placeholder="Base URL" value={f.baseUrl} onChange={(e) => setF({ ...f, baseUrl: e.target.value })} />
          <input className="input" placeholder="Model" value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} />
        </div>
        <input className="input font-mono text-xs" type="password" autoComplete="off" placeholder="API key" required value={f.apiKey} onChange={(e) => setF({ ...f, apiKey: e.target.value })} />
        <Button variant="primary" loading={busy}>
          <Plus className="size-4" /> Add provider
        </Button>
      </form>
      {msg && <p className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-ok-soft text-ok" : "bg-bad-soft text-bad"}`}>{msg.text}</p>}
    </div>
  );
}
