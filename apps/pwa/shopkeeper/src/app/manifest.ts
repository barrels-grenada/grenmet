import type { MetadataRoute } from "next";

// Written once at build time (static export).
export const dynamic = "force-static";

/**
 * The web app manifest: what makes "Add to Home Screen" install the app with
 * its own icon and no browser bar.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Shop Keeper",
    short_name: "Shop Keeper",
    description: "Sell, take payment and give receipts from your phone.",
    lang: "en",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
