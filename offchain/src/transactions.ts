import {
  MeshTxBuilder,
  mConStr0,
  mConStr1,
  mConStr2,
  mConStr3,
  type UTxO,
} from "@meshsdk/core";
import {
  DEFAULT_BASE_FEE_LOVELACE,
  MIN_ORACLE_LOVELACE,
  MIN_USER_NFT_LOVELACE,
  MIN_VAULT_LOVELACE,
  NETWORK_NAME,
  ORACLE_TOKEN_NAME_HEX,
  buildOracleScript,
} from "./config";
import { findUserNftUtxo } from "./queries";
import type {
  OracleState,
  ProtocolConfig,
  SignerWallet,
  SubscriptionVault,
} from "./types";
import {
  buildOracleDatum,
  buildVaultDatumJson,
  calculateCycleFee,
  computeSlotWindow,
  getRefAssetNameHex,
  getUserAssetNameHex,
  sortVaultsCanonical,
} from "./utils";

async function getWalletInputs(wallet: SignerWallet) {
  const [changeAddress, utxos, collaterals] = await Promise.all([
    wallet.getChangeAddress(),
    wallet.getUtxos(),
    wallet.getCollateral(),
  ]);

  if (!utxos || utxos.length === 0) {
    throw new Error("Ví không có UTxO khả dụng.");
  }
  const collateral = collaterals?.[0];
  if (!collateral) {
    throw new Error("Ví chưa có Collateral UTxO (cần thiết cho giao dịch Plutus V3).");
  }
  return { changeAddress, utxos, collateral };
}

function attachCollateral(txBuilder: MeshTxBuilder, collateral: UTxO) {
  return txBuilder.txInCollateral(
    collateral.input.txHash,
    collateral.input.outputIndex,
    collateral.output.amount,
    collateral.output.address
  );
}

// ─── 1. Protocol Setup Transactions (Provider Admin) ────────────────────────

/**
 * One-shot initialization of the on-chain Member ID Counter Oracle (`next_member_id = 1`).
 */
export async function initOracleTx(
  txBuilder: MeshTxBuilder,
  wallet: SignerWallet,
  seedUtxo: UTxO,
  providerAddress: string,
  baseFeeLovelace: bigint = DEFAULT_BASE_FEE_LOVELACE
): Promise<{ unsignedTx: string; oraclePolicyId: string; oracleCbor: string; oracleAddress: string }> {
  const { changeAddress, utxos, collateral } = await getWalletInputs(wallet);
  const { oracleCbor, oraclePolicyId, oracleAddress } = buildOracleScript(
    seedUtxo.input,
    providerAddress,
    baseFeeLovelace
  );

  const remainingUtxos = utxos.filter(
    (u) =>
      u.input.txHash !== seedUtxo.input.txHash ||
      u.input.outputIndex !== seedUtxo.input.outputIndex
  );

  const unsignedTx = await txBuilder
    .txIn(
      seedUtxo.input.txHash,
      seedUtxo.input.outputIndex,
      seedUtxo.output.amount,
      seedUtxo.output.address
    )
    .mintPlutusScriptV3()
    .mint("1", oraclePolicyId, ORACLE_TOKEN_NAME_HEX)
    .mintingScript(oracleCbor)
    .mintRedeemerValue(mConStr0([])) // OracleMintRedeemer::InitOracle
    .txOut(oracleAddress, [
      { unit: "lovelace", quantity: MIN_ORACLE_LOVELACE.toString() },
      { unit: oraclePolicyId + ORACLE_TOKEN_NAME_HEX, quantity: "1" },
    ])
    .txOutInlineDatumValue(buildOracleDatum(1))
    .changeAddress(changeAddress)
    .selectUtxosFrom(remainingUtxos)
    .setNetwork(NETWORK_NAME);

  attachCollateral(unsignedTx, collateral);
  const txHex = await unsignedTx.complete();
  return { unsignedTx: txHex, oraclePolicyId, oracleCbor, oracleAddress };
}

function attachSpendScript(
  txBuilder: MeshTxBuilder,
  cbor: string,
  scriptHash: string,
  refScript?: { txHash: string; outputIndex: number }
) {
  if (refScript) {
    txBuilder.spendingTxInReference(
      refScript.txHash,
      refScript.outputIndex,
      String(cbor.length / 2),
      scriptHash
    );
  } else {
    txBuilder.txInScript(cbor);
  }
}

function attachMintScript(
  txBuilder: MeshTxBuilder,
  cbor: string,
  scriptHash: string,
  refScript?: { txHash: string; outputIndex: number }
) {
  if (refScript) {
    txBuilder.mintTxInReference(
      refScript.txHash,
      refScript.outputIndex,
      String(cbor.length / 2),
      scriptHash
    );
  } else {
    txBuilder.mintingScript(cbor);
  }
}

/**
 * Register the Subscription Vault script's stake credential on-chain (required ONCE for Withdraw-Zero Batch Collect).
 */
export async function registerVaultStakeTx(
  txBuilder: MeshTxBuilder,
  wallet: SignerWallet,
  config: ProtocolConfig
): Promise<string> {
  const { changeAddress, utxos, collateral } = await getWalletInputs(wallet);

  txBuilder.registerStakeCertificate(config.vaultRewardAddress);

  if (config.vaultRefScript) {
    txBuilder.certificateTxInReference(
      config.vaultRefScript.txHash,
      config.vaultRefScript.outputIndex,
      String(config.vaultCbor.length / 2),
      config.vaultPolicyId,
      "V3"
    );
  } else {
    txBuilder.certificateScript(config.vaultCbor, "V3");
  }

  txBuilder
    .certificateRedeemerValue(mConStr0([]))
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .setNetwork(NETWORK_NAME);

  attachCollateral(txBuilder, collateral);
  return txBuilder.complete();
}

/**
 * Deploy CIP-33 Reference Scripts for both Oracle and Subscription Vault to minimize Tx Fees & maximize Batch size.
 */
export async function deployReferenceScriptsTx(
  txBuilder: MeshTxBuilder,
  wallet: SignerWallet,
  config: ProtocolConfig,
  holderAddress?: string
): Promise<string> {
  const { changeAddress, utxos } = await getWalletInputs(wallet);
  const target = holderAddress ?? changeAddress;

  return txBuilder
    .txOut(target, [{ unit: "lovelace", quantity: "15000000" }])
    .txOutReferenceScript(config.oracleCbor, "V3")
    .txOut(target, [{ unit: "lovelace", quantity: "25000000" }])
    .txOutReferenceScript(config.vaultCbor, "V3")
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .setNetwork(NETWORK_NAME)
    .complete();
}

/**
 * Shutdown the Counter Oracle and burn the SUB_ORACLE State Thread Token (Provider only).
 */
export async function stopOracleTx(
  txBuilder: MeshTxBuilder,
  wallet: SignerWallet,
  config: ProtocolConfig,
  oracleState: OracleState
): Promise<string> {
  const { changeAddress, utxos, collateral } = await getWalletInputs(wallet);

  txBuilder
    .spendingPlutusScriptV3()
    .txIn(
      oracleState.utxo.input.txHash,
      oracleState.utxo.input.outputIndex,
      oracleState.utxo.output.amount,
      oracleState.utxo.output.address
    )
    .txInInlineDatumPresent();

  attachSpendScript(txBuilder, config.oracleCbor, config.oraclePolicyId, config.oracleRefScript);

  txBuilder
    .txInRedeemerValue(mConStr1([])) // OracleSpendRedeemer::StopOracle
    .mintPlutusScriptV3()
    .mint("-1", config.oraclePolicyId, ORACLE_TOKEN_NAME_HEX);

  attachMintScript(txBuilder, config.oracleCbor, config.oraclePolicyId, config.oracleRefScript);

  txBuilder
    .mintRedeemerValue(mConStr1([])) // OracleMintRedeemer::BurnOracle
    .requiredSignerHash(config.providerPubKeyHash)
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .setNetwork(NETWORK_NAME);

  attachCollateral(txBuilder, collateral);
  return txBuilder.complete();
}

// ─── 2. Subscriber Transactions ─────────────────────────────────────────────

/**
 * Subscribe to the protocol:
 * - Spends Oracle Counter UTxO and increments `nextMemberId` -> `nextMemberId + 1`
 * - Pays Cycle 1 fee (`baseFeeLovelace` = 10 ADA) directly to Provider
 * - Mints CIP-68 pair: Reference NFT (100) locked in Vault + User NFT (222) sent to Subscriber
 * - Initializes CIP-68 dynamic metadata (Bronze, 0%, paid_cycles = 1, next_due = valid_to + 10 min)
 */
export async function subscribeTx(
  txBuilder: MeshTxBuilder,
  wallet: SignerWallet,
  config: ProtocolConfig,
  oracleState: OracleState,
  prepaidBudgetLovelace: bigint,
  nowMs: number = Date.now()
): Promise<{ unsignedTx: string; memberId: number; nextDue: number }> {
  if (prepaidBudgetLovelace < MIN_VAULT_LOVELACE) {
    throw new Error(
      `Ngân sách nạp trước vào Vault tối thiểu phải là ${Number(MIN_VAULT_LOVELACE) / 1_000_000} ADA.`
    );
  }

  const { changeAddress, utxos, collateral } = await getWalletInputs(wallet);
  const memberId = oracleState.nextMemberId;
  const refAssetHex = getRefAssetNameHex(memberId);
  const userAssetHex = getUserAssetNameHex(memberId);

  const { validFromSlot, validToSlot, exactValidToMs } = computeSlotWindow(nowMs);
  const nextDue = exactValidToMs + config.cycleDurationMs;
  const vaultDatumJson = buildVaultDatumJson(memberId, 1, nextDue);

  const oracleInLovelace =
    oracleState.utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ??
    MIN_ORACLE_LOVELACE.toString();

  // 1. Spend Oracle UTxO (NextId)
  txBuilder
    .spendingPlutusScriptV3()
    .txIn(
      oracleState.utxo.input.txHash,
      oracleState.utxo.input.outputIndex,
      oracleState.utxo.output.amount,
      oracleState.utxo.output.address
    )
    .txInInlineDatumPresent();

  attachSpendScript(txBuilder, config.oracleCbor, config.oraclePolicyId, config.oracleRefScript);

  txBuilder
    .txInRedeemerValue(mConStr0([])) // OracleSpendRedeemer::NextId
    // 2. Continuing Oracle UTxO with incremented Member ID
    .txOut(config.oracleAddress, [
      { unit: "lovelace", quantity: oracleInLovelace },
      { unit: config.oraclePolicyId + ORACLE_TOKEN_NAME_HEX, quantity: "1" },
    ])
    .txOutInlineDatumValue(buildOracleDatum(memberId + 1));

  // 3. Mint CIP-68 (100) Reference NFT & (222) User NFT
  txBuilder
    .mintPlutusScriptV3()
    .mint("1", config.vaultPolicyId, refAssetHex);
  attachMintScript(txBuilder, config.vaultCbor, config.vaultPolicyId, config.vaultRefScript);
  txBuilder.mintRedeemerValue(mConStr0([])); // VaultMintRedeemer::MintMember

  txBuilder
    .mintPlutusScriptV3()
    .mint("1", config.vaultPolicyId, userAssetHex);
  attachMintScript(txBuilder, config.vaultCbor, config.vaultPolicyId, config.vaultRefScript);
  txBuilder.mintRedeemerValue(mConStr0([]));

  // 4. Lock Reference NFT (100) + prepaid ADA + CIP-68 Inline Datum at Vault script
  txBuilder
    .txOut(config.vaultAddress, [
      { unit: "lovelace", quantity: prepaidBudgetLovelace.toString() },
      { unit: config.vaultPolicyId + refAssetHex, quantity: "1" },
    ])
    .txOutInlineDatumValue(vaultDatumJson, "JSON")
    // 5. Send User NFT (222) to Subscriber wallet
    .txOut(changeAddress, [
      { unit: "lovelace", quantity: MIN_USER_NFT_LOVELACE.toString() },
      { unit: config.vaultPolicyId + userAssetHex, quantity: "1" },
    ])
    // 6. Pay Cycle 1 base_fee (10 ADA) immediately to Provider
    .txOut(config.providerAddress, [
      { unit: "lovelace", quantity: config.baseFeeLovelace.toString() },
    ])
    .invalidBefore(validFromSlot)
    .invalidHereafter(validToSlot)
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .setNetwork(NETWORK_NAME);

  attachCollateral(txBuilder, collateral);
  const unsignedTx = await txBuilder.complete();
  return { unsignedTx, memberId, nextDue };
}

/**
 * Top up ADA into any existing Subscription Vault (anyone can call, including for another Member #).
 * Preserves the exact CIP-68 Reference NFT and inline datum byte-for-byte.
 */
export async function topUpTx(
  txBuilder: MeshTxBuilder,
  wallet: SignerWallet,
  config: ProtocolConfig,
  vault: SubscriptionVault,
  addedLovelace: bigint
): Promise<string> {
  if (addedLovelace <= 0n) {
    throw new Error("Số ADA nạp thêm phải lớn hơn 0.");
  }

  const { changeAddress, utxos, collateral } = await getWalletInputs(wallet);
  const newVaultLovelace = vault.lovelace + addedLovelace;

  txBuilder
    .spendingPlutusScriptV3()
    .txIn(
      vault.utxo.input.txHash,
      vault.utxo.input.outputIndex,
      vault.utxo.output.amount,
      vault.utxo.output.address
    )
    .txInInlineDatumPresent();

  attachSpendScript(txBuilder, config.vaultCbor, config.vaultPolicyId, config.vaultRefScript);

  txBuilder
    .txInRedeemerValue(mConStr0([])) // VaultSpendRedeemer::TopUp
    .txOut(config.vaultAddress, [
      { unit: "lovelace", quantity: newVaultLovelace.toString() },
      { unit: vault.refAssetUnit, quantity: "1" },
    ])
    .txOutInlineDatumValue(vault.rawDatumCbor, "CBOR")
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .setNetwork(NETWORK_NAME);

  attachCollateral(txBuilder, collateral);
  return txBuilder.complete();
}

/**
 * Cancel a subscription by burning BOTH the CIP-68 User NFT (222) and Reference NFT (100),
 * refunding the entire remaining Vault ADA balance back to the caller's wallet.
 */
export async function cancelTx(
  txBuilder: MeshTxBuilder,
  wallet: SignerWallet,
  config: ProtocolConfig,
  vault: SubscriptionVault
): Promise<string> {
  const { changeAddress, utxos, collateral } = await getWalletInputs(wallet);
  const userNftUtxo = findUserNftUtxo(utxos, config.vaultPolicyId, vault.memberId);
  if (!userNftUtxo) {
    throw new Error(
      `Ví hiện tại không nắm giữ thẻ hội viên CIP-68 (222) Member #${vault.memberId}.`
    );
  }

  const refAssetHex = getRefAssetNameHex(vault.memberId);
  const userAssetHex = getUserAssetNameHex(vault.memberId);

  // 1. Spend Vault UTxO (Cancel)
  txBuilder
    .spendingPlutusScriptV3()
    .txIn(
      vault.utxo.input.txHash,
      vault.utxo.input.outputIndex,
      vault.utxo.output.amount,
      vault.utxo.output.address
    )
    .txInInlineDatumPresent();

  attachSpendScript(txBuilder, config.vaultCbor, config.vaultPolicyId, config.vaultRefScript);

  txBuilder
    .txInRedeemerValue(mConStr3([])) // VaultSpendRedeemer::Cancel
    // 2. Explicitly include the wallet UTxO holding User NFT (222)
    .txIn(
      userNftUtxo.input.txHash,
      userNftUtxo.input.outputIndex,
      userNftUtxo.output.amount,
      userNftUtxo.output.address
    );

  // 3. Burn both Reference NFT (100) and User NFT (222)
  txBuilder
    .mintPlutusScriptV3()
    .mint("-1", config.vaultPolicyId, refAssetHex);
  attachMintScript(txBuilder, config.vaultCbor, config.vaultPolicyId, config.vaultRefScript);
  txBuilder.mintRedeemerValue(mConStr1([])); // VaultMintRedeemer::BurnMember

  txBuilder
    .mintPlutusScriptV3()
    .mint("-1", config.vaultPolicyId, userAssetHex);
  attachMintScript(txBuilder, config.vaultCbor, config.vaultPolicyId, config.vaultRefScript);
  txBuilder.mintRedeemerValue(mConStr1([]));

  const remainingUtxos = utxos.filter(
    (u) =>
      u.input.txHash !== userNftUtxo.input.txHash ||
      u.input.outputIndex !== userNftUtxo.input.outputIndex
  );

  txBuilder
    .changeAddress(changeAddress)
    .selectUtxosFrom(remainingUtxos)
    .setNetwork(NETWORK_NAME);

  attachCollateral(txBuilder, collateral);
  return txBuilder.complete();
}

// ─── 3. Provider Charge Transactions (Single & Withdraw-Zero Batch Collect) ─

/**
 * Charge a single due Subscription Vault (Provider only).
 * Automatically applies Bronze (10 ADA) / Silver (9 ADA) / Gold (8 ADA) discount,
 * updates dynamic CIP-68 metadata, and slides `next_due = valid_to + 10 min` even on late charges.
 */
export async function singleChargeTx(
  txBuilder: MeshTxBuilder,
  wallet: SignerWallet,
  config: ProtocolConfig,
  vault: SubscriptionVault,
  nowMs: number = Date.now()
): Promise<{ unsignedTx: string; feeCharged: bigint; newCycles: number; newNextDue: number }> {
  if (nowMs < vault.nextDue) {
    throw new Error(`Member #${vault.memberId} chưa đến hạn thu phí.`);
  }

  const newCycles = vault.paidCycles + 1;
  const feeCharged = calculateCycleFee(newCycles, config.baseFeeLovelace);
  if (vault.lovelace < feeCharged + MIN_VAULT_LOVELACE) {
    throw new Error(
      `Member #${vault.memberId} thiếu số dư (cần tối thiểu ${Number(feeCharged + MIN_VAULT_LOVELACE) / 1_000_000} ADA gồm min-UTxO).`
    );
  }

  const { changeAddress, utxos, collateral } = await getWalletInputs(wallet);
  const { validFromSlot, validToSlot, exactValidToMs } = computeSlotWindow(nowMs, {
    minValidFromMs: vault.nextDue,
  });

  const newNextDue = exactValidToMs + config.cycleDurationMs;
  const remainingLovelace = vault.lovelace - feeCharged;
  const newDatumJson = buildVaultDatumJson(vault.memberId, newCycles, newNextDue);

  txBuilder
    .spendingPlutusScriptV3()
    .txIn(
      vault.utxo.input.txHash,
      vault.utxo.input.outputIndex,
      vault.utxo.output.amount,
      vault.utxo.output.address
    )
    .txInInlineDatumPresent();

  attachSpendScript(txBuilder, config.vaultCbor, config.vaultPolicyId, config.vaultRefScript);

  txBuilder
    .txInRedeemerValue(mConStr1([])) // VaultSpendRedeemer::SingleCharge
    .txOut(config.vaultAddress, [
      { unit: "lovelace", quantity: remainingLovelace.toString() },
      { unit: vault.refAssetUnit, quantity: "1" },
    ])
    .txOutInlineDatumValue(newDatumJson, "JSON")
    .txOut(config.providerAddress, [
      { unit: "lovelace", quantity: feeCharged.toString() },
    ])
    .invalidBefore(validFromSlot)
    .invalidHereafter(validToSlot)
    .requiredSignerHash(config.providerPubKeyHash)
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .setNetwork(NETWORK_NAME);

  attachCollateral(txBuilder, collateral);
  const unsignedTx = await txBuilder.complete();
  return { unsignedTx, feeCharged, newCycles, newNextDue };
}

/**
 * Advanced Feature: Batch Collect multiple due Vaults across mixed tiers in ONE transaction
 * using the Plutus V3 **Withdraw-Zero Trick** (`spend(BatchCharge)` + `withdraw(0)`).
 *
 * Vaults are sorted in canonical `(txHash, outputIndex)` order so on-chain `withdraw`
 * verifies all N Vault inputs and outputs in a single O(N) lockstep pass with zero Double Satisfaction risk.
 */
export async function batchCollectTx(
  txBuilder: MeshTxBuilder,
  wallet: SignerWallet,
  config: ProtocolConfig,
  vaults: SubscriptionVault[],
  nowMs: number = Date.now()
): Promise<{
  unsignedTx: string;
  totalFeeLovelace: bigint;
  chargedCount: number;
  newNextDue: number;
}> {
  if (!vaults || vaults.length === 0) {
    throw new Error("Vui lòng chọn ít nhất 1 gói thuê bao để thu phí hàng loạt.");
  }

  // Canonical sort to align tx.inputs and continuing Vault tx.outputs 1-to-1 in O(N)
  const sortedVaults = sortVaultsCanonical(vaults);

  let maxDue = 0;
  let totalFeeLovelace = 0n;

  for (const v of sortedVaults) {
    if (nowMs < v.nextDue) {
      throw new Error(`Member #${v.memberId} chưa đến hạn thu phí.`);
    }
    const fee = calculateCycleFee(v.paidCycles + 1, config.baseFeeLovelace);
    if (v.lovelace < fee + MIN_VAULT_LOVELACE) {
      throw new Error(`Member #${v.memberId} không đủ số dư để duy trì min-UTxO.`);
    }
    if (v.nextDue > maxDue) maxDue = v.nextDue;
    totalFeeLovelace += fee;
  }

  const { changeAddress, utxos, collateral } = await getWalletInputs(wallet);
  const { validFromSlot, validToSlot, exactValidToMs } = computeSlotWindow(nowMs, {
    minValidFromMs: maxDue,
  });
  const newNextDue = exactValidToMs + config.cycleDurationMs;

  // 1. Spend every Vault in canonical order using lightweight O(1) `BatchCharge` redeemer
  for (const v of sortedVaults) {
    txBuilder
      .spendingPlutusScriptV3()
      .txIn(
        v.utxo.input.txHash,
        v.utxo.input.outputIndex,
        v.utxo.output.amount,
        v.utxo.output.address
      )
      .txInInlineDatumPresent();

    attachSpendScript(txBuilder, config.vaultCbor, config.vaultPolicyId, config.vaultRefScript);

    txBuilder.txInRedeemerValue(mConStr2([])); // VaultSpendRedeemer::BatchCharge
  }

  // 2. Emit continuing Vault outputs in IDENTICAL canonical order
  for (const v of sortedVaults) {
    const newCycles = v.paidCycles + 1;
    const fee = calculateCycleFee(newCycles, config.baseFeeLovelace);
    const remainingLovelace = v.lovelace - fee;
    const newDatumJson = buildVaultDatumJson(v.memberId, newCycles, newNextDue);

    txBuilder
      .txOut(config.vaultAddress, [
        { unit: "lovelace", quantity: remainingLovelace.toString() },
        { unit: v.refAssetUnit, quantity: "1" },
      ])
      .txOutInlineDatumValue(newDatumJson, "JSON");
  }

  // 3. Single aggregated revenue output to Provider
  txBuilder.txOut(config.providerAddress, [
    { unit: "lovelace", quantity: totalFeeLovelace.toString() },
  ]);

  // 4. Withdraw-Zero invocation of central `withdraw` validator (runs ONCE for entire batch!)
  txBuilder
    .withdrawalPlutusScriptV3()
    .withdrawal(config.vaultRewardAddress, "0");

  if (config.vaultRefScript) {
    txBuilder.withdrawalTxInReference(
      config.vaultRefScript.txHash,
      config.vaultRefScript.outputIndex,
      String(config.vaultCbor.length / 2),
      config.vaultPolicyId
    );
  } else {
    txBuilder.withdrawalScript(config.vaultCbor);
  }

  txBuilder
    .withdrawalRedeemerValue(mConStr0([]))
    .invalidBefore(validFromSlot)
    .invalidHereafter(validToSlot)
    .requiredSignerHash(config.providerPubKeyHash)
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .setNetwork(NETWORK_NAME);

  attachCollateral(txBuilder, collateral);
  const unsignedTx = await txBuilder.complete();

  return {
    unsignedTx,
    totalFeeLovelace,
    chargedCount: sortedVaults.length,
    newNextDue,
  };
}
