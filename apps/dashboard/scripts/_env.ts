// Loads apps/dashboard/.env.local / .env for the CLI scripts (Next does this
// itself for the app).
import { existsSync } from "node:fs";
import { join } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = join(__dirname, "..", f);
  if (existsSync(p)) process.loadEnvFile(p);
}
