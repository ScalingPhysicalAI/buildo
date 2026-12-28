// One codebase, two dashboards. The same app is deployed twice (two Vercel
// projects, same database and decrypted-artifact store):
//   - Looni Dashboard      DASHBOARD_BRAND=looni (default), /looni-dashboard
//   - Starforge Dashboard  DASHBOARD_BRAND=starforge,       /starforge-dashboard
// Only the look and names differ (Starforge uses the developer portal's dark
// black + sand theme). Every feature, access rule and audit entry is shared,
// so an update lands in both. next.config.ts exposes the value to the browser.

export type BrandId = "looni" | "starforge";

export interface Brand {
  id: BrandId;
  /** Browser title and headings. */
  name: string;
  /** Square mark (sidebar, favicon). */
  mark: string;
  /** Wide logo shown on the sign-in page and sidebar, if the brand has one. */
  wordmark: string | null;
  /** How staff-facing copy refers to the recording app. */
  appName: string;
  /** Prefix for this browser's saved preferences. */
  storage: string;
  /** Session cookie name (each dashboard has its own sign-in). */
  cookie: string;
  /** Dark only (Starforge, like the portal) or light/dark/system. */
  darkOnly: boolean;
  /**
   * Runs the collectors' app: may ban / delete collector accounts, its admins
   * (not only super admins) may delete recordings, and its re-record requests
   * reach collectors. Only Looni. (Both dashboards edit the skills catalog,
   * and super admins on both may delete recordings.)
   */
  ownsCollectorApp: boolean;
}

const BRANDS: Record<BrandId, Brand> = {
  looni: {
    id: "looni",
    name: "Looni Dashboard",
    mark: "/looni-mark.png",
    wordmark: null,
    appName: "the Looni app",
    storage: "looni",
    cookie: "looni_staff",
    darkOnly: false,
    ownsCollectorApp: true,
  },
  starforge: {
    id: "starforge",
    name: "Starforge Dashboard",
    mark: "/starforge-mark.svg",
    wordmark: "/starforge-wordmark.png",
    appName: "the data collection app",
    storage: "starforge",
    cookie: "starforge_staff",
    darkOnly: false,
    ownsCollectorApp: false,
  },
};

export const BRAND: Brand = BRANDS[process.env.NEXT_PUBLIC_DASHBOARD_BRAND === "starforge" ? "starforge" : "looni"];

/** Session cookie name for this deployment (`__Host-` in production). */
export const sessionCookieName = (prod: boolean) => (prod ? `__Host-${BRAND.cookie}` : BRAND.cookie);
