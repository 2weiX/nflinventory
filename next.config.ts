import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The cropsheet venv lives in tools/ and is invoked as a subprocess, never
  // bundled. Turbopack's file tracer follows the .venv/bin/python symlink out of
  // the project root and panics unless the whole directory is excluded.
  outputFileTracingExcludes: {
    "*": ["tools/cropsheet/**"],
  },
};

export default nextConfig;
