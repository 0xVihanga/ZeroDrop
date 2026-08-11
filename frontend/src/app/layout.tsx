import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { connection } from "next/server";

import "./globals.css";
import PwaRegistration from "../components/PwaRegistration";
import SiteNavigation from "../components/SiteNavigation";

export const metadata: Metadata = {
  title: "ZeroDrop | Private file sharing",
  description: "End-to-end encrypted, peer-to-peer file sharing.",
  applicationName: "ZeroDrop",
  appleWebApp: { capable: true, title: "ZeroDrop", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  themeColor: "#4f46e5",
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  await connection();
  return (
    <html lang="en">
      <body><SiteNavigation />{children}<PwaRegistration /></body>
    </html>
  );
}
