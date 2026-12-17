"use client";

import { useState } from "react";
import {
  Award,
  CreditCard,
  Search,
  Sparkles,
  Wallet,
} from "lucide-react";
import {
  MIN_VAULT_LOVELACE,
  cancelTx,
  fetchVaultByMemberId,
  formatAda,
  subscribeTx,
  topUpTx,
  type OracleState,
  type ProtocolConfig,
  type SubscriptionVault,
} from "@subvault/offchain";
import type { BlockfrostProvider } from "@meshsdk/core";
import { useWallet } from "@/context/WalletContext";
import { createPreprodTxBuilder, getPreprodNowMs } from "@/lib/provider";
import { MembershipCard } from "./MembershipCard";

interface SubscriberPortalProps {
  provider: BlockfrostProvider | null;
  config: ProtocolConfig | null;
  oracle: OracleState | null;
  allVaults: SubscriptionVault[];
  myVaults: SubscriptionVault[];
  nowMs: number;
  busyAction: string | null;
  pendingUtxoKeys: Set<string>;
  runProtectedTx: (
    actionKey: string,
    actionLabel: string,
    executor: () => Promise<{ txHash: string; detail?: string; spentUtxoKeys?: string[] }>
  ) => Promise<boolean>;
}

export function SubscriberPortal({
  provider,
  config,
  oracle,
  allVaults,
  myVaults,
  nowMs,
  busyAction,
  pendingUtxoKeys,
  runProtectedTx,
}: SubscriberPortalProps) {
  const { wallet, connected, networkError } = useWallet();
  const [prepaidAda, setPrepaidAda] = useState("30");
  const [searchIdInput, setSearchIdInput] = useState("");
  const [searchedFallbackVault, setSearchedFallbackVault] =
    useState<SubscriptionVault | null>(null);
  const [searchedMemberId, setSearchedMemberId] = useState<number | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  // Always keep searched Vault live-synced with `allVaults` so TopUp never reuses a stale UTxO
  const searchedVault =
    searchedMemberId !== null
      ? allVaults.find((v) => v.memberId === searchedMemberId) ?? searchedFallbackVault
      : null;

  const canTransact = Boolean(connected && wallet && provider && config && !networkError);
  const parsedPrepaid = Number(prepaidAda);
  const prepaidLovelace =
    Number.isFinite(parsedPrepaid) && parsedPrepaid > 0
      ? BigInt(Math.round(parsedPrepaid * 1_000_000))
      : 0n;
  const totalSubscribeLovelace =
    (config?.baseFeeLovelace ?? 10_000_000n) + prepaidLovelace;

  const handleSubscribe = async () => {
    if (!canTransact || !wallet || !provider || !config || !oracle) return;
    if (prepaidLovelace < MIN_VAULT_LOVELACE) return;

    await runProtectedTx("subscribe", `Đăng ký Member #${oracle.nextMemberId}`, async () => {
      const [tb, chainNow] = [
        createPreprodTxBuilder(provider),
        await getPreprodNowMs(provider),
      ];
      const { unsignedTx, memberId } = await subscribeTx(
        tb,
        wallet,
        config,
        oracle,
        prepaidLovelace,
        chainNow
      );
      const signed = await wallet.signTx(unsignedTx);
      const txHash = await wallet.submitTx(signed);
      return {
        txHash,
        detail: `Đã đúc cặp thẻ CIP-68 Member #${memberId} (Bronze), thanh toán 10 ADA Kỳ 1 và nạp ${parsedPrepaid} ADA vào Vault.`,
      };
    });
  };

  const handleTopUp = async (vault: SubscriptionVault, addedAda: number) => {
    if (!canTransact || !wallet || !provider || !config) return;
    const addedLovelace = BigInt(Math.round(addedAda * 1_000_000));
    const utxoKey = `${vault.utxo.input.txHash}#${vault.utxo.input.outputIndex}`;

    await runProtectedTx(
      `topup-${vault.memberId}`,
      `Nạp +${addedAda} ADA vào Member #${vault.memberId}`,
      async () => {
        const tb = createPreprodTxBuilder(provider);
        const unsigned = await topUpTx(tb, wallet, config, vault, addedLovelace);
        const signed = await wallet.signTx(unsigned);
        const txHash = await wallet.submitTx(signed);
        return {
          txHash,
          spentUtxoKeys: [utxoKey],
          detail: `Đã nạp thêm ${addedAda} ADA vào Vault Member #${vault.memberId} và bảo toàn nguyên vẹn thẻ CIP-68 (100).`,
        };
      }
    );
  };

  const handleCancel = async (vault: SubscriptionVault) => {
    if (!canTransact || !wallet || !provider || !config) return;
    const utxoKey = `${vault.utxo.input.txHash}#${vault.utxo.input.outputIndex}`;

    await runProtectedTx(
      `cancel-${vault.memberId}`,
      `Hủy gói Member #${vault.memberId}`,
      async () => {
        const tb = createPreprodTxBuilder(provider);
        const unsigned = await cancelTx(tb, wallet, config, vault);
        const signed = await wallet.signTx(unsigned);
        const txHash = await wallet.submitTx(signed);
        return {
          txHash,
          spentUtxoKeys: [utxoKey],
          detail: `Đã đốt cặp thẻ CIP-68 (100 & 222) của Member #${vault.memberId} và hoàn ${formatAda(vault.lovelace)} ADA về ví của bạn.`,
        };
      }
    );
  };

  const handleSearchVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!provider || !config) return;
    const id = Number(searchIdInput.trim());
    if (!Number.isInteger(id) || id < 1) {
      setSearchError("Vui lòng nhập số thứ tự thẻ hợp lệ (ví dụ: 1, 2, 3...).");
      setSearchedMemberId(null);
      setSearchedFallbackVault(null);
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const found = await fetchVaultByMemberId(provider, config, id, Date.now());
      if (!found) {
        setSearchError(`Không tìm thấy Vault đang hoạt động cho Member #${id}.`);
        setSearchedMemberId(null);
        setSearchedFallbackVault(null);
      } else {
        setSearchedMemberId(found.memberId);
        setSearchedFallbackVault(found);
      }
    } catch {
      setSearchError("Lỗi truy vấn Preprod Provider. Vui lòng thử lại.");
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Row 1: Subscribe Form + Tier Discount Schedule */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Subscribe Card */}
        <section className="rounded-2xl border border-slate-800/90 bg-[#0e1526]/90 p-6 shadow-xl lg:col-span-7">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-bold text-white">
                <CreditCard className="h-5 w-5 text-sky-400" />
                <span>Đăng ký gói thuê bao mới</span>
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                Đúc cặp thẻ CIP-68 (100 &amp; 222) số thứ tự tăng dần tự động từ Oracle on-chain.
              </p>
            </div>
            {oracle && (
              <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-right">
                <div className="text-[10px] uppercase tracking-wider text-sky-300">
                  Thẻ tiếp theo
                </div>
                <div className="font-mono text-sm font-bold text-white">
                  Member #{oracle.nextMemberId}
                </div>
              </div>
            )}
          </div>

          <div className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300">
                Ngân sách trả trước nạp vào Vault (tối thiểu 2 ADA)
              </label>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <div className="flex flex-1 items-center rounded-xl border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 focus-within:border-sky-500">
                  <input
                    type="number"
                    min="2"
                    step="1"
                    value={prepaidAda}
                    onChange={(e) => setPrepaidAda(e.target.value)}
                    className="w-full bg-transparent text-base font-bold text-white outline-none"
                    placeholder="30"
                  />
                  <span className="text-xs font-semibold text-slate-400">tADA</span>
                </div>
                {[12, 30, 50].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setPrepaidAda(String(preset))}
                    className={`rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                      prepaidAda === String(preset)
                        ? "border-sky-500 bg-sky-500/20 text-sky-200"
                        : "border-slate-800 bg-slate-900/70 text-slate-300 hover:border-slate-700"
                    }`}
                  >
                    {preset} ADA
                  </button>
                ))}
              </div>
            </div>

            {/* Cost Breakdown */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-sm">
              <div className="flex justify-between text-slate-300">
                <span>Phí Kỳ 1 (chuyển ngay về Nhà cung cấp)</span>
                <span className="font-mono font-semibold text-white">10.00 ADA</span>
              </div>
              <div className="mt-1.5 flex justify-between text-slate-300">
                <span>Ngân sách trả trước khóa trong Vault</span>
                <span className="font-mono font-semibold text-sky-300">
                  {formatAda(prepaidLovelace)} ADA
                </span>
              </div>
              <div className="mt-1.5 flex justify-between text-slate-400 text-xs">
                <span>Min-UTxO đi kèm thẻ User NFT (222) trong ví bạn</span>
                <span className="font-mono">2.00 ADA (thuộc ví bạn)</span>
              </div>
              <div className="mt-3 flex justify-between border-t border-slate-800 pt-2.5 font-bold text-white">
                <span>Tổng chi đăng ký (+ phí mạng)</span>
                <span className="font-mono text-base text-emerald-300">
                  {formatAda(totalSubscribeLovelace)} ADA
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={
                !canTransact ||
                !oracle ||
                busyAction !== null ||
                prepaidLovelace < MIN_VAULT_LOVELACE
              }
              onClick={handleSubscribe}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 via-indigo-500 to-purple-600 px-5 py-3.5 text-sm font-bold text-white shadow-lg shadow-indigo-500/25 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Sparkles className="h-4 w-4" />
              <span>
                {!connected
                  ? "Kết nối ví Preprod để đăng ký"
                  : !oracle
                  ? "Oracle chưa được khởi tạo trên Preprod"
                  : busyAction === "subscribe"
                  ? "Đang gửi giao dịch Subscribe..."
                  : `Đăng ký ngay & Đúc Member #${oracle.nextMemberId}`}
              </span>
            </button>
          </div>
        </section>

        {/* Tier Table */}
        <section className="rounded-2xl border border-slate-800/90 bg-[#0e1526]/90 p-6 shadow-xl lg:col-span-5">
          <h2 className="flex items-center gap-2 text-lg font-bold text-white">
            <Award className="h-5 w-5 text-yellow-400" />
            <span>Hạng Thẻ Động CIP-68</span>
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Chu kỳ 10 phút • Phí gốc 10 ADA. Metadata thẻ tự động nâng hạng on-chain sau mỗi lần thu phí.
          </p>

          <div className="mt-5 space-y-3">
            {[
              {
                name: "Bronze (Đồng)",
                cycles: "Kỳ 1 → Kỳ 2",
                discount: "0%",
                fee: "10 ADA / kỳ",
                badge: "border-amber-600/40 bg-amber-500/10 text-amber-300",
              },
              {
                name: "Silver (Bạc)",
                cycles: "Kỳ 3 → Kỳ 5",
                discount: "Giảm 10%",
                fee: "9 ADA / kỳ",
                badge: "border-sky-400/40 bg-sky-400/10 text-sky-200",
              },
              {
                name: "Gold (Vàng)",
                cycles: "Từ Kỳ 6 trở đi",
                discount: "Giảm 20%",
                fee: "8 ADA / kỳ",
                badge: "border-yellow-400/40 bg-yellow-400/15 text-yellow-200",
              },
            ].map((tier) => (
              <div
                key={tier.name}
                className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3"
              >
                <div>
                  <div className="font-bold text-white">{tier.name}</div>
                  <div className="text-xs text-slate-400">{tier.cycles}</div>
                </div>
                <div className="text-right">
                  <span
                    className={`inline-block rounded-lg border px-2 py-0.5 text-[11px] font-bold ${tier.badge}`}
                  >
                    {tier.discount}
                  </span>
                  <div className="mt-1 font-mono text-xs font-semibold text-slate-200">
                    {tier.fee}
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-4 rounded-xl border border-slate-800/80 bg-slate-900/50 p-3 text-xs text-slate-400">
            💡 <strong className="text-slate-200">Quyền kiểm soát 100%:</strong> Bạn có thể nạp thêm ADA hoặc đốt thẻ (100+222) để hủy gói và rút toàn bộ số dư còn lại bất kỳ lúc nào.
          </div>
        </section>
      </div>

      {/* Row 2: Connected Wallet's CIP-68 Membership Cards */}
      <section>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold text-white">
            Thẻ Hội Viên CIP-68 của bạn ({myVaults.length})
          </h2>
        </div>

        {!connected ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-950/40 p-10 text-center">
            <Wallet className="mx-auto h-8 w-8 text-slate-500" />
            <p className="mt-3 text-sm font-medium text-slate-300">
              Kết nối ví CIP-30 (Preprod) để xem các thẻ hội viên CIP-68 (222) trong ví của bạn.
            </p>
          </div>
        ) : myVaults.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-950/40 p-10 text-center">
            <Sparkles className="mx-auto h-8 w-8 text-slate-500" />
            <p className="mt-3 text-sm font-medium text-slate-300">
              Ví của bạn chưa sở hữu thẻ hội viên nào. Hãy đăng ký gói mới ở phía trên!
            </p>
          </div>
        ) : (
          <div className="grid gap-5 lg:grid-cols-2">
            {myVaults.map((vault) => {
              const utxoKey = `${vault.utxo.input.txHash}#${vault.utxo.input.outputIndex}`;
              return (
                <MembershipCard
                  key={vault.memberId}
                  vault={vault}
                  nowMs={nowMs}
                  isOwner={true}
                  busyAction={busyAction}
                  isPending={pendingUtxoKeys.has(utxoKey)}
                  onTopUp={handleTopUp}
                  onCancel={handleCancel}
                />
              );
            })}
          </div>
        )}
      </section>

      {/* Row 3: Search Vault by Member # to TopUp for Others */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#0e1526]/90 p-6 shadow-xl">
        <h2 className="flex items-center gap-2 text-lg font-bold text-white">
          <Search className="h-5 w-5 text-emerald-400" />
          <span>Tìm Vault theo Số thứ tự &amp; Nạp hộ (TopUp bất kỳ)</span>
        </h2>
        <p className="mt-1 text-xs text-slate-400">
          Nhập số thẻ (ví dụ: 1, 2, 3...) để tra cứu trạng thái Vault trên chuỗi và nạp thêm ADA hộ người khác mà không cần nắm giữ thẻ (222).
        </p>

        <form onSubmit={handleSearchVault} className="mt-4 flex flex-wrap gap-2.5">
          <div className="flex items-center rounded-xl border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 focus-within:border-emerald-500">
            <span className="mr-1.5 font-mono text-sm text-slate-400">Member #</span>
            <input
              type="number"
              min="1"
              step="1"
              value={searchIdInput}
              onChange={(e) => setSearchIdInput(e.target.value)}
              placeholder="1"
              className="w-28 bg-transparent font-mono text-sm font-bold text-white outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={searching || !provider || !config}
            className="rounded-xl bg-emerald-500/20 px-5 py-2.5 text-sm font-semibold text-emerald-200 ring-1 ring-emerald-500/30 transition hover:bg-emerald-500/30 disabled:opacity-50"
          >
            {searching ? "Đang tra cứu..." : "Tìm Vault"}
          </button>
        </form>

        {searchError && (
          <p className="mt-3 text-xs font-medium text-rose-300">{searchError}</p>
        )}

        {searchedVault && (
          <div className="mt-5 max-w-2xl">
            <MembershipCard
              vault={searchedVault}
              nowMs={nowMs}
              isOwner={myVaults.some((v) => v.memberId === searchedVault.memberId)}
              busyAction={busyAction}
              isPending={pendingUtxoKeys.has(
                `${searchedVault.utxo.input.txHash}#${searchedVault.utxo.input.outputIndex}`
              )}
              onTopUp={handleTopUp}
              onCancel={
                myVaults.some((v) => v.memberId === searchedVault.memberId)
                  ? handleCancel
                  : undefined
              }
            />
          </div>
        )}
      </section>
    </div>
  );
}
