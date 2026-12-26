import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { Nav } from "../components/Nav";
import { ExternalLink } from "../components/ui";
import { GITHUB_REPO } from "../lib/services";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

const title = "PulseDeck · public status of everything I ship";
const description =
  "A scheduled prober checks my production sites, records every result, and opens a GitHub issue when one goes down. Built and operated by Faizan Parvez.";
const image = { url: "/og-image.png", alt: "PulseDeck status dashboard" };

export const metadata: Metadata = {
  metadataBase: new URL("https://faizanxbuilds-status.vercel.app"),
  title: { default: title, template: "%s · PulseDeck" },
  description,
  icons: { icon: "/favicon.svg" },
  openGraph: { type: "website", siteName: "PulseDeck", title, description, images: [image] },
  twitter: { card: "summary_large_image", title, description, images: [image] },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
      <body>
        <a href="#main" className="skip-link">
          Skip to main content
        </a>
        <Nav />
        <main id="main" tabIndex={-1}>
          {children}
        </main>
        <footer className="foot">
          <div className="shell">
            <p>Built and operated by Faizan Parvez — public observability pipeline.</p>
            <nav aria-label="Footer">
              <ExternalLink href="https://github.com/Faizan00parvez">GitHub</ExternalLink>
              <ExternalLink href={`https://github.com/${GITHUB_REPO}`}>Source</ExternalLink>
              <a className="link" href="/api/status">
                JSON API
              </a>
            </nav>
          </div>
        </footer>
      </body>
    </html>
  );
}
