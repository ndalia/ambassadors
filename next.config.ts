import type { NextConfig } from "next";
const nextConfig: NextConfig = {
  devIndicators: false,
  ...(process.env.AMBASSADORS_NEXT_DIST_DIR ? { distDir: process.env.AMBASSADORS_NEXT_DIST_DIR } : {}),
  async rewrites() {
    return [{ source: "/.well-known/agent-card.json", destination: "/api/a2a/agent-card" }];
  },
};
export default nextConfig;
