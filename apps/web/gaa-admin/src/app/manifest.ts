import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "GMS Admin",
    start_url: "/",
    display: "standalone",
    icons: [{ src: "/apple-icon.png", type: "image/png" }],
  };
}
