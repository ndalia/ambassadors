import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Ambassadors · Enterprise demo",
  description: "Persistent AI agents for every customer — interactive sales demo.",
  icons: { icon: "/ambassadors-mark.png" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
