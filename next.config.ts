import type { NextConfig } from "next";
const nextConfig: NextConfig = {
  async rewrites() {
    return [{ source: "/.well-known/agent-card.json", destination: "/api/a2a/agent-card" }];
  },
};
export default nextConfig;
