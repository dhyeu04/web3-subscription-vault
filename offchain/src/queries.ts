import type { IFetcher, UTxO } from "@meshsdk/core";
import { MIN_VAULT_LOVELACE, ORACLE_TOKEN_NAME_HEX } from "./config";
import type { OracleState, ProtocolConfig, SubscriptionVault } from "./types";
import {
  calculateCycleFee,
  classifyVaultStatus,
  estimateRemainingCycles,
  getRefAssetNameHex,
  getTierInfo,
  getUserAssetNameHex,
  parseMemberIdFromAssetNameHex,
  parseOracleDatum,
  parseVaultDatum,
} from "./utils";

function getLovelace(utxo: UTxO): bigint {
  const found = utxo.output.amount.find((a) => a.unit === "lovelace");
  return found ? BigInt(found.quantity) : 0n;
}

/**
 * Fetch the live on-chain Counter Oracle UTxO holding the SUB_ORACLE State Thread Token.
 */
export async function fetchOracleState(
  fetcher: IFetcher,
  config: ProtocolConfig
): Promise<OracleState | null> {
  const oracleUnit = config.oraclePolicyId + ORACLE_TOKEN_NAME_HEX;
  const utxos = await fetcher.fetchAddressUTxOs(config.oracleAddress, oracleUnit);
  const oracleUtxo = utxos.find(
    (u) =>
      u.output.plutusData &&
      u.output.amount.some((a) => a.unit === oracleUnit && a.quantity === "1")
  );
  if (!oracleUtxo || !oracleUtxo.output.plutusData) return null;

  const { nextMemberId } = parseOracleDatum(oracleUtxo.output.plutusData);
  return { utxo: oracleUtxo, nextMemberId };
}

/**
 * Convert a raw Vault script UTxO into a structured, status-classified SubscriptionVault.
 */
export function parseVaultUtxo(
  utxo: UTxO,
  config: ProtocolConfig,
  nowMs: number = Date.now()
): SubscriptionVault | null {
  if (!utxo.output.plutusData) return null;

  const refAsset = utxo.output.amount.find(
    (a) =>
      a.unit.startsWith(config.vaultPolicyId + "000643b0") &&
      a.quantity === "1"
  );
  if (!refAsset) return null;

  try {
    const parsed = parseVaultDatum(utxo.output.plutusData);
    const expectedRefUnit = config.vaultPolicyId + getRefAssetNameHex(parsed.memberId);
    if (refAsset.unit.toLowerCase() !== expectedRefUnit.toLowerCase()) {
      return null;
    }

    const lovelace = getLovelace(utxo);
    const currentTier = getTierInfo(parsed.paidCycles, config.baseFeeLovelace);
    const nextCycleNumber = parsed.paidCycles + 1;
    const nextCycleTier = getTierInfo(nextCycleNumber, config.baseFeeLovelace);
    const nextCycleFee = calculateCycleFee(nextCycleNumber, config.baseFeeLovelace);
    const minRequiredLovelace = nextCycleFee + MIN_VAULT_LOVELACE;
    const status = classifyVaultStatus(
      lovelace,
      parsed.paidCycles,
      parsed.nextDue,
      nowMs,
      config.baseFeeLovelace
    );

    return {
      utxo,
      memberId: parsed.memberId,
      paidCycles: parsed.paidCycles,
      nextDue: parsed.nextDue,
      lovelace,
      currentTier,
      nextCycleNumber,
      nextCycleTier,
      nextCycleFee,
      minRequiredLovelace,
      refAssetUnit: expectedRefUnit,
      userAssetUnit: config.vaultPolicyId + getUserAssetNameHex(parsed.memberId),
      status,
      estimatedCyclesLeft: estimateRemainingCycles(
        lovelace,
        parsed.paidCycles,
        config.baseFeeLovelace
      ),
      rawDatumCbor: utxo.output.plutusData,
    };
  } catch {
    return null;
  }
}

/**
 * Fetch and classify all active Subscription Vaults on-chain, ordered by Member ID ascending.
 */
export async function fetchAllVaults(
  fetcher: IFetcher,
  config: ProtocolConfig,
  nowMs: number = Date.now()
): Promise<SubscriptionVault[]> {
  const utxos = await fetcher.fetchAddressUTxOs(config.vaultAddress);
  const vaults: SubscriptionVault[] = [];

  for (const utxo of utxos) {
    const parsed = parseVaultUtxo(utxo, config, nowMs);
    if (parsed) vaults.push(parsed);
  }

  return vaults.sort((a, b) => a.memberId - b.memberId);
}

/**
 * Lookup a specific Vault by its sequential Member ID (e.g., Member #1, #2...).
 */
export async function fetchVaultByMemberId(
  fetcher: IFetcher,
  config: ProtocolConfig,
  memberId: number,
  nowMs: number = Date.now()
): Promise<SubscriptionVault | null> {
  if (!Number.isInteger(memberId) || memberId < 1) return null;
  const refUnit = config.vaultPolicyId + getRefAssetNameHex(memberId);
  const utxos = await fetcher.fetchAddressUTxOs(config.vaultAddress, refUnit);
  for (const utxo of utxos) {
    const parsed = parseVaultUtxo(utxo, config, nowMs);
    if (parsed && parsed.memberId === memberId) return parsed;
  }
  return null;
}

/**
 * Extract all Member IDs whose CIP-68 User NFT (222) is present in the wallet's UTxOs.
 */
export function extractWalletMemberIds(
  walletUtxos: UTxO[],
  vaultPolicyId: string
): number[] {
  const ids = new Set<number>();
  const prefix = (vaultPolicyId + "000de140").toLowerCase();

  for (const utxo of walletUtxos) {
    for (const asset of utxo.output.amount) {
      if (asset.unit.toLowerCase().startsWith(prefix) && Number(asset.quantity) >= 1) {
        const assetNameHex = asset.unit.slice(vaultPolicyId.length);
        const memberId = parseMemberIdFromAssetNameHex(assetNameHex);
        if (memberId !== null) ids.add(memberId);
      }
    }
  }

  return [...ids].sort((a, b) => a - b);
}

/**
 * Find the wallet UTxO holding the CIP-68 User NFT (222) for `memberId`.
 */
export function findUserNftUtxo(
  walletUtxos: UTxO[],
  vaultPolicyId: string,
  memberId: number
): UTxO | null {
  const targetUnit = (vaultPolicyId + getUserAssetNameHex(memberId)).toLowerCase();
  return (
    walletUtxos.find((u) =>
      u.output.amount.some(
        (a) => a.unit.toLowerCase() === targetUnit && Number(a.quantity) >= 1
      )
    ) ?? null
  );
}
