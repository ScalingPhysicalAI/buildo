import "server-only";

import type { SttProvider } from "@prisma/client";

import { HttpError } from "./http";
import { open } from "./kek";

// Server-side speech-to-text adapters. The browser records the reviewer's
// narration and posts it here; the provider's API key never leaves the
// server. Add a provider kind by adding a case below.

export interface SttSegment {
  startSec: number;
  endSec: number;
  text: string;
}

export const sttKeyAad = (id: string) => `stt-provider:${id}`;

function baseUrl(p: SttProvider, fallback: string): string {
  const url = (p.baseUrl || fallback).replace(/\/+$/, "");
  if (process.env.NODE_ENV === "production" && !url.startsWith("https://")) throw new HttpError(400, "Provider base URL must be https");
  return url;
}

export async function transcribe(p: SttProvider, audio: Blob, language?: string): Promise<SttSegment[]> {
  const apiKey = open(p.apiKeyEnc, sttKeyAad(p.id)).toString("utf8");

  if (p.kind === "OPENAI_COMPATIBLE") {
    const form = new FormData();
    form.set("file", audio, "narration.webm");
    form.set("model", p.model || "whisper-1");
    form.set("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "segment");
    if (language) form.set("language", language);
    const res = await fetch(`${baseUrl(p, "https://api.openai.com/v1")}/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}` },
      body: form,
    });
    if (!res.ok) throw new HttpError(502, `${p.name} returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as { text?: string; duration?: number; segments?: { start: number; end: number; text: string }[] };
    if (data.segments?.length) return data.segments.map((s) => ({ startSec: s.start, endSec: s.end, text: s.text.trim() })).filter((s) => s.text);
    return data.text?.trim() ? [{ startSec: 0, endSec: data.duration ?? 0, text: data.text.trim() }] : [];
  }

  if (p.kind === "DEEPGRAM") {
    const params = new URLSearchParams({ model: p.model || "nova-3", smart_format: "true", utterances: "true", punctuate: "true" });
    if (language) params.set("language", language);
    const res = await fetch(`${baseUrl(p, "https://api.deepgram.com")}/v1/listen?${params}`, {
      method: "POST",
      headers: { authorization: `Token ${apiKey}`, "content-type": audio.type || "audio/webm" },
      body: audio,
    });
    if (!res.ok) throw new HttpError(502, `${p.name} returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as {
      results?: { utterances?: { start: number; end: number; transcript: string }[]; channels?: { alternatives?: { transcript?: string }[] }[] };
      metadata?: { duration?: number };
    };
    const utt = data.results?.utterances ?? [];
    if (utt.length) return utt.map((u) => ({ startSec: u.start, endSec: u.end, text: u.transcript.trim() })).filter((s) => s.text);
    const text = data.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim();
    return text ? [{ startSec: 0, endSec: data.metadata?.duration ?? 0, text }] : [];
  }

  throw new HttpError(400, `Unsupported provider kind ${p.kind}`);
}
