import "server-only";

import { PrismaClient } from "@prisma/client";

const g = globalThis as unknown as { dashboardPrisma?: PrismaClient };

export const prisma = g.dashboardPrisma ?? new PrismaClient({ log: ["error"] });

if (process.env.NODE_ENV !== "production") g.dashboardPrisma = prisma;
