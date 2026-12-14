import {
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  MeshTxBuilder,
  OfflineFetcher,
  type UTxO,
} from "@meshsdk/core";
import {
  OfflineEvaluatorScalus,
  deserializeTx,
  toScriptRef,
} from "@meshsdk/core-cst";
import {
  DEFAULT_BASE_FEE_LOVELACE,
  DEFAULT_CYCLE_DURATION_MS,
  ORACLE_TOKEN_NAME_HEX,
  buildOracleDatumCbor,
  buildProtocolConfig,
  buildVaultDatumCbor,
  getRefAssetNameHex,
  getUserAssetNameHex,
  parseVaultUtxo,
  type OracleState,
  type ProtocolConfig,
  type SignerWallet,
  type SubscriptionVault,
} from "../../src";

// Fixed Preprod test addresses for 3 distinct roles
export const PROVIDER_ADDRESS =
  "addr_test1qpjfsrjdr8kk5ffj4jnw02ht3y3td0y0zkcm52rc6w7z7flmy7vplnvz6a7dncss4q5quqwt48tv9dewuvdxqssur9jqc4x459";
export const SUBSCRIBER_ADDRESS =
  "addr_test1qpvx0sacufuypa2k4sngk7q40zc5c4npl337uusdh64kv0uafhxhu32dys6pvn6wlw8dav6cmp4pmtv7cc3yel9uu0nq93swx9";
export const HELPER_ADDRESS =
  "addr_test1qqt4jsklkall35eres8kx80q7w6zp604wp60yq85reqxlpvpnpzky7y2scsuj5uqmx0lvxkru5g53zk7wh9a75hpyhksru77tj";

export { DEFAULT_PROTOCOL_PARAMETERS };

export const SEED_UTXO_REF = {
  txHash: "a".repeat(64),
  outputIndex: 0,
} as const;

export const ORACLE_REF_SCRIPT_INPUT = {
  txHash: "b".repeat(64),
  outputIndex: 0,
} as const;

export const VAULT_REF_SCRIPT_INPUT = {
  txHash: "b".repeat(64),
  outputIndex: 1,
} as const;

export const TEST_CONFIG: ProtocolConfig = buildProtocolConfig({
  oracleSeedUtxo: SEED_UTXO_REF,
  providerAddress: PROVIDER_ADDRESS,
  cycleDurationMs: DEFAULT_CYCLE_DURATION_MS,
  baseFeeLovelace: DEFAULT_BASE_FEE_LOVELACE,
  oracleRefScript: ORACLE_REF_SCRIPT_INPUT,
  vaultRefScript: VAULT_REF_SCRIPT_INPUT,
});

export const TEST_CONFIG_INLINE: ProtocolConfig = buildProtocolConfig({
  oracleSeedUtxo: SEED_UTXO_REF,
  providerAddress: PROVIDER_ADDRESS,
  cycleDurationMs: DEFAULT_CYCLE_DURATION_MS,
  baseFeeLovelace: DEFAULT_BASE_FEE_LOVELACE,
});

export const ORACLE_REF_SCRIPT_UTXO: UTxO = {
  input: ORACLE_REF_SCRIPT_INPUT,
  output: {
    address: PROVIDER_ADDRESS,
    amount: [{ unit: "lovelace", quantity: "15000000" }],
    scriptRef: toScriptRef({ code: TEST_CONFIG.oracleCbor, version: "V3" }).toCbor().toString(),
  },
};

export const VAULT_REF_SCRIPT_UTXO: UTxO = {
  input: VAULT_REF_SCRIPT_INPUT,
  output: {
    address: PROVIDER_ADDRESS,
    amount: [{ unit: "lovelace", quantity: "25000000" }],
    scriptRef: toScriptRef({ code: TEST_CONFIG.vaultCbor, version: "V3" }).toCbor().toString(),
  },
};

export function makeTxHash(seed: number): string {
  return seed.toString(16).padStart(64, "0");
}

export function makeWalletUtxo(
  address: string,
  lovelace: bigint,
  extraAssets: Array<{ unit: string; quantity: string }> = [],
  txSeed = 100,
  outputIndex = 0
): UTxO {
  return {
    input: { txHash: makeTxHash(txSeed), outputIndex },
    output: {
      address,
      amount: [{ unit: "lovelace", quantity: lovelace.toString() }, ...extraAssets],
    },
  };
}

export function makeCollateralUtxo(address: string, txSeed = 999): UTxO {
  return makeWalletUtxo(address, 5_000_000n, [], txSeed, 0);
}

export function makeOracleState(nextMemberId = 1, txSeed = 10): OracleState {
  const utxo: UTxO = {
    input: { txHash: makeTxHash(txSeed), outputIndex: 0 },
    output: {
      address: TEST_CONFIG.oracleAddress,
      amount: [
        { unit: "lovelace", quantity: "2000000" },
        { unit: TEST_CONFIG.oraclePolicyId + ORACLE_TOKEN_NAME_HEX, quantity: "1" },
      ],
      plutusData: buildOracleDatumCbor(nextMemberId),
    },
  };
  return { utxo, nextMemberId };
}

export function makeVault(
  params: {
    memberId: number;
    paidCycles: number;
    nextDue: number;
    lovelace: bigint;
    txSeed?: number;
    outputIndex?: number;
    nowMs?: number;
  },
  config: ProtocolConfig = TEST_CONFIG
): SubscriptionVault {
  const refUnit = config.vaultPolicyId + getRefAssetNameHex(params.memberId);
  const utxo: UTxO = {
    input: {
      txHash: makeTxHash(params.txSeed ?? 200 + params.memberId),
      outputIndex: params.outputIndex ?? 0,
    },
    output: {
      address: config.vaultAddress,
      amount: [
        { unit: "lovelace", quantity: params.lovelace.toString() },
        { unit: refUnit, quantity: "1" },
      ],
      plutusData: buildVaultDatumCbor(
        params.memberId,
        params.paidCycles,
        params.nextDue
      ),
    },
  };
  const parsed = parseVaultUtxo(utxo, config, params.nowMs ?? params.nextDue);
  if (!parsed) throw new Error(`Failed to construct test Vault #${params.memberId}`);
  return parsed;
}

export function makeUserNftUtxo(
  ownerAddress: string,
  memberId: number,
  txSeed = 500,
  config: ProtocolConfig = TEST_CONFIG
): UTxO {
  const userUnit = config.vaultPolicyId + getUserAssetNameHex(memberId);
  return makeWalletUtxo(
    ownerAddress,
    2_000_000n,
    [{ unit: userUnit, quantity: "1" }],
    txSeed,
    0
  );
}

export function createMockWallet(
  utxos: UTxO[],
  collaterals: UTxO[],
  changeAddress: string
): SignerWallet {
  return {
    getChangeAddress: async () => changeAddress,
    getUtxos: async () => utxos,
    getCollateral: async () => collaterals,
    signTx: async (tx: string) => tx,
  };
}

export function createOfflineEnv(extraUtxos: UTxO[] = [], includeRefScripts = true) {
  const fetcher = new OfflineFetcher("preprod");
  fetcher.addProtocolParameters(DEFAULT_PROTOCOL_PARAMETERS);
  fetcher.fetchCostModels = async () => [
    DEFAULT_V1_COST_MODEL_LIST,
    DEFAULT_V2_COST_MODEL_LIST,
    DEFAULT_V3_COST_MODEL_LIST,
  ];

  const initialUtxos = [
    ...(includeRefScripts ? [ORACLE_REF_SCRIPT_UTXO, VAULT_REF_SCRIPT_UTXO] : []),
    ...extraUtxos,
  ];
  if (initialUtxos.length > 0) {
    fetcher.addUTxOs(initialUtxos);
  }

  const evaluator = new OfflineEvaluatorScalus(fetcher, "preprod");

  const createTxBuilder = () =>
    new MeshTxBuilder({
      fetcher,
      evaluator,
    });

  return { fetcher, evaluator, createTxBuilder };
}

export async function measureTx(
  evaluator: OfflineEvaluatorScalus,
  txHex: string
) {
  const actions = await evaluator.evaluateTx(txHex);
  const tx = deserializeTx(txHex);
  const totalMem = actions.reduce((sum, a) => sum + a.budget.mem, 0);
  const totalSteps = actions.reduce((sum, a) => sum + a.budget.steps, 0);
  const txBytes = txHex.length / 2;
  const feeLovelace = Number(tx.body().fee());

  return {
    actions,
    totalMem,
    totalSteps,
    txBytes,
    feeLovelace,
  };
}
