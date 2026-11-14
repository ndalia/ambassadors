const backend = process.env.BACKEND_URL || "http://127.0.0.1:8000";

/** @type {import('next').NextConfig} */
const config = {
  output: process.env.NODE_ENV === "production" ? "export" : undefined,
  images: { unoptimized: true },
  trailingSlash: false,
  ...(process.env.NODE_ENV === "production"
    ? {}
    : { rewrites: async () => [{ source: "/api/:path*", destination: `${backend}/api/:path*` }] }),
};

export default config;
