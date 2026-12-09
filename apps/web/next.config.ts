import type { NextConfig } from "next";

const config: NextConfig = {
  // Icons are imported one by one through components/icons/Icon.tsx (DESIGN.md section 9).
  experimental: { optimizePackageImports: ["@phosphor-icons/react"] },
  allowedDevOrigins: ["172.20.10.*"],
};

export default config;
