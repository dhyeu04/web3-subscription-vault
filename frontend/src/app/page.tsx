"use client";

import { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Info,
  Terminal,
  X,
} from "lucide-react";
import { Navbar } from "@/components/Navbar";
import { ProviderDashboard } from "@/components/ProviderDashboard";
import { SubscriberPortal } from "@/components/SubscriberPortal";
import { useSubscriptions } from "@/hooks/useSubscriptions";
import { preprodExplorerTxUrl } from "@/lib/provider";

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<"subscriber" | "provider">("subscriber");
  const {
    env,
    oracle,
    vaults,
    myVaults,
    nowMs,
    loading,
    busyAction,
    pendingUtxoKeys,
    notification,
    clearNotification,
    refreshChainData,
    runProtectedTx,
  } = useSubscriptions();

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        providerAddress={env.config?.providerAddress}
        loading={loading}
        onRefresh={refreshChainData}
      />

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6">
        {/* Missing Preprod Configuration Guide */}
        {!env.configured && (
          <div className="mb-6 rounded-2xl border border-sky-500/30 bg-sky-950/25 p-5 text-sm text-sky-100">
            <div className="flex items-start gap-3">
              <Terminal className="mt-0.5 h-5 w-5 shrink-0 text-sky-400" />
              <div>
                <h3 className="font-bold text-white">
                  Chưa cấu hình biến môi trường Preprod (`frontend/.env.local`)
                </h3>
                <p className="mt-1 text-xs text-sky-200/80">
                  Thiếu các biến:{" "}
                  <code className="rounded bg-black/40 px-1.5 py-0.5 font-mono text-amber-300">
                    {env.missingVars.join(", ")}
                  </code>
                  . Hãy chạy{" "}
                  <code className="rounded bg-black/40 px-1.5 py-0.5 font-mono text-emerald-300">
                    npm run setup:protocol
                  </code>{" "}
                  và dán cấu hình vào <code className="font-mono">frontend/.env.local</code>, sau đó khởi động lại <code className="font-mono">npm run dev</code>.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Transaction Toast / Notification Banner */}
        {notification && (
          <div
            className={`mb-6 flex items-start justify-between gap-3 rounded-2xl border p-4 shadow-lg ${
              notification.type === "success"
                ? "border-emerald-500/40 bg-emerald-950/35 text-emerald-100"
                : notification.type === "error"
                ? "border-rose-500/40 bg-rose-950/35 text-rose-100"
                : "border-sky-500/40 bg-sky-950/35 text-sky-100"
            }`}
          >
            <div className="flex items-start gap-3">
              {notification.type === "success" ? (
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
              ) : notification.type === "error" ? (
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
              ) : (
                <Info className="mt-0.5 h-5 w-5 shrink-0 animate-pulse text-sky-400" />
              )}
              <div>
                <div className="text-sm font-bold">{notification.title}</div>
                <p className="mt-0.5 text-xs opacity-90">{notification.message}</p>
                {notification.txHash && (
                  <a
                    href={preprodExplorerTxUrl(notification.txHash)}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-black/30 px-2.5 py-1 font-mono text-xs font-semibold text-sky-300 hover:underline"
                  >
                    <span>CardanoScan: {notification.txHash.slice(0, 18)}...</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={clearNotification}
              className="rounded-lg p-1 opacity-70 hover:bg-white/10 hover:opacity-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Active Portal View */}
        {activeTab === "subscriber" ? (
          <SubscriberPortal
            provider={env.provider}
            config={env.config}
            oracle={oracle}
            allVaults={vaults}
            myVaults={myVaults}
            nowMs={nowMs}
            busyAction={busyAction}
            pendingUtxoKeys={pendingUtxoKeys}
            runProtectedTx={runProtectedTx}
          />
        ) : (
          <ProviderDashboard
            provider={env.provider}
            config={env.config}
            vaults={vaults}
            nowMs={nowMs}
            busyAction={busyAction}
            pendingUtxoKeys={pendingUtxoKeys}
            runProtectedTx={runProtectedTx}
          />
        )}
      </main>

      <footer className="border-t border-slate-800/70 py-5 text-center text-xs text-slate-500">
        Web3 Subscription Vault • Aiken Plutus V3 + CIP-68 Dynamic NFT + Withdraw-Zero Batch Collect • Cardano Preprod Testnet
      </footer>
    </div>
  );
}
