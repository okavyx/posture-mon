import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const candidateHost = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host") ?? "localhost:3000";
  const host = /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(candidateHost) ? candidateHost : "localhost:3000";
  const forwardedProtocol = requestHeaders.get("x-forwarded-proto");
  const protocol = forwardedProtocol === "https" || (!host.startsWith("localhost") && !host.startsWith("127.0.0.1")) ? "https" : "http";
  const metadataBase = new URL(`${protocol}://${host}`);

  return {
    metadataBase,
    title: {
      default: "Posture Monitor",
      template: "%s | Posture Monitor",
    },
    description: "A private, on-device reminder for the chin-in-hand posture, with configurable sound, voice and MP3 alerts.",
    openGraph: {
      type: "website",
      title: "Posture Monitor",
      description: "Catch the slump before it settles in.",
      images: [{ url: "/og.png", width: 1200, height: 630, alt: "Posture Monitor by Okavyx" }],
    },
    twitter: {
      card: "summary_large_image",
      title: "Posture Monitor",
      description: "Catch the slump before it settles in.",
      images: ["/og.png"],
    },
  };
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en-AU">
      <body>{children}</body>
    </html>
  );
}
