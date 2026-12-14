import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Kept on deliberately: data reads are request-time by default; see docs/ARCHITECTURE.md section 12.
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
