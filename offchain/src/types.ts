import type { UTxO } from "@meshsdk/core";

export type TierName = "Bronze" | "Silver" | "Gold";

export type VaultStatus = "ACTIVE" | "DUE_READY" | "DUE_LOW_BALANCE";

export interface TierInfo {
  name: TierName;
  discountPct: number;
  discountLabel: string;
  feeLovelace: bigint;
  image: string;
  nextTier: TierName | null;
  cyclesToNextTier: number;
}

export interface ParsedVaultMetadata {
  name: string;
  image: string;
  description: string;
  tier: TierName;
  discount: string;
  memberId: number;
  paidCycles: number;
  nextDue: number;
}

export interface SubscriptionVault {
  utxo: UTxO;
  memberId: number;
  paidCycles: number;
  nextDue: number;
  lovelace: bigint;
  currentTier: TierInfo;
  nextCycleNumber: number;
  nextCycleTier: TierInfo;
  nextCycleFee: bigint;
  minRequiredLovelace: bigint;
  refAssetUnit: string;
  userAssetUnit: string;
  status: VaultStatus;
  estimatedCyclesLeft: number;
  rawDatumCbor: string;
}

export interface OracleState {
  utxo: UTxO;
  nextMemberId: number;
}

export interface RefScriptInput {
  txHash: string;
  outputIndex: number;
  scriptSize?: number;
}

export interface ProtocolConfig {
  networkId: 0 | 1;
  oraclePolicyId: string;
  oracleCbor: string;
  oracleAddress: string;
  vaultPolicyId: string;
  vaultCbor: string;
  vaultAddress: string;
  vaultRewardAddress: string;
  providerAddress: string;
  providerPubKeyHash: string;
  cycleDurationMs: number;
  baseFeeLovelace: bigint;
  oracleRefScript?: RefScriptInput;
  vaultRefScript?: RefScriptInput;
}

/**
 * Minimal wallet interface satisfied by MeshJS BrowserWallet (CIP-30),
 * MeshWallet (Node CLI), and offline test mock wallets.
 */
export interface SignerWallet {
  getChangeAddress(): Promise<string>;
  getUtxos(): Promise<UTxO[]>;
  getCollateral(): Promise<UTxO[]>;
  signTx(unsignedTx: string, partialSign?: boolean): Promise<string>;
}
