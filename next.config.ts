import type { NextConfig } from "next";
import { resolvePhotoBase } from "./lib/cardPhotos";

const nextConfig: NextConfig = {
  // The card page is a client component and cannot read server-only env vars. Resolve the photo base here, on the
  // server at build time (NEXT_PUBLIC_PHOTO_BASE_URL, else PHOTO_BASE_URL) and inline it. It is a public URL, no secret.
  env: {
    NEXT_PUBLIC_PHOTO_BASE_URL: resolvePhotoBase(process.env.NEXT_PUBLIC_PHOTO_BASE_URL, process.env.PHOTO_BASE_URL),
    NEXT_PUBLIC_VERSION: "0.5.45",
  },
  // The cropsheet venv lives in tools/ and is invoked as a subprocess, never
  // bundled. Turbopack's file tracer follows the .venv/bin/python symlink out of
  // the project root and panics unless the whole directory is excluded.
  outputFileTracingExcludes: {
    "*": ["tools/cropsheet/**"],
  },
};

export default nextConfig;
