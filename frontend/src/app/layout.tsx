import type { Metadata } from "next";
import { WalletProvider } from "@/context/WalletContext";
import "./globals.css";

export const metadata: Metadata = {
  title: "SubVault — Web3 Subscription Vault & CIP-68 Dynamic Membership",
  description:
    "Cardano Preprod recurring pull-payment subscription protocol with CIP-68 Dynamic NFTs and Plutus V3 Withdraw-Zero Batch Collect.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi" className="dark">
      <body className="antialiased selection:bg-sky-500/30 selection:text-sky-100">
        <WalletProvider>{children}</WalletProvider>
      </body>
    </html>
  );
}
