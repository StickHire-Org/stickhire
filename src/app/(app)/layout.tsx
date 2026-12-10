import type { Metadata } from "next";
import { connection } from "next/server";
import "./globals.css";

export const metadata: Metadata = {
  title: "StickHire",
  robots: { index: false, follow: false },
};

/**
 * Every app page is rendered per request, so each gets a fresh CSP nonce
 * (src/proxy.ts, ADR 011). Only the marketing pages are static.
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await connection();
  return (
    <html lang="en-GB">
      <body>
        {/* No real candidate data may be used until the DPIA is complete. */}
        <p className="synthetic" role="note">
          Prototype. Synthetic data only.
        </p>
        {children}
      </body>
    </html>
  );
}
