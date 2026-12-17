// Fetches and caches the skill catalog and the user's own recording
// sessions, with mutation helpers that re-sync the catalog after a write
// (upload, start training, create a custom skill).

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import { useAuth } from "./auth-context";
import {
  createCustomSkill as apiCreateCustomSkill,
  createSkillCollection as apiCreateSkillCollection,
  fetchSkillCatalogWithGroups as apiFetchSkillCatalog,
  startTraining as apiStartTraining,
  type SkillCatalogEntry,
  type SkillCollectionSession,
  type SkillDefinition,
} from "./skills-api";
import { resolveUseCases, type UseCase } from "./use-cases";

interface SkillsState {
  catalog: SkillCatalogEntry[];
  /** The Train tab's groups: from the server, or the built-in list. */
  useCases: UseCase[];
  isLoading: boolean;
  refreshCatalog: () => Promise<void>;
  recordUpload: (
    skillSlug: string,
    fileName?: string,
    durationSec?: number,
    sizeBytes?: number,
    debug?: boolean
  ) => Promise<SkillCollectionSession>;
  startTraining: (collectionId: string) => Promise<void>;
  createCustomSkill: (name: string) => Promise<SkillDefinition>;
}

const SkillsContext = createContext<SkillsState | null>(null);

export function SkillsProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [catalog, setCatalog] = useState<SkillCatalogEntry[]>([]);
  const [serverGroups, setServerGroups] = useState<UseCase[] | null>(null);
  // Which account the catalog in state belongs to; loading until it's this one.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  const refreshCatalog = useCallback(async () => {
    const { skills, groups } = await apiFetchSkillCatalog();
    setCatalog(skills);
    setServerGroups(groups);
  }, []);

  useEffect(() => {
    if (!user) return;
    Promise.resolve()
      .then(refreshCatalog)
      .catch((err) => console.warn("[skills] initial fetch failed:", err))
      .finally(() => setLoadedFor(user.id));
  }, [user, refreshCatalog]);
  const isLoading = !!user && loadedFor !== user.id;

  async function recordUpload(
    skillSlug: string,
    fileName?: string,
    durationSec?: number,
    sizeBytes?: number,
    debug?: boolean
  ) {
    const collection = await apiCreateSkillCollection(skillSlug, fileName, durationSec, sizeBytes, debug);
    // Not awaited: a failed refresh must not fail the upload (each retry
    // would then create another empty server record). Upload completion
    // refreshes the catalog again anyway.
    refreshCatalog().catch(() => undefined);
    return collection;
  }

  async function startTraining(collectionId: string) {
    await apiStartTraining(collectionId);
    await refreshCatalog();
  }

  async function createCustomSkill(name: string) {
    const skill = await apiCreateCustomSkill(name);
    await refreshCatalog();
    return skill;
  }

  return (
    <SkillsContext.Provider
      value={{
        catalog: user ? catalog : [],
        useCases: resolveUseCases(user ? serverGroups : null),
        isLoading,
        refreshCatalog,
        recordUpload,
        startTraining,
        createCustomSkill,
      }}
    >
      {children}
    </SkillsContext.Provider>
  );
}

export function useSkills(): SkillsState {
  const ctx = useContext(SkillsContext);
  if (!ctx) throw new Error("useSkills must be used within SkillsProvider");
  return ctx;
}
