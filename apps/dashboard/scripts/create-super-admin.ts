// Bootstrap (or recover) a super admin account -- the only way to create the
// first one, so no one can self-register as staff through the web.
//
//   pnpm --filter @looni/dashboard staff:create-admin --email ceo@company.com --name "Jane Doe"
//
// Prints a one-time temporary password; the first sign-in forces a password
// change and two-factor setup.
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
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) {
    console.error('Usage: staff:create-admin --email <email> [--name "Full Name"]');
    process.exit(1);
  }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("DATABASE_URL is not set");
  console.log(`Database: ${new URL(dbUrl).host}`);
  const prisma = new PrismaClient();
  const password = `${randomBytes(18).toString("base64url")}7`;
  const passwordHash = await bcrypt.hash(password, 12);
  const existing = await prisma.staffUser.findUnique({ where: { email } });
  const user = existing
    ? await prisma.staffUser.update({
        where: { email },
        data: { role: "SUPER_ADMIN", active: true, passwordHash, mustChangePassword: true },
      })
    : await prisma.staffUser.create({ data: { email, name, role: "SUPER_ADMIN", passwordHash, mustChangePassword: true } });
  await prisma.staffSession.updateMany({ where: { staffId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
  await prisma.staffAuditLog.create({ data: { staffId: user.id, action: existing ? "staff.password_reset" : "staff.create", detail: { via: "cli", role: "SUPER_ADMIN" } } });
  await prisma.$disconnect();
  console.log(`${existing ? "Reset" : "Created"} super admin ${email}`);
  console.log(`Temporary password (shown once): ${password}`);
  console.log("Sign in at the dashboard; you'll be asked to change it and set up two-factor.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
