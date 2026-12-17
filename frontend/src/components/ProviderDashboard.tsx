"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Layers,
  Loader2,
  ShieldAlert,
  Zap,
} from "lucide-react";
import { deserializeAddress, type BlockfrostProvider } from "@meshsdk/core";
import {
  batchCollectTx,
  formatAda,
  formatCountdown,
  singleChargeTx,
  type ProtocolConfig,
  type SubscriptionVault,
  type VaultStatus,
} from "@subvault/offchain";
import { useWallet } from "@/context/WalletContext";
import { createPreprodTxBuilder, getPreprodNowMs } from "@/lib/provider";

interface ProviderDashboardProps {
  provider: BlockfrostProvider | null;
  config: ProtocolConfig | null;
  vaults: SubscriptionVault[];
  nowMs: number;
  busyAction: string | null;
  pendingUtxoKeys: Set<string>;
  runProtectedTx: (
    actionKey: string,
    actionLabel: string,
    executor: () => Promise<{ txHash: string; detail?: string; spentUtxoKeys?: string[] }>
  ) => Promise<boolean>;
}

type FilterType = "ALL" | VaultStatus;

export function ProviderDashboard({
  provider,
  config,
  vaults,
  nowMs,
  busyAction,
  pendingUtxoKeys,
  runProtectedTx,
}: ProviderDashboardProps) {
  const { wallet, connected, address, networkError } = useWallet();
  const [filter, setFilter] = useState<FilterType>("ALL");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  const isProviderWallet = useMemo(() => {
    if (!connected || !config || !address) return false;
    if (address.toLowerCase() === config.providerAddress.toLowerCase()) return true;
    try {
      return deserializeAddress(address).pubKeyHash === config.providerPubKeyHash;
    } catch {
      return false;
    }
  }, [connected, config, address]);

  const canCharge = Boolean(
    isProviderWallet && wallet && provider && config && !networkError
  );

  const stats = useMemo(() => {
    const active = vaults.filter((v) => v.status === "ACTIVE");
    const dueReady = vaults.filter((v) => v.status === "DUE_READY");
    const dueLow = vaults.filter((v) => v.status === "DUE_LOW_BALANCE");
    const collectibleLovelace = dueReady.reduce((sum, v) => sum + v.nextCycleFee, 0n);
    return { active, dueReady, dueLow, collectibleLovelace };
  }, [vaults]);

  // Ensure selected IDs only ever include currently DUE_READY and non-pending vaults
  const selectableReadyVaults = useMemo(
    () =>
      stats.dueReady.filter(
        (v) => !pendingUtxoKeys.has(`${v.utxo.input.txHash}#${v.utxo.input.outputIndex}`)
      ),
    [stats.dueReady, pendingUtxoKeys]
  );

  const validSelectedVaults = useMemo(() => {
    const readyMap = new Map(selectableReadyVaults.map((v) => [v.memberId, v]));
    return selectedIds
      .map((id) => readyMap.get(id))
      .filter((v): v is SubscriptionVault => Boolean(v));
  }, [selectedIds, selectableReadyVaults]);

  const selectedRevenue = useMemo(
    () => validSelectedVaults.reduce((sum, v) => sum + v.nextCycleFee, 0n),
    [validSelectedVaults]
  );

  const filteredVaults = useMemo(() => {
    if (filter === "ALL") return vaults;
    return vaults.filter((v) => v.status === filter);
  }, [vaults, filter]);

  const toggleSelect = (memberId: number) => {
    setSelectedIds((prev) =>
      prev.includes(memberId) ? prev.filter((id) => id !== memberId) : [...prev, memberId]
    );
  };

  const selectAllReady = () => {
    setSelectedIds(selectableReadyVaults.map((v) => v.memberId));
  };

  const selectExactlyThree = () => {
    setSelectedIds(selectableReadyVaults.slice(0, 3).map((v) => v.memberId));
  };

  const handleSingleCharge = async (vault: SubscriptionVault) => {
    if (!canCharge || !wallet || !provider || !config) return;
    const utxoKey = `${vault.utxo.input.txHash}#${vault.utxo.input.outputIndex}`;
    await runProtectedTx(
      `charge-${vault.memberId}`,
      `Thu phí đơn Member #${vault.memberId}`,
      async () => {
        const tb = createPreprodTxBuilder(provider);
        const chainNow = await getPreprodNowMs(provider);
        const { unsignedTx, feeCharged, newCycles } = await singleChargeTx(
          tb,
          wallet,
          config,
          vault,
          chainNow
        );
        const signed = await wallet.signTx(unsignedTx);
        const txHash = await wallet.submitTx(signed);
        return {
          txHash,
          spentUtxoKeys: [utxoKey],
          detail: `Đã thu ${formatAda(feeCharged, 0)} ADA từ Member #${vault.memberId} (Kỳ #${newCycles}) và tự động cập nhật metadata CIP-68.`,
        };
      }
    );
  };

  const handleBatchCollect = async () => {
    if (!canCharge || !wallet || !provider || !config || validSelectedVaults.length === 0) {
      return;
    }
    const targetVaults = [...validSelectedVaults];
    const spentKeys = targetVaults.map(
      (v) => `${v.utxo.input.txHash}#${v.utxo.input.outputIndex}`
    );
    const ok = await runProtectedTx(
      "batch-collect",
      `Batch Collect ${targetVaults.length} gói (Withdraw-Zero)`,
      async () => {
        const tb = createPreprodTxBuilder(provider);
        const chainNow = await getPreprodNowMs(provider);
        const { unsignedTx, totalFeeLovelace, chargedCount } = await batchCollectTx(
          tb,
          wallet,
          config,
          targetVaults,
          chainNow
        );
        const signed = await wallet.signTx(unsignedTx);
        const txHash = await wallet.submitTx(signed);
        return {
          txHash,
          spentUtxoKeys: spentKeys,
          detail: `Đã thu gộp ${chargedCount} gói thuê bao trong 1 giao dịch Withdraw-Zero duy nhất — tổng doanh thu ${formatAda(totalFeeLovelace, 0)} ADA!`,
        };
      }
    );
    if (ok) setSelectedIds([]);
  };

  return (
    <div className="space-y-6">
      {/* Provider Identity Notice */}
      {!isProviderWallet && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
          <div>
            <div className="font-bold">Chế độ xem — Cần ví Nhà cung cấp để thu phí</div>
            <p className="mt-0.5 text-xs text-amber-200/80">
              {connected
                ? "Ví đang kết nối không trùng khớp với địa chỉ Provider đã cấu hình trong hợp đồng. Các nút thu phí đã được khóa để tránh lỗi chữ ký on-chain."
                : "Hãy kết nối ví Nhà cung cấp (Provider) trên Cardano Preprod để thực hiện thu phí đơn lẻ hoặc Batch Collect."}
            </p>
          </div>
        </div>
      )}

      {/* KPI Metrics */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-800 bg-[#0e1526]/90 p-5">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Còn hạn
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-extrabold text-sky-300">
              {stats.active.length}
            </span>
            <Clock className="h-5 w-5 text-sky-400/70" />
          </div>
        </div>

        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-5">
          <div className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
            Đến hạn (Đủ số dư)
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-extrabold text-emerald-300">
              {stats.dueReady.length}
            </span>
            <CheckCircle2 className="h-5 w-5 text-emerald-400" />
          </div>
          <div className="mt-1 text-xs text-emerald-200/75">
            Sẵn sàng thu: <strong>{formatAda(stats.collectibleLovelace, 0)} ADA</strong>
          </div>
        </div>

        <div className="rounded-2xl border border-rose-500/30 bg-rose-950/20 p-5">
          <div className="text-xs font-semibold uppercase tracking-wider text-rose-300">
            Đến hạn (Thiếu số dư)
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-extrabold text-rose-300">
              {stats.dueLow.length}
            </span>
            <AlertTriangle className="h-5 w-5 text-rose-400" />
          </div>
          <div className="mt-1 text-xs text-rose-200/75">
            Không đủ phí + 2 ADA min-UTxO
          </div>
        </div>

        <div className="rounded-2xl border border-purple-500/30 bg-purple-950/20 p-5">
          <div className="text-xs font-semibold uppercase tracking-wider text-purple-300">
            Tổng gói trên chuỗi
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-extrabold text-white">{vaults.length}</span>
            <Layers className="h-5 w-5 text-purple-400" />
          </div>
          <div className="mt-1 text-xs text-purple-200/75">
            Hỗ trợ Batch Collect Withdraw-Zero
          </div>
        </div>
      </div>

      {/* Batch Collect Control Bar */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-purple-500/30 bg-gradient-to-r from-purple-950/40 via-[#11182c] to-indigo-950/40 p-5 shadow-lg">
        <div>
          <div className="flex items-center gap-2">
            <Zap className="h-5 w-5 text-purple-400" />
            <h2 className="text-base font-bold text-white">
              Thu phí hàng loạt — Batch Collect (Withdraw-Zero Trick)
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-300">
            Gộp nhiều gói <em>Đến hạn (Đủ số dư)</em> thuộc nhiều hạng thẻ khác nhau vào{" "}
            <strong>1 giao dịch Plutus V3 duy nhất</strong>, chống tuyệt đối Double Satisfaction và tiết kiệm &gt;57% Tx Fee.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={stats.dueReady.length === 0}
            onClick={selectAllReady}
            className="rounded-xl border border-slate-700 bg-slate-900/80 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:border-slate-600 disabled:opacity-40"
          >
            Chọn tất cả đủ điều kiện ({stats.dueReady.length})
          </button>

          {stats.dueReady.length >= 3 && (
            <button
              type="button"
              onClick={selectExactlyThree}
              className="rounded-xl border border-purple-400/40 bg-purple-500/15 px-3 py-2 text-xs font-semibold text-purple-200 transition hover:bg-purple-500/25"
            >
              Chọn đúng 3 gói
            </button>
          )}

          {validSelectedVaults.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="rounded-xl border border-slate-800 px-2.5 py-2 text-xs text-slate-400 hover:text-white"
            >
              Bỏ chọn
            </button>
          )}

          <button
            type="button"
            disabled={!canCharge || validSelectedVaults.length === 0 || busyAction !== null}
            onClick={handleBatchCollect}
            className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-purple-500 to-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow-lg shadow-purple-500/25 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Zap className="h-4 w-4" />
            <span>
              {busyAction === "batch-collect"
                ? "Đang thu phí hàng loạt..."
                : `Batch Collect (${validSelectedVaults.length} gói • ${formatAda(selectedRevenue, 0)} ADA)`}
            </span>
          </button>
        </div>
      </section>

      {/* Filter Bar & Table */}
      <section className="overflow-hidden rounded-2xl border border-slate-800 bg-[#0e1526]/90 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-4">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: "ALL", label: `Tất cả (${vaults.length})` },
                { id: "DUE_READY", label: `Đến hạn - Đủ số dư (${stats.dueReady.length})` },
                { id: "ACTIVE", label: `Còn hạn (${stats.active.length})` },
                { id: "DUE_LOW_BALANCE", label: `Đến hạn - Thiếu số dư (${stats.dueLow.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                  filter === tab.id
                    ? "bg-sky-500/20 text-sky-200 ring-1 ring-sky-500/40"
                    : "bg-slate-900/70 text-slate-400 hover:text-slate-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="border-b border-slate-800 bg-slate-950/60 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-4 py-3 w-10">Batch</th>
                <th className="px-4 py-3">Thẻ hội viên</th>
                <th className="px-4 py-3">Hạng &amp; Số kỳ</th>
                <th className="px-4 py-3">Số dư Vault</th>
                <th className="px-4 py-3">Phí kỳ tới</th>
                <th className="px-4 py-3">Trạng thái &amp; Đếm ngược</th>
                <th className="px-4 py-3 text-right">Hành động</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filteredVaults.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-400">
                    Không có gói thuê bao nào trong nhóm này.
                  </td>
                </tr>
              ) : (
                filteredVaults.map((v) => {
                  const utxoKey = `${v.utxo.input.txHash}#${v.utxo.input.outputIndex}`;
                  const isPending = pendingUtxoKeys.has(utxoKey);
                  const isReady = v.status === "DUE_READY" && !isPending;
                  const isSelected = validSelectedVaults.some((s) => s.memberId === v.memberId);
                  const remainingMs = v.nextDue - nowMs;

                  return (
                    <tr
                      key={v.memberId}
                      className={`transition hover:bg-slate-900/50 ${
                        isSelected ? "bg-purple-500/10" : ""
                      }`}
                    >
                      <td className="px-4 py-3.5">
                        <input
                          type="checkbox"
                          disabled={!isReady}
                          checked={isSelected}
                          onChange={() => toggleSelect(v.memberId)}
                          className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-purple-500 disabled:opacity-30"
                        />
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-bold text-white">Member #{v.memberId}</div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {v.utxo.input.txHash.slice(0, 10)}...#{v.utxo.input.outputIndex}
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-flex items-center rounded-lg px-2 py-0.5 text-xs font-bold ${
                            v.currentTier.name === "Gold"
                              ? "bg-yellow-400/15 text-yellow-300"
                              : v.currentTier.name === "Silver"
                              ? "bg-sky-400/15 text-sky-200"
                              : "bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          {v.currentTier.name} (-{v.currentTier.discountLabel})
                        </span>
                        <div className="mt-1 text-xs text-slate-400">
                          Đã thu: {v.paidCycles} kỳ
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-mono font-bold text-white">
                          {formatAda(v.lovelace)} ADA
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Tối thiểu: {formatAda(v.minRequiredLovelace, 0)} ADA (gồm 2 ADA min-UTxO)
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-mono font-bold text-emerald-300">
                          {formatAda(v.nextCycleFee, 0)} ADA
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Kỳ #{v.nextCycleNumber} ({v.nextCycleTier.name})
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        {v.status === "ACTIVE" && (
                          <div>
                            <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2.5 py-0.5 text-xs font-semibold text-sky-300">
                              <Clock className="h-3 w-3" /> Còn hạn
                            </span>
                            <div className="mt-1 font-mono text-xs text-slate-300">
                              Còn {formatCountdown(remainingMs)}
                            </div>
                          </div>
                        )}
                        {v.status === "DUE_READY" && (
                          <div>
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" /> Đến hạn (Đủ số dư)
                            </span>
                            <div className="mt-1 text-[11px] text-emerald-200/70">
                              Quá hạn {Math.max(0, Math.floor(-remainingMs / 60_000))} phút
                            </div>
                          </div>
                        )}
                        {v.status === "DUE_LOW_BALANCE" && (
                          <div>
                            <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2.5 py-0.5 text-xs font-semibold text-rose-300">
                              <AlertTriangle className="h-3 w-3" /> Đến hạn (Thiếu số dư)
                            </span>
                            <div className="mt-1 text-[11px] text-rose-300/80">
                              Thiếu {formatAda(v.minRequiredLovelace - v.lovelace)} ADA
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        {isPending ? (
                          <span className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/35 bg-sky-500/15 px-3 py-2 text-xs font-semibold text-sky-200">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>Đang xác nhận...</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={!canCharge || !isReady || busyAction !== null}
                            onClick={() => handleSingleCharge(v)}
                            className="rounded-xl bg-emerald-500/20 px-3.5 py-2 text-xs font-bold text-emerald-200 ring-1 ring-emerald-500/35 transition hover:bg-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {busyAction === `charge-${v.memberId}`
                              ? "Đang thu..."
                              : "Thu phí đơn"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
