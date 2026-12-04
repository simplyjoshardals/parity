import { defineConfig } from "prisma/config";

// Prisma 7 does not read .env files. The repo's .env is two folders up from here.
// Variables that are already set (shell, CI) win, because Node never overrides them.
// A missing .env is fine: CI and fresh clones have none.
try {
  process.loadEnvFile(new URL("../../.env", import.meta.url));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    // This is the URL the Prisma CLI uses (migrate, db pull): the OWNER login, never the runtime
    // one. Not env("..."): that helper throws when the variable is unset, which would break
    // `prisma generate` (and so `pnpm install`) wherever there is no .env. An empty string only
    // fails commands that actually connect, with a clear "Connection url is empty" message.
    url: process.env["MIGRATION_DATABASE_URL"] ?? "",
  },
});
