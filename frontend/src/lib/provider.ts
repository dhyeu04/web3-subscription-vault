import { BlockfrostProvider, MeshTxBuilder } from "@meshsdk/core";
import {
  DEFAULT_BASE_FEE_LOVELACE,
  DEFAULT_CYCLE_DURATION_MS,
  buildProtocolConfig,
  parseRefUtxoString,
  type ProtocolConfig,
} from "@subvault/offchain";

export interface RuntimeProtocolEnv {
  configured: boolean;
  missingVars: string[];
  provider: BlockfrostProvider | null;
  config: ProtocolConfig | null;
}

let cachedEnv: RuntimeProtocolEnv | null = null;

export function getProtocolEnv(): RuntimeProtocolEnv {
  if (cachedEnv) return cachedEnv;

  const apiKey = process.env.NEXT_PUBLIC_BLOCKFROST_API_KEY?.trim() ?? "";
  const providerAddress = process.env.NEXT_PUBLIC_PROVIDER_ADDRESS?.trim() ?? "";
  const oracleSeedRaw = process.env.NEXT_PUBLIC_ORACLE_SEED_UTXO?.trim() ?? "";
  const oracleRefRaw = process.env.NEXT_PUBLIC_ORACLE_REF_UTXO?.trim() ?? "";
  const vaultRefRaw = process.env.NEXT_PUBLIC_VAULT_REF_UTXO?.trim() ?? "";

  const missingVars: string[] = [];
  if (!apiKey || apiKey.includes("XXXX") || apiKey.includes("<API_KEY>")) {
    missingVars.push("NEXT_PUBLIC_BLOCKFROST_API_KEY");
  }
  if (!providerAddress || !providerAddress.startsWith("addr_test1")) {
    missingVars.push("NEXT_PUBLIC_PROVIDER_ADDRESS");
  }
  const parsedSeed = parseRefUtxoString(oracleSeedRaw);
  if (!parsedSeed || /^0{64}$/.test(parsedSeed.txHash)) {
    missingVars.push("NEXT_PUBLIC_ORACLE_SEED_UTXO");
  }

  if (missingVars.length > 0 || !parsedSeed) {
    cachedEnv = {
      configured: false,
      missingVars,
      provider: null,
      config: null,
    };
    return cachedEnv;
  }

  const provider = new BlockfrostProvider(apiKey);
  const config = buildProtocolConfig({
    oracleSeedUtxo: parsedSeed,
    providerAddress,
    cycleDurationMs: DEFAULT_CYCLE_DURATION_MS,
    baseFeeLovelace: DEFAULT_BASE_FEE_LOVELACE,
    oracleRefScript: parseRefUtxoString(oracleRefRaw),
    vaultRefScript: parseRefUtxoString(vaultRefRaw),
  });

  cachedEnv = {
    configured: true,
    missingVars: [],
    provider,
    config,
  };
  return cachedEnv;
}

export function createPreprodTxBuilder(provider: BlockfrostProvider): MeshTxBuilder {
  return new MeshTxBuilder({
    fetcher: provider,
    evaluator: provider,
  });
}

/**
 * Fetch Preprod latest block time (ms) with graceful fallback to Date.now().
 * Protects tx validity bounds against local browser clock drift.
 */
export async function getPreprodNowMs(provider: BlockfrostProvider): Promise<number> {
  try {
    const latest = await provider.fetchLatestBlock();
    const blockMs = Number(latest?.time) * 1000;
    if (Number.isFinite(blockMs) && blockMs > 1_655_769_600_000) {
      return Math.max(blockMs, Date.now() - 30_000);
    }
  } catch {
    // Fallback to local clock if latest block query fails
  }
  return Date.now();
}

export function preprodExplorerTxUrl(txHash: string): string {
  return `https://preprod.cardanoscan.io/transaction/${txHash}`;
}
