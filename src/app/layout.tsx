import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Inter, JetBrains_Mono } from "next/font/google";
import { AppProviders } from "@/components/providers/app-providers";
import { APPEARANCE_HEAD_SCRIPT } from "@/lib/appearance-colors";
import { APP } from "@/lib/constants";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const mono = JetBrains_Mono({
  variable: "--font-mono-code",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: `${APP.name} — ${APP.tagline}`,
    template: `%s · ${APP.name}`,
  },
  description: APP.tagline,
  applicationName: APP.name,
  // iPhone: opens full-screen from the home screen, with the app's own name.
  appleWebApp: { capable: true, title: APP.name, statusBarStyle: "default" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#16181f" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Set by src/proxy.ts for this request. Reading it also makes every page render
  // per request, which a nonce requires: a page built ahead of time has none.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Restores a person's chosen sidebar / top bar colours before the first
            paint, from plain hex values cached by lib/appearance-colors.ts.
            Without it the default blue would flash on every page load. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: APPEARANCE_HEAD_SCRIPT }} />
      </head>
      {/* Browser extensions (Grammarly, password managers) add attributes to
          <body> before React loads. suppressHydrationWarning ignores attribute
          differences on this one element only; children are still checked. */}
      <body className={`${inter.variable} ${mono.variable} antialiased`} suppressHydrationWarning>
        <AppProviders nonce={nonce}>{children}</AppProviders>
      </body>
    </html>
  );
}
