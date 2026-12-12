import { defineConfig } from "prisma/config";

// Prisma 7 does not read .env files. The repo's .env is two folders up from here. Variables that
// are already set (shell, CI) win. A missing .env is fine: CI and fresh clones have none.
try {
  process.loadEnvFile(new URL("../../.env", import.meta.url));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    // The throwaway spike database only (recon_spike3), never the dev database. Not env("..."),
    // because that helper throws when the variable is unset, which would break `prisma generate`
    // (and so `pnpm install`) on a machine with no .env.
    url: process.env["SPIKE_3_DATABASE_URL"] ?? "",
  },
});
