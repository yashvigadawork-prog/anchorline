import type { Metadata } from "next";
import Script from "next/script";
import { Suspense } from "react";
import { Manrope, Sora } from "next/font/google";
import "./globals.css";
import { PaperBanner } from "@/components/PaperBanner";
import { SiteHeader } from "@/components/SiteHeader";
import { NavBar, NavLinks } from "@/components/NavLinks";

const body = Manrope({ variable: "--font-body", subsets: ["latin"] });
const head = Sora({ variable: "--font-head", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Anchorline Capital pilot dashboard",
  description: "Live results of a paper-money, news-driven trading pilot. Simulated money. Not investment advice.",
};

// Sets the saved light/dark choice before first paint so the page does not flash.
const THEME_SCRIPT = `try{var t=localStorage.getItem("theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  const testData = process.env.APP_ENV !== "production";
  return (
    <html lang="en-IN" className={`${body.variable} ${head.variable}`} data-scroll-behavior="smooth" suppressHydrationWarning>
      <body className="min-h-screen flex flex-col">
        <Script id="theme-init" strategy="beforeInteractive">{THEME_SCRIPT}</Script>
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-surface focus:p-3">Skip to main content</a>
        <PaperBanner testData={testData} />
        <div className="flex flex-1 flex-col lg:pl-[104px]">
          <Suspense fallback={<NavBar path="/family" />}><NavLinks /></Suspense>
          <SiteHeader />
          <main id="main" className="mx-auto w-full max-w-[1200px] flex-1 px-4 py-5 sm:px-6">{children}</main>
          <footer className="mx-auto w-full max-w-[1200px] px-4 pb-32 pt-8 text-sm text-muted sm:px-6 lg:pb-8">
            Paper trading only. Times are shown in IST (India Standard Time). Estimates are labelled as estimates.
          </footer>
        </div>
      </body>
    </html>
  );
}
