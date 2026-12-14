"use client";

import { useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Users,
  Wallet,
} from "lucide-react";
import { formatAda } from "@subvault/offchain";
import { useWallet } from "@/context/WalletContext";

interface NavbarProps {
  activeTab: "subscriber" | "provider";
  onTabChange: (tab: "subscriber" | "provider") => void;
  providerAddress?: string;
  loading: boolean;
  onRefresh: () => void;
}

export function Navbar({
  activeTab,
  onTabChange,
  providerAddress,
  loading,
  onRefresh,
}: NavbarProps) {
  const {
    connected,
    connecting,
    address,
    lovelace,
    networkError,
    availableWallets,
    connect,
    disconnect,
  } = useWallet();
  const [menuOpen, setMenuOpen] = useState(false);

  const isProvider =
    connected &&
    providerAddress &&
    address.toLowerCase() === providerAddress.toLowerCase();

  const shortAddr = address ? `${address.slice(0, 12)}...${address.slice(-6)}` : "";

  return (
    <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-[#070b14]/85 backdrop-blur-xl">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
        {/* Brand */}
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500 via-indigo-500 to-purple-600 shadow-lg shadow-sky-500/20">
            <Sparkles className="h-5 w-5 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold tracking-tight text-white">
                SubVault
              </h1>
              <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-sky-300">
                Preprod • CIP-68
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Web3 Subscription Vault &amp; Withdraw-Zero Protocol
            </p>
          </div>
        </div>

        {/* Navigation Tabs */}
        <nav className="flex items-center rounded-xl border border-slate-800 bg-slate-900/80 p-1">
          <button
            type="button"
            onClick={() => onTabChange("subscriber")}
            className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
              activeTab === "subscriber"
                ? "bg-sky-500/15 text-sky-300 shadow-inner ring-1 ring-sky-500/30"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Users className="h-4 w-4" />
            <span>Cổng Khách hàng</span>
          </button>
          <button
            type="button"
            onClick={() => onTabChange("provider")}
            className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
              activeTab === "provider"
                ? "bg-purple-500/15 text-purple-300 shadow-inner ring-1 ring-purple-500/30"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <ShieldCheck className="h-4 w-4" />
            <span>Nhà cung cấp</span>
            {isProvider && (
              <span className="h-2 w-2 rounded-full bg-emerald-400" title="Ví Provider đang kết nối" />
            )}
          </button>
        </nav>

        {/* Actions & CIP-30 Wallet */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            title="Làm mới dữ liệu on-chain"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-800 bg-slate-900/70 text-slate-300 transition hover:border-slate-700 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </button>

          {!connected ? (
            <div className="relative">
              <button
                type="button"
                disabled={connecting}
                onClick={() => setMenuOpen((o) => !o)}
                className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-sky-500/20 transition hover:brightness-110 disabled:opacity-60"
              >
                <Wallet className="h-4 w-4" />
                <span>{connecting ? "Đang kết nối..." : "Kết nối ví CIP-30"}</span>
                <ChevronDown className="h-4 w-4" />
              </button>

              {menuOpen && (
                <div className="absolute right-0 mt-2 w-64 rounded-2xl border border-slate-800 bg-[#0e1526] p-2 shadow-2xl">
                  <div className="px-3 py-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Chọn ví Cardano Preprod
                  </div>
                  {availableWallets.length === 0 ? (
                    <div className="px-3 py-3 text-xs text-slate-400">
                      Không phát hiện ví CIP-30. Hãy cài đặt Eternl, Lace, Nami hoặc Vespr.
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {availableWallets.map((w) => (
                        <button
                          key={w.id}
                          type="button"
                          onClick={async () => {
                            setMenuOpen(false);
                            await connect(w.id);
                          }}
                          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-slate-200 transition hover:bg-slate-800/80"
                        >
                          {w.icon && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={w.icon} alt={w.name} className="h-5 w-5 rounded" />
                          )}
                          <span className="capitalize">{w.name}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-1.5">
              <div className="text-right">
                <div className="flex items-center justify-end gap-1.5">
                  {isProvider && (
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                      PROVIDER
                    </span>
                  )}
                  <span className="text-xs font-bold text-white">
                    {formatAda(lovelace)} tADA
                  </span>
                </div>
                <div className="font-mono text-[11px] text-slate-400">{shortAddr}</div>
              </div>
              <button
                type="button"
                onClick={disconnect}
                title="Ngắt kết nối ví"
                className="ml-1 rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-rose-400"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Wrong Network Warning */}
      {networkError && (
        <div className="border-t border-amber-500/30 bg-amber-500/10 px-4 py-2 text-center text-xs font-medium text-amber-200">
          <AlertTriangle className="mr-1.5 inline h-3.5 w-3.5" />
          {networkError}
        </div>
      )}
    </header>
  );
}
