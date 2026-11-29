import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["exceljs"],
  outputFileTracingIncludes: {
    "/api/**": ["./data/listed_corps.json"],
  },
};

export default nextConfig;
