import { withBase } from "@/lib/base-path";
import type { Metadata } from "next";
import { Barlow, Bebas_Neue, Space_Mono } from "next/font/google";

import "./globals.css";

const barlow = Barlow({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-barlow" });
const bebas = Bebas_Neue({ subsets: ["latin"], weight: "400", variable: "--font-bebas" });
const spaceMono = Space_Mono({ subsets: ["latin"], weight: ["400", "700"], variable: "--font-space-mono" });

export const metadata: Metadata = {
  title: { default: "Looni Dashboard", template: "%s · Looni Dashboard" },
  description: "Internal review dashboard for Looni data collection.",
  robots: { index: false, follow: false },
  icons: { icon: withBase("/looni-mark.png") },
};

// Sets the theme before first paint (no light/dark flash).
const themeScript = `(function(){try{var t=localStorage.getItem('looni-theme');if(!t||t==='system'){t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}document.documentElement.dataset.theme=t}catch(e){}})()`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${barlow.variable} ${bebas.variable} ${spaceMono.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
