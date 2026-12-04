// Talks to the portal's /api/skills routes -- the skill catalog and the
// 24h training timer. Same bearer-token request() helper as api.ts.

import { request, SERVER_URL } from "./api";

export type CollectionStatus = "UPLOADED" | "TRAINING" | "TRAINED" | "FAILED";

export interface SkillDefinition {
  id: string;
  slug: string;
  name: string;
  summary: string;
  instructions: string;
  category: string;
  reward: number;
  active: boolean;
  isCustom: boolean;
  createdAt: string;
}

export interface SkillCollectionSession {
  id: string;
  userId: string;
  skillId: string;
  status: CollectionStatus;
  fileName: string | null;
  durationSec: number | null;
  videoUrl: string | null;
  sizeBytes: number | null;
  rewardPaid: boolean;
  trainStartedAt: string | null;
  trainEndsAt: string | null;
  createdAt: string;
  updatedAt: string;
  skill?: SkillDefinition;
}

export interface SkillCatalogEntry extends SkillDefinition {
  collection: SkillCollectionSession | null;
}

export async function fetchSkillCatalog(): Promise<SkillCatalogEntry[]> {
  const data = await request<{ skills: SkillCatalogEntry[] }>("/api/skills/catalog");
  return data.skills;
}

export async function fetchSkillCollections(): Promise<SkillCollectionSession[]> {
  const data = await request<{ collections: SkillCollectionSession[] }>("/api/skills/collections");
  return data.collections;
}

export async function createSkillCollection(
  skillSlug: string,
  fileName?: string,
  durationSec?: number,
  sizeBytes?: number,
  // Debug screen's uploads only -- skips the server's real-recording
  // minimum-length rule, since this is testing the pipeline, not actually
  // recording a paid skill.
  debug?: boolean
): Promise<SkillCollectionSession> {
  const data = await request<{ collection: SkillCollectionSession }>("/api/skills/collections", {
    method: "POST",
    body: JSON.stringify({ skillSlug, fileName, durationSec, sizeBytes, debug }),
  });
  return data.collection;
}

// The route @vercel/blob/client's upload() calls itself to mint a
// short-lived, path-scoped token and, later, to tell the server an upload
// finished -- this app never sends the file bytes through its own backend.
export const EPISODE_UPLOAD_URL = `${SERVER_URL}/api/skills/collections/upload-url`;

export async function startTraining(collectionId: string): Promise<SkillCollectionSession> {
  const data = await request<{ collection: SkillCollectionSession }>(
    `/api/skills/collections/${collectionId}/train`,
    { method: "POST" }
  );
  return data.collection;
}

export async function createCustomSkill(name: string): Promise<SkillDefinition> {
  const data = await request<{ skill: SkillDefinition }>("/api/skills/custom", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
  return data.skill;
}
