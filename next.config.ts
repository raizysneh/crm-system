import type { NextConfig } from "next";

// Security headers sent with every page and API response.
const securityHeaders = [
  // Browsers must only ever use HTTPS for this site (2 years).
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  // The app may not be shown inside another site's frame (clickjacking).
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
  // Don't let the browser guess file types (stops uploaded files running as scripts).
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Don't leak full internal URLs (task ids etc.) to other sites.
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Microphone is used by chat voice messages; everything else is off.
  { key: "Permissions-Policy", value: "camera=(), geolocation=(), payment=(), usb=(), microphone=(self)" },
];

const nextConfig: NextConfig = {
  // Type errors now fail the build instead of shipping silently.
  typescript: {
    ignoreBuildErrors: false,
  },
  poweredByHeader: false,
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "*.supabase.co" },
    ],
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
