"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  extractWalletMemberIds,
  fetchAllVaults,
  fetchOracleState,
  parseFriendlyError,
  type OracleState,
  type SubscriptionVault,
} from "@subvault/offchain";
import { useWallet } from "@/context/WalletContext";
import { getProtocolEnv } from "@/lib/provider";

export interface TxNotification {
  type: "success" | "error" | "info";
  title: string;
  message: string;
  txHash?: string;
}

export function useSubscriptions() {
  const { utxos, connected, refreshWallet } = useWallet();
  const env = useMemo(() => getProtocolEnv(), []);

  const [oracle, setOracle] = useState<OracleState | null>(null);
  const [rawVaults, setRawVaults] = useState<SubscriptionVault[]>([]);
  const [loading, setLoading] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notification, setNotification] = useState<TxNotification | null>(null);

  // Strict ref-based mutex to guarantee double-click protection even within the same React tick
  const txLockRef = useRef(false);

  // Live 1-second clock for countdowns & real-time Active -> Due status reclassification
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const refreshChainData = useCallback(async () => {
    if (!env.configured || !env.provider || !env.config) return;
    setLoading(true);
    try {
      const [oracleState, vaults] = await Promise.all([
        fetchOracleState(env.provider, env.config),
        fetchAllVaults(env.provider, env.config, Date.now()),
      ]);
      setOracle(oracleState);
      setRawVaults(vaults);
    } catch (err) {
      setNotification({
        type: "error",
        title: "Không thể tải dữ liệu Preprod",
        message: parseFriendlyError(err),
      });
    } finally {
      setLoading(false);
    }
  }, [env]);

  useEffect(() => {
    refreshChainData();
    if (!env.configured) return;
    const poll = setInterval(refreshChainData, 20_000);
    return () => clearInterval(poll);
  }, [env.configured, refreshChainData]);

  // Re-evaluate Vault status dynamically every second against `nowMs`
  const vaults = useMemo(() => {
    return rawVaults.map((v) => {
      if (nowMs < v.nextDue) {
        return v.status === "ACTIVE" ? v : { ...v, status: "ACTIVE" as const };
      }
      const nextStatus =
        v.lovelace >= v.minRequiredLovelace
          ? ("DUE_READY" as const)
          : ("DUE_LOW_BALANCE" as const);
      return v.status === nextStatus ? v : { ...v, status: nextStatus };
    });
  }, [rawVaults, nowMs]);

  const myMemberIds = useMemo(() => {
    if (!connected || !env.config) return [];
    return extractWalletMemberIds(utxos, env.config.vaultPolicyId);
  }, [connected, utxos, env.config]);

  const myVaults = useMemo(() => {
    const idSet = new Set(myMemberIds);
    return vaults.filter((v) => idSet.has(v.memberId));
  }, [vaults, myMemberIds]);

  const runProtectedTx = useCallback(
    async <T,>(
      actionKey: string,
      actionLabel: string,
      executor: () => Promise<{ txHash: string; result?: T; detail?: string }>
    ): Promise<boolean> => {
      if (txLockRef.current) {
        return false;
      }
      txLockRef.current = true;
      setBusyAction(actionKey);
      setNotification({
        type: "info",
        title: `Đang xử lý: ${actionLabel}`,
        message: "Đang xây dựng giao dịch Plutus V3 và chờ bạn xác nhận ký trên ví CIP-30...",
      });

      try {
        const { txHash, detail } = await executor();
        setNotification({
          type: "success",
          title: `${actionLabel} thành công!`,
          message:
            detail ??
            "Giao dịch đã được gửi lên mạng Cardano Preprod. Trạng thái sẽ tự động cập nhật sau ~20s khi block xác nhận.",
          txHash,
        });
        // Refresh wallet & chain state after short delay
        setTimeout(() => {
          refreshWallet().catch(() => {});
          refreshChainData().catch(() => {});
        }, 4_000);
        return true;
      } catch (err) {
        setNotification({
          type: "error",
          title: `${actionLabel} thất bại`,
          message: parseFriendlyError(err),
        });
        return false;
      } finally {
        txLockRef.current = false;
        setBusyAction(null);
      }
    },
    [refreshChainData, refreshWallet]
  );

  return {
    env,
    oracle,
    vaults,
    myVaults,
    nowMs,
    loading,
    busyAction,
    notification,
    clearNotification: () => setNotification(null),
    refreshChainData,
    runProtectedTx,
  };
}
