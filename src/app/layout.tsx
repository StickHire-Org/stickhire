import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "StickHire",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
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
