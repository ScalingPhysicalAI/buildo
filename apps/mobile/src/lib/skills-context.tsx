// Fetches and caches the skill catalog and the user's own recording
// sessions, with mutation helpers that re-sync the catalog after a write
// (upload, start training, create a custom skill).

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import { useAuth } from "./auth-context";
import {
  createCustomSkill as apiCreateCustomSkill,
  createSkillCollection as apiCreateSkillCollection,
  fetchSkillCatalog as apiFetchSkillCatalog,
  startTraining as apiStartTraining,
  type SkillCatalogEntry,
  type SkillCollectionSession,
  type SkillDefinition,
} from "./skills-api";

interface SkillsState {
  catalog: SkillCatalogEntry[];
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
  const [isLoading, setIsLoading] = useState(false);

  const refreshCatalog = useCallback(async () => {
    setCatalog(await apiFetchSkillCatalog());
  }, []);

  useEffect(() => {
    if (!user) {
      setCatalog([]);
      return;
    }
    setIsLoading(true);
    refreshCatalog()
      .catch((err) => console.warn("[skills] initial fetch failed:", err))
      .finally(() => setIsLoading(false));
  }, [user, refreshCatalog]);

  async function recordUpload(
    skillSlug: string,
    fileName?: string,
    durationSec?: number,
    sizeBytes?: number,
    debug?: boolean
  ) {
    const collection = await apiCreateSkillCollection(skillSlug, fileName, durationSec, sizeBytes, debug);
    await refreshCatalog();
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
        catalog,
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
