import type { NextConfig } from "next";
import { devApiRewrites } from "./lib/dev-api-proxy";

const config: NextConfig = {
  // Icons are imported one by one through components/icons/Icon.tsx (DESIGN.md section 9).
  experimental: { optimizePackageImports: ["@phosphor-icons/react"] },
  allowedDevOrigins: ["172.20.10.*"],
  // Dev only: /api/* on :3000 reaches the API, so one origin works without the Caddy service.
  // A production build gets no rewrites (T0.13, ADR 0013).
  async rewrites() {
    return devApiRewrites(process.env.NODE_ENV, process.env.API_INTERNAL_URL);
  },
};

export default config;
