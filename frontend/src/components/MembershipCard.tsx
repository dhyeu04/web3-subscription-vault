"use client";

import { useState } from "react";
import {
  AlertCircle,
  Award,
  ChevronDown,
  ChevronUp,
  Clock,
  Code2,
  Coins,
  Loader2,
  PlusCircle,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  formatAda,
  formatCountdown,
  parseVaultDatum,
  type SubscriptionVault,
} from "@subvault/offchain";

interface MembershipCardProps {
  vault: SubscriptionVault;
  nowMs: number;
  isOwner: boolean;
  busyAction: string | null;
  isPending?: boolean;
  onTopUp: (vault: SubscriptionVault, addedAda: number) => Promise<void>;
  onCancel?: (vault: SubscriptionVault) => Promise<void>;
}

const TIER_STYLES = {
  Bronze: {
    cardBg:
      "from-[#2b1a12] via-[#1c1315] to-[#111624] border-amber-700/40 shadow-amber-900/20",
    badge: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    accent: "text-amber-300",
    bar: "bg-gradient-to-r from-amber-600 to-orange-400",
  },
  Silver: {
    cardBg:
      "from-[#1b2738] via-[#141d2e] to-[#0f1625] border-sky-400/35 shadow-sky-900/25",
    badge: "bg-sky-400/15 text-sky-200 border-sky-400/35",
    accent: "text-sky-300",
    bar: "bg-gradient-to-r from-slate-300 to-sky-400",
  },
  Gold: {
    cardBg:
      "from-[#2e240c] via-[#1f1a10] to-[#101522] border-yellow-400/45 shadow-yellow-500/15",
    badge: "bg-yellow-400/20 text-yellow-200 border-yellow-400/40",
    accent: "text-yellow-300",
    bar: "bg-gradient-to-r from-yellow-400 via-amber-300 to-emerald-300",
  },
} as const;

export function MembershipCard({
  vault,
  nowMs,
  isOwner,
  busyAction,
  isPending = false,
  onTopUp,
  onCancel,
}: MembershipCardProps) {
  const [topUpAda, setTopUpAda] = useState("20");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [showMetadata, setShowMetadata] = useState(false);

  const style = TIER_STYLES[vault.currentTier.name];
  const remainingMs = vault.nextDue - nowMs;
  const isDue = remainingMs <= 0;
  const isLowBalance = vault.lovelace < vault.minRequiredLovelace;
  const isBusy = busyAction !== null || isPending;

  const parsedMeta = showMetadata
    ? (() => {
        try {
          return parseVaultDatum(vault.rawDatumCbor);
        } catch {
          return null;
        }
      })()
    : null;

  // Progress towards next tier (Bronze: 1..2 -> 3, Silver: 3..5 -> 6, Gold: 100%)
  const tierProgressPct =
    vault.currentTier.name === "Gold"
      ? 100
      : vault.currentTier.name === "Silver"
      ? Math.min(100, Math.round((vault.paidCycles / 6) * 100))
      : Math.min(100, Math.round((vault.paidCycles / 3) * 100));

  const parsedTopUp = Number(topUpAda);
  const canTopUp = !isBusy && Number.isFinite(parsedTopUp) && parsedTopUp > 0;

  return (
    <div
      className={`relative overflow-hidden rounded-2xl border bg-gradient-to-br p-5 shadow-xl transition ${style.cardBg}`}
    >
      {/* Top Row: Member # + Tier Badge */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-semibold uppercase tracking-widest text-slate-400">
              CIP-68 Dynamic Card
            </span>
            {isOwner && (
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                Sở hữu (222)
              </span>
            )}
          </div>
          <h3 className="mt-1 text-2xl font-extrabold tracking-tight text-white">
            Member #{vault.memberId}
          </h3>
        </div>

        <div
          className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold ${style.badge}`}
        >
          <Award className="h-4 w-4" />
          <span>{vault.currentTier.name}</span>
          <span className="opacity-75">(-{vault.currentTier.discountLabel})</span>
        </div>
      </div>

      {/* Metrics Grid */}
      <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-white/5 bg-black/25 p-3">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <Sparkles className="h-3.5 w-3.5" />
            <span>Đã thanh toán</span>
          </div>
          <div className="mt-1 text-lg font-bold text-white">
            {vault.paidCycles} <span className="text-xs font-normal text-slate-400">kỳ</span>
          </div>
        </div>

        <div className="rounded-xl border border-white/5 bg-black/25 p-3">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <Coins className="h-3.5 w-3.5" />
            <span>Số dư Vault</span>
          </div>
          <div className="mt-1 text-lg font-bold text-white">
            {formatAda(vault.lovelace)}{" "}
            <span className="text-xs font-normal text-slate-400">ADA</span>
          </div>
          <div className="text-[10px] text-slate-400">
            ~{vault.estimatedCyclesLeft} kỳ kế tiếp
          </div>
        </div>

        <div className="rounded-xl border border-white/5 bg-black/25 p-3">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <Award className="h-3.5 w-3.5" />
            <span>Phí kỳ #{vault.nextCycleNumber}</span>
          </div>
          <div className={`mt-1 text-lg font-bold ${style.accent}`}>
            {formatAda(vault.nextCycleFee, 0)}{" "}
            <span className="text-xs font-normal opacity-80">ADA</span>
          </div>
          <div className="text-[10px] text-slate-400">
            Hạng {vault.nextCycleTier.name} (-{vault.nextCycleTier.discountLabel})
          </div>
        </div>

        <div className="rounded-xl border border-white/5 bg-black/25 p-3">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <Clock className="h-3.5 w-3.5" />
            <span>Hạn thu tiếp</span>
          </div>
          <div
            className={`mt-1 font-mono text-lg font-bold ${
              isDue ? "text-amber-300" : "text-emerald-300"
            }`}
          >
            {formatCountdown(remainingMs)}
          </div>
          <div className="text-[10px] text-slate-400">
            {new Date(vault.nextDue).toLocaleTimeString("vi-VN")}
          </div>
        </div>
      </div>

      {/* Tier Upgrade Progress */}
      <div className="mt-4">
        <div className="flex items-center justify-between text-xs">
          <span className="text-slate-300">
            {vault.currentTier.nextTier
              ? `Còn ${vault.currentTier.cyclesToNextTier} kỳ để lên hạng ${vault.currentTier.nextTier}`
              : "Đã đạt hạng cao nhất Gold (-20% vĩnh viễn)"}
          </span>
          <span className="font-mono text-slate-400">{tierProgressPct}%</span>
        </div>
        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-black/40">
          <div
            className={`h-full rounded-full transition-all duration-500 ${style.bar}`}
            style={{ width: `${tierProgressPct}%` }}
          />
        </div>
      </div>

      {/* Pending Block Confirmation Notice */}
      {isPending && (
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-sky-500/35 bg-sky-500/15 px-3 py-2 text-xs text-sky-200">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-sky-300" />
          <span>
            Giao dịch vừa gửi đang chờ xác nhận block trên Cardano Preprod (~20s). Các nút tạm khóa để tránh bấm đúp UTxO cũ.
          </span>
        </div>
      )}

      {/* Low Balance Warning */}
      {isLowBalance && (
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>
            Số dư chưa đủ cho kỳ tiếp theo + 2 ADA min-UTxO (cần tối thiểu{" "}
            <strong>{formatAda(vault.minRequiredLovelace, 0)} ADA</strong>). Hãy nạp thêm!
          </span>
        </div>
      )}

      {/* Collapsible On-Chain CIP-68 Metadata Inspector */}
      <div className="mt-3">
        <button
          type="button"
          onClick={() => setShowMetadata((s) => !s)}
          className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400 transition hover:text-sky-300"
        >
          <Code2 className="h-3.5 w-3.5" />
          <span>CIP-68 On-Chain Metadata (Ref 100 / User 222)</span>
          {showMetadata ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
        {showMetadata && parsedMeta && (
          <div className="mt-2 rounded-xl border border-white/10 bg-black/40 p-3 font-mono text-[11px] text-slate-300">
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              <div><span className="text-slate-500">name:</span> {parsedMeta.name}</div>
              <div><span className="text-slate-500">tier:</span> {parsedMeta.tier} ({parsedMeta.discount})</div>
              <div><span className="text-slate-500">paid_cycles:</span> {parsedMeta.paidCycles}</div>
              <div><span className="text-slate-500">next_due:</span> {parsedMeta.nextDue}</div>
              <div className="sm:col-span-2 truncate"><span className="text-slate-500">image:</span> {parsedMeta.image}</div>
              <div className="sm:col-span-2 truncate"><span className="text-slate-500">ref(100):</span> {vault.refAssetUnit}</div>
              <div className="sm:col-span-2 truncate"><span className="text-slate-500">user(222):</span> {vault.userAssetUnit}</div>
            </div>
          </div>
        )}
      </div>

      {/* Actions: TopUp & Cancel */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
        {/* TopUp Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-xl border border-white/10 bg-black/30 px-2.5 py-1">
            <input
              type="number"
              min="1"
              step="1"
              value={topUpAda}
              onChange={(e) => setTopUpAda(e.target.value)}
              className="w-16 bg-transparent text-sm font-semibold text-white outline-none"
              aria-label="Số ADA nạp thêm"
            />
            <span className="text-xs font-medium text-slate-400">ADA</span>
          </div>
          <button
            type="button"
            disabled={!canTopUp}
            onClick={() => onTopUp(vault, parsedTopUp)}
            className="flex items-center gap-1.5 rounded-xl bg-sky-500/20 px-3.5 py-2 text-xs font-semibold text-sky-200 ring-1 ring-sky-400/30 transition hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <PlusCircle className="h-3.5 w-3.5" />
            <span>
              {busyAction === `topup-${vault.memberId}` ? "Đang nạp..." : "Nạp thêm (TopUp)"}
            </span>
          </button>
        </div>

        {/* Cancel (Only shown for User NFT 222 Holder) */}
        {isOwner && onCancel && (
          <div>
            {!confirmCancel ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => setConfirmCancel(true)}
                className="flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Hủy gói &amp; Rút ADA</span>
              </button>
            ) : (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={async () => {
                    setConfirmCancel(false);
                    await onCancel(vault);
                  }}
                  className="rounded-xl bg-rose-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-rose-500 disabled:opacity-50"
                >
                  {busyAction === `cancel-${vault.memberId}`
                    ? "Đang đốt NFT..."
                    : "Xác nhận Burn (100+222)"}
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setConfirmCancel(false)}
                  className="rounded-xl border border-slate-700 px-2.5 py-2 text-xs text-slate-300 hover:bg-slate-800"
                >
                  Hủy
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
