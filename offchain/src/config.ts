import {
  applyParamsToScript,
  deserializeAddress,
  mOutputReference,
  mPubKeyAddress,
  resolvePlutusScriptAddress,
  resolveScriptHash,
  serializeRewardAddress,
  stringToHex,
} from "@meshsdk/core";
import plutusBlueprint from "../../onchain/plutus.json";
import type { ProtocolConfig, RefScriptInput } from "./types";

// ─── Protocol Constants (Matching Final Assessment Specification) ────────────
export const NETWORK_ID: 0 | 1 = 0; // Cardano Preprod Testnet
export const NETWORK_NAME = "preprod" as const;

export const DEFAULT_CYCLE_DURATION_MS = 600_000; // 10 minutes
export const DEFAULT_BASE_FEE_LOVELACE = 10_000_000n; // 10 ADA
export const MIN_VAULT_LOVELACE = 2_000_000n; // 2 ADA (covers CIP-68 continuing min-UTxO)
export const MIN_ORACLE_LOVELACE = 2_000_000n;
export const MIN_USER_NFT_LOVELACE = 2_000_000n;
export const MAX_TX_VALIDITY_WINDOW_MS = 180_000; // 3 minutes on-chain cap
export const DEFAULT_TX_TTL_MS = 160_000; // 160s validity window (safe for slow Preprod blocks, <= 180s on-chain cap)

export const ORACLE_TOKEN_NAME = "SUB_ORACLE";
export const ORACLE_TOKEN_NAME_HEX = stringToHex(ORACLE_TOKEN_NAME);
export const MEMBER_NAME_PREFIX = "Member #";
export const NFT_DESCRIPTION = "Web3 Subscription Vault Dynamic Member Card";

export const TIER_IMAGES = {
  Bronze: "ipfs://QmSubVaultBronzeTierBadgeV1",
  Silver: "ipfs://QmSubVaultSilverTierBadgeV1",
  Gold: "ipfs://QmSubVaultGoldTierBadgeV1",
} as const;

// ─── Blueprint Validator Extraction ──────────────────────────────────────────
interface BlueprintValidator {
  title: string;
  compiledCode: string;
  hash: string;
}

const validators = (plutusBlueprint as { validators: BlueprintValidator[] }).validators;

function findCompiledCode(title: string): string {
  const found = validators.find((v) => v.title === title);
  if (!found) {
    throw new Error(`Validator "${title}" not found in onchain/plutus.json`);
  }
  return found.compiledCode;
}

export const ORACLE_RAW_CBOR = findCompiledCode("oracle.oracle.mint");
export const VAULT_RAW_CBOR = findCompiledCode("subscription_vault.subscription_vault.spend");

/**
 * Convert a Bech32 Cardano address into MeshJS Plutus Address Data.
 */
export function addressToMeshPlutus(address: string) {
  const { pubKeyHash, stakeCredentialHash } = deserializeAddress(address);
  if (!pubKeyHash) {
    throw new Error(`Invalid payment key address: ${address}`);
  }
  return mPubKeyAddress(pubKeyHash, stakeCredentialHash || undefined);
}

/**
 * Parameterize the One-Shot Oracle validator (`oracle.ak`).
 */
export function buildOracleScript(
  seedUtxo: { txHash: string; outputIndex: number },
  providerAddress: string,
  baseFeeLovelace: bigint = DEFAULT_BASE_FEE_LOVELACE
) {
  const oracleCbor = applyParamsToScript(ORACLE_RAW_CBOR, [
    mOutputReference(seedUtxo.txHash, seedUtxo.outputIndex),
    addressToMeshPlutus(providerAddress),
    Number(baseFeeLovelace),
  ]);
  const oraclePolicyId = resolveScriptHash(oracleCbor, "V3");
  const oracleAddress = resolvePlutusScriptAddress(
    { code: oracleCbor, version: "V3" },
    NETWORK_ID
  );
  return { oracleCbor, oraclePolicyId, oracleAddress };
}

/**
 * Parameterize the Multi-Purpose Subscription Vault validator (`subscription_vault.ak`).
 */
export function buildVaultScript(
  oraclePolicyId: string,
  providerAddress: string,
  cycleDurationMs: number = DEFAULT_CYCLE_DURATION_MS,
  baseFeeLovelace: bigint = DEFAULT_BASE_FEE_LOVELACE
) {
  const vaultCbor = applyParamsToScript(VAULT_RAW_CBOR, [
    oraclePolicyId,
    addressToMeshPlutus(providerAddress),
    cycleDurationMs,
    Number(baseFeeLovelace),
  ]);
  const vaultPolicyId = resolveScriptHash(vaultCbor, "V3");
  const vaultAddress = resolvePlutusScriptAddress(
    { code: vaultCbor, version: "V3" },
    NETWORK_ID
  );
  const vaultRewardAddress = serializeRewardAddress(vaultPolicyId, true, NETWORK_ID);

  return { vaultCbor, vaultPolicyId, vaultAddress, vaultRewardAddress };
}

/**
 * Build complete ProtocolConfig from the deployed Oracle seed UTxO (preferred, derives all scripts & addresses)
 * or explicit oraclePolicyId + oracleCbor.
 */
export function buildProtocolConfig(params: {
  oracleSeedUtxo?: { txHash: string; outputIndex: number };
  oraclePolicyId?: string;
  oracleCbor?: string;
  providerAddress: string;
  cycleDurationMs?: number;
  baseFeeLovelace?: bigint;
  oracleRefScript?: RefScriptInput;
  vaultRefScript?: RefScriptInput;
}): ProtocolConfig {
  const cycleDurationMs = params.cycleDurationMs ?? DEFAULT_CYCLE_DURATION_MS;
  const baseFeeLovelace = params.baseFeeLovelace ?? DEFAULT_BASE_FEE_LOVELACE;
  const providerPubKeyHash = deserializeAddress(params.providerAddress).pubKeyHash;
  if (!providerPubKeyHash) {
    throw new Error(`Provider address has no payment pubKeyHash: ${params.providerAddress}`);
  }

  let oraclePolicyId: string;
  let oracleCbor: string;
  let oracleAddress: string;

  if (params.oracleSeedUtxo) {
    const built = buildOracleScript(
      params.oracleSeedUtxo,
      params.providerAddress,
      baseFeeLovelace
    );
    oraclePolicyId = built.oraclePolicyId;
    oracleCbor = built.oracleCbor;
    oracleAddress = built.oracleAddress;
  } else if (params.oracleCbor) {
    oracleCbor = params.oracleCbor;
    oraclePolicyId = params.oraclePolicyId ?? resolveScriptHash(oracleCbor, "V3");
    oracleAddress = resolvePlutusScriptAddress(
      { code: oracleCbor, version: "V3" },
      NETWORK_ID
    );
  } else {
    throw new Error(
      "buildProtocolConfig requires either `oracleSeedUtxo` or `oracleCbor`."
    );
  }

  const vault = buildVaultScript(
    oraclePolicyId,
    params.providerAddress,
    cycleDurationMs,
    baseFeeLovelace
  );

  return {
    networkId: NETWORK_ID,
    oraclePolicyId,
    oracleCbor,
    oracleAddress,
    vaultPolicyId: vault.vaultPolicyId,
    vaultCbor: vault.vaultCbor,
    vaultAddress: vault.vaultAddress,
    vaultRewardAddress: vault.vaultRewardAddress,
    providerAddress: params.providerAddress,
    providerPubKeyHash,
    cycleDurationMs,
    baseFeeLovelace,
    oracleRefScript: params.oracleRefScript,
    vaultRefScript: params.vaultRefScript,
  };
}

/**
 * Parse a "txHash#outputIndex" reference UTxO string from env config.
 */
export function parseRefUtxoString(raw?: string): RefScriptInput | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/^["']|["']$/g, "");
  const sep = cleaned.includes("#") ? "#" : cleaned.includes(":") ? ":" : null;
  if (!sep) return undefined;
  const [txHash, idxStr] = cleaned.split(sep);
  const outputIndex = Number(idxStr);
  if (!txHash || txHash.length !== 64 || Number.isNaN(outputIndex)) return undefined;
  return { txHash, outputIndex };
}
