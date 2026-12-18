import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import AuthGate from "@/components/AuthGate";
import ErrorTap from "@/components/ErrorTap";
import "./globals.css";

export const metadata: Metadata = {
  title: "NFL Inventory",
  applicationName: "NFL Inventory",
  icons: { icon: "/icon.svg", apple: "/apple-icon.png" },
  appleWebApp: { capable: true, title: "NFL Inventory", statusBarStyle: "default" },
};
export const viewport: Viewport = { themeColor: "#18181b", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AuthGate>{children}</AuthGate>
        <ErrorTap />
      </body>
    </html>
  );
}
