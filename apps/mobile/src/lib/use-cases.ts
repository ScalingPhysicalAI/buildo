// The Skills tab's top-level picker: which setting the user is collecting
// data for. Each use case lists the predefined skill slugs that belong to
// it. The server's catalog now sends these groups (managed from the Looni
// Dashboard), and the app uses those; USE_CASES below is only the fallback
// for when the server hasn't sent any (older server, or offline). Pairing your capture gear is NOT one of these -- that's gated at the
// point you actually try to record (see skill/[slug].tsx), same as before
// this feature existed.

// Built-in keys have their own icons; groups added from the dashboard get a generic one.
export type UseCaseKey = string;

export interface UseCase {
  key: UseCaseKey;
  title: string;
  description: string;
  skillSlugs: string[];
}

export const USE_CASES: UseCase[] = [
  {
    key: "HOME",
    title: "Home",
    description: "Collect data for everyday home tasks",
    skillSlugs: ["wash-dish", "pour-coffee", "load-washing-machine", "fold-towel", "wipe-counter"],
  },
  {
    key: "SHOP",
    title: "Shops",
    description: "Collect data for retail shop tasks",
    skillSlugs: ["greet-and-handoff", "sort-pantry-items", "scan-and-bag-item", "restock-shelf"],
  },
  {
    key: "OFFICE",
    title: "Offices",
    description: "Collect data for office tasks",
    skillSlugs: ["water-plant", "deliver-mail-to-desk", "tidy-meeting-room", "restock-supply-cabinet"],
  },
  {
    key: "WAREHOUSE",
    title: "Warehouses",
    description: "Collect data for warehouse logistics tasks",
    skillSlugs: ["scan-and-palletize-box", "pick-item-for-order", "label-and-seal-package", "load-truck-dock"],
  },
  {
    key: "HOSPITAL",
    title: "Hospitals",
    description: "Collect data for hospital support tasks",
    skillSlugs: ["deliver-meal-tray", "restock-supply-cart", "sanitize-surface", "fetch-and-deliver-item"],
  },
];

/** The server's groups if it sent any, else the built-in list. */
export function resolveUseCases(serverGroups: UseCase[] | null | undefined): UseCase[] {
  return serverGroups && serverGroups.length ? serverGroups : USE_CASES;
}

export function getUseCase(key: string | undefined, useCases: UseCase[] = USE_CASES): UseCase | undefined {
  return useCases.find((u) => u.key === key);
}
