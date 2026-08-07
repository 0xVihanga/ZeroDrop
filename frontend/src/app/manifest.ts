import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "ZeroDrop Private File Sharing",
    short_name: "ZeroDrop",
    description: "End-to-end encrypted, peer-to-peer file sharing.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f8fafc",
    theme_color: "#4f46e5",
    orientation: "any",
    categories: ["utilities", "productivity"],
    icons: [
      { src: "/icons/zerodrop-192.svg", sizes: "192x192", type: "image/svg+xml", purpose: "any" },
      { src: "/icons/zerodrop-512.svg", sizes: "512x512", type: "image/svg+xml", purpose: "maskable" },
    ],
  };
}
