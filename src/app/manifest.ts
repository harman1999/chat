import type { MetadataRoute } from "next";
import { APP } from "@/lib/constants";

/**
 * What makes the site installable: with this, a service worker (public/sw.js) and the icons, a phone
 * or computer offers "Add to Home Screen" / "Install", and the app then opens full-screen with its own icon.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: APP.name,
    short_name: APP.name,
    description: APP.tagline,
    start_url: "/workspace",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#1d6bde",
    categories: ["business", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
