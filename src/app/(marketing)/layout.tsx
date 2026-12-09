import type { Metadata } from "next";
import { Inter, Plus_Jakarta_Sans } from "next/font/google";
import { Footer } from "@/marketing/components/Footer";
import { Header } from "@/marketing/components/Header";
import "@/marketing/tokens.css";
import "@/marketing/base.css";

// next/font downloads the fonts at build time and serves them from our own
// domain, so no request goes to Google when someone visits the site.
const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], weight: ["600", "700", "800"], variable: "--font-jakarta" });
const inter = Inter({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-inter" });

export const metadata: Metadata = {
  title: "StickHire",
};

/**
 * The marketing site's root layout. It is separate from the app's root
 * layout so the two never share styles, and the "Prototype. Synthetic data
 * only." banner stays on the app. Static pages: no cookies, no tracking,
 * no third-party scripts (docs/design/stickhire-design/site-spec.md).
 */
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-GB" className={`${jakarta.variable} ${inter.variable}`}>
      <body>
        <a href="#main" className="skip-link">
          Skip to main content
        </a>
        <Header />
        <main id="main">{children}</main>
        <Footer />
      </body>
    </html>
  );
}
