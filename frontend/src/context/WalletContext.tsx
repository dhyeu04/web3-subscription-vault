"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { BrowserWallet, type UTxO } from "@meshsdk/core";
import { NETWORK_ID } from "@subvault/offchain";

export interface DetectedWallet {
  id: string;
  name: string;
  icon: string;
}

interface WalletContextValue {
  wallet: BrowserWallet | null;
  walletId: string | null;
  connected: boolean;
  connecting: boolean;
  address: string;
  lovelace: bigint;
  utxos: UTxO[];
  networkId: number | null;
  networkError: string | null;
  availableWallets: DetectedWallet[];
  connect: (id: string) => Promise<void>;
  disconnect: () => void;
  refreshWallet: () => Promise<void>;
}

const WalletContext = createContext<WalletContextValue>({
  wallet: null,
  walletId: null,
  connected: false,
  connecting: false,
  address: "",
  lovelace: 0n,
  utxos: [],
  networkId: null,
  networkError: null,
  availableWallets: [],
  connect: async () => {},
  disconnect: () => {},
  refreshWallet: async () => {},
});

export function WalletProvider({ children }: { children: ReactNode }) {
  const [wallet, setWallet] = useState<BrowserWallet | null>(null);
  const [walletId, setWalletId] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [address, setAddress] = useState("");
  const [lovelace, setLovelace] = useState(0n);
  const [utxos, setUtxos] = useState<UTxO[]>([]);
  const [networkId, setNetworkId] = useState<number | null>(null);
  const [networkError, setNetworkError] = useState<string | null>(null);
  const [availableWallets, setAvailableWallets] = useState<DetectedWallet[]>([]);

  useEffect(() => {
    try {
      const detected = BrowserWallet.getInstalledWallets();
      setAvailableWallets(
        detected.map((w) => ({
          id: w.id,
          name: w.name,
          icon: w.icon,
        }))
      );
    } catch {
      setAvailableWallets([]);
    }
  }, []);

  const hydrateWallet = useCallback(async (w: BrowserWallet) => {
    const [netId, changeAddr, balance, walletUtxos] = await Promise.all([
      w.getNetworkId(),
      w.getChangeAddress(),
      w.getLovelace(),
      w.getUtxos(),
    ]);

    setNetworkId(netId);
    if (netId !== NETWORK_ID) {
      setNetworkError(
        `Ví đang ở mạng ${netId === 1 ? "Mainnet" : "khác"}. Ứng dụng yêu cầu mạng Cardano Preprod Testnet (networkId = 0).`
      );
    } else {
      setNetworkError(null);
    }

    setAddress(changeAddr);
    setLovelace(BigInt(balance || "0"));
    setUtxos(walletUtxos ?? []);
  }, []);

  const connect = useCallback(
    async (id: string) => {
      if (connecting) return;
      setConnecting(true);
      try {
        const w = await BrowserWallet.enable(id);
        await hydrateWallet(w);
        setWallet(w);
        setWalletId(id);
        setConnected(true);
      } finally {
        setConnecting(false);
      }
    },
    [connecting, hydrateWallet]
  );

  const disconnect = useCallback(() => {
    setWallet(null);
    setWalletId(null);
    setConnected(false);
    setAddress("");
    setLovelace(0n);
    setUtxos([]);
    setNetworkId(null);
    setNetworkError(null);
  }, []);

  const refreshWallet = useCallback(async () => {
    if (!wallet) return;
    await hydrateWallet(wallet);
  }, [wallet, hydrateWallet]);

  return (
    <WalletContext.Provider
      value={{
        wallet,
        walletId,
        connected,
        connecting,
        address,
        lovelace,
        utxos,
        networkId,
        networkError,
        availableWallets,
        connect,
        disconnect,
        refreshWallet,
      }}
    >
      {children}
    </WalletContext.Provider>
  );
}

export function useWallet() {
  return useContext(WalletContext);
}
