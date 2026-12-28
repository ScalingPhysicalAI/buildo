import { withBase } from "@/lib/base-path";
import { BRAND } from "@/lib/brand";
import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import { Suspense } from "react";

import { NavTracker } from "@/components/nav/NavTracker";

import "./globals.css";

const plexSans = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-plex-sans" });
const plexMono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-plex-mono" });

export const metadata: Metadata = {
  title: { default: BRAND.name, template: `%s · ${BRAND.name}` },
  description: `${BRAND.name}: internal review of recorded episodes.`,
  robots: { index: false, follow: false },
  icons: { icon: withBase(BRAND.mark) },
};

// Sets the theme before first paint (no light/dark flash).
const themeScript = BRAND.darkOnly
  ? `document.documentElement.dataset.theme='dark'`
  : `(function(){try{var t=localStorage.getItem('${BRAND.storage}-theme');if(!t||t==='system'){t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}document.documentElement.dataset.theme=t}catch(e){}})()`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning data-brand={BRAND.id} className={`${plexSans.variable} ${plexMono.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-dvh">
        {children}
        <Suspense>
          <NavTracker />
        </Suspense>
      </body>
    </html>
  );
}
