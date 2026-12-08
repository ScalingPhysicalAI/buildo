// Bootstrap (or recover) a super admin account -- the only way to create the
// first one, so no one can self-register as staff through the web.
//
//   pnpm --filter @looni/dashboard staff:create-admin --email ceo@company.com --name "Jane Doe"
//   pnpm --filter @looni/dashboard staff:create-admin --dashboard starforge --email ceo@company.com
//
// --dashboard looni (default) | starforge: which dashboard the account is for.
// The two share one database but have separate staff accounts.
//
// Prints a one-time temporary password; the first sign-in forces a password
// change.
import "./_env";

import { randomBytes } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const argv = process.argv.slice(2);
const arg = (f: string) => {
  const i = argv.indexOf(f);
  return i === -1 ? undefined : argv[i + 1];
};

async function main() {
  const email = arg("--email")?.trim().toLowerCase();
  const name = arg("--name")?.trim() || email?.split("@")[0];
  const which = (arg("--dashboard") ?? "looni").trim().toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name || (which !== "looni" && which !== "starforge")) {
    console.error('Usage: staff:create-admin [--dashboard looni|starforge] --email <email> [--name "Full Name"]');
    process.exit(1);
  }
  const dashboard = which === "starforge" ? "STARFORGE" : "LOONI";
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("DATABASE_URL is not set");
  console.log(`Database: ${new URL(dbUrl).host} · dashboard: ${dashboard}`);
  const prisma = new PrismaClient();
  const password = `${randomBytes(18).toString("base64url")}7`;
  const passwordHash = await bcrypt.hash(password, 12);
  const key = { dashboard_email: { dashboard, email } } as const;
  const existing = await prisma.staffUser.findUnique({ where: key });
  const user = existing
    ? await prisma.staffUser.update({
        where: key,
        data: { role: "SUPER_ADMIN", active: true, passwordHash, mustChangePassword: true },
      })
    : await prisma.staffUser.create({ data: { dashboard, email, name, role: "SUPER_ADMIN", passwordHash, mustChangePassword: true } });
  await prisma.staffSession.updateMany({ where: { staffId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
  await prisma.staffAuditLog.create({ data: { dashboard, staffId: user.id, action: existing ? "staff.password_reset" : "staff.create", detail: { via: "cli", role: "SUPER_ADMIN" } } });
  await prisma.$disconnect();
  console.log(`${existing ? "Reset" : "Created"} ${dashboard === "STARFORGE" ? "Starforge" : "Looni"} Dashboard super admin ${email}`);
  console.log(`Temporary password (shown once): ${password}`);
  console.log("Sign in at the dashboard; you'll be asked to change it.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
