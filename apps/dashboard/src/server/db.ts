import "server-only";

import { type Dashboard, PrismaClient } from "@prisma/client";

import { BRAND } from "@/lib/brand";

/** This deployment's owner value for staff, teams, reviews and audit rows. */
export const DASHBOARD: Dashboard = BRAND.id === "starforge" ? "STARFORGE" : "LOONI";

// The Looni and Starforge dashboards share one database. Staff accounts,
// teams (collector assignments), reviews, the audit log and public-sample
// picks belong to one
// dashboard each: every query on those tables is scoped to this deployment's
// here, in one place, so no call site can forget. Recordings and collectors
// are shared and not scoped.
const SCOPED = new Set<string>(["StaffUser", "CollectorAssignment", "EpisodeReview", "StaffAuditLog", "PublicSample"]);

type Args = { where?: Record<string, unknown>; data?: unknown; create?: Record<string, unknown> };

function scope(model: string | undefined, operation: string, args: Args): Args {
  if (!model || !SCOPED.has(model)) return args;
  const a = { ...args };
  switch (operation) {
    case "create":
      a.data = { ...(a.data as object), dashboard: DASHBOARD };
      break;
    case "createMany":
    case "createManyAndReturn":
      a.data = (Array.isArray(a.data) ? a.data : [a.data]).map((d) => ({ ...(d as object), dashboard: DASHBOARD }));
      break;
    case "upsert":
      a.where = { ...a.where, dashboard: DASHBOARD };
      a.create = { ...a.create, dashboard: DASHBOARD };
      break;
    default:
      // find*, count, aggregate, groupBy, update*, delete*: filter.
      a.where = { ...a.where, dashboard: DASHBOARD };
  }
  return a;
}

function makeClient() {
  return new PrismaClient({ log: ["error"] }).$extends({
    name: "dashboard-scope",
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          return query(scope(model, operation, args as Args) as typeof args);
        },
      },
    },
  });
}

type Client = ReturnType<typeof makeClient>;
const g = globalThis as unknown as { dashboardPrisma?: Client };

export const prisma: Client = g.dashboardPrisma ?? makeClient();

if (process.env.NODE_ENV !== "production") g.dashboardPrisma = prisma;

