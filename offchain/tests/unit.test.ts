import { describe, expect, it } from "vitest";
import { mConStr0, mConStr1, mConStr2 } from "@meshsdk/core";
import {
  DEFAULT_BASE_FEE_LOVELACE,
  DEFAULT_CYCLE_DURATION_MS,
  NETWORK_NAME,
  batchCollectTx,
  buildVaultDatumJson,
  cancelTx,
  computeSlotWindow,
  initOracleTx,
  registerVaultStakeTx,
  singleChargeTx,
  subscribeTx,
  topUpTx,
} from "../src";
import {
  DEFAULT_PROTOCOL_PARAMETERS,
  HELPER_ADDRESS,
  PROVIDER_ADDRESS,
  SEED_UTXO_REF,
  SUBSCRIBER_ADDRESS,
  TEST_CONFIG,
  TEST_CONFIG_INLINE,
  createMockWallet,
  createOfflineEnv,
  makeCollateralUtxo,
  makeOracleState,
  makeUserNftUtxo,
  makeVault,
  makeWalletUtxo,
  measureTx,
} from "./helpers/offline-env";

// Valid Preprod timestamp (well past Preprod Shelley genesis 1655769600s)
const NOW_MS = 1_765_000_000_000;

describe("Off-Chain SDK + Real Plutus V3 VM Integration (OfflineEvaluatorScalus)", () => {
  it("1. initOracleTx passes Plutus V3 MINT validator", async () => {
    const seedUtxo = {
      input: SEED_UTXO_REF,
      output: {
        address: PROVIDER_ADDRESS,
        amount: [{ unit: "lovelace", quantity: "50000000" }],
      },
    };
    const collateral = makeCollateralUtxo(PROVIDER_ADDRESS);
    const { evaluator, createTxBuilder } = createOfflineEnv([seedUtxo, collateral], false);
    const wallet = createMockWallet([seedUtxo], [collateral], PROVIDER_ADDRESS);

    const { unsignedTx, oraclePolicyId } = await initOracleTx(
      createTxBuilder(),
      wallet,
      seedUtxo,
      PROVIDER_ADDRESS,
      DEFAULT_BASE_FEE_LOVELACE
    );

    expect(oraclePolicyId).toBe(TEST_CONFIG.oraclePolicyId);
    const metrics = await measureTx(evaluator, unsignedTx);
    expect(metrics.actions.some((a) => a.tag === "MINT")).toBe(true);
    expect(metrics.totalMem).toBeLessThanOrEqual(Number(DEFAULT_PROTOCOL_PARAMETERS.maxTxExMem));
  });

  it("2. registerVaultStakeTx passes Plutus V3 CERT (publish) validator", async () => {
    const walletUtxo = makeWalletUtxo(PROVIDER_ADDRESS, 50_000_000n, [], 11);
    const collateral = makeCollateralUtxo(PROVIDER_ADDRESS);
    const { evaluator, createTxBuilder } = createOfflineEnv([walletUtxo, collateral]);
    const wallet = createMockWallet([walletUtxo], [collateral], PROVIDER_ADDRESS);

    const unsignedTx = await registerVaultStakeTx(createTxBuilder(), wallet, TEST_CONFIG);
    const metrics = await measureTx(evaluator, unsignedTx);
    expect(metrics.actions.some((a) => a.tag === "CERT")).toBe(true);
  });

  it("3. subscribeTx passes Plutus V3 Oracle SPEND + Vault CIP-68 MINT", async () => {
    const oracleState = makeOracleState(1, 20);
    const subUtxo = makeWalletUtxo(SUBSCRIBER_ADDRESS, 100_000_000n, [], 21);
    const collateral = makeCollateralUtxo(SUBSCRIBER_ADDRESS, 22);
    const { evaluator, createTxBuilder } = createOfflineEnv([
      oracleState.utxo,
      subUtxo,
      collateral,
    ]);
    const wallet = createMockWallet([subUtxo], [collateral], SUBSCRIBER_ADDRESS);

    const { unsignedTx, memberId, nextDue } = await subscribeTx(
      createTxBuilder(),
      wallet,
      TEST_CONFIG,
      oracleState,
      30_000_000n,
      NOW_MS
    );

    expect(memberId).toBe(1);
    expect(nextDue).toBeGreaterThan(NOW_MS + DEFAULT_CYCLE_DURATION_MS - 15_000);

    const metrics = await measureTx(evaluator, unsignedTx);
    expect(metrics.actions.some((a) => a.tag === "SPEND")).toBe(true);
    expect(metrics.actions.some((a) => a.tag === "MINT")).toBe(true);
  });

  it("4. topUpTx allows a 3rd-party helper wallet to top up any Member # Vault", async () => {
    const vault = makeVault({
      memberId: 1,
      paidCycles: 2,
      nextDue: NOW_MS + 300_000,
      lovelace: 12_000_000n,
      nowMs: NOW_MS,
    });
    const helperUtxo = makeWalletUtxo(HELPER_ADDRESS, 50_000_000n, [], 31);
    const collateral = makeCollateralUtxo(HELPER_ADDRESS, 32);
    const { evaluator, createTxBuilder } = createOfflineEnv([
      vault.utxo,
      helperUtxo,
      collateral,
    ]);
    const wallet = createMockWallet([helperUtxo], [collateral], HELPER_ADDRESS);

    const unsignedTx = await topUpTx(
      createTxBuilder(),
      wallet,
      TEST_CONFIG,
      vault,
      20_000_000n
    );

    const metrics = await measureTx(evaluator, unsignedTx);
    expect(metrics.actions).toHaveLength(1);
    expect(metrics.actions[0].tag).toBe("SPEND");
  });

  it("5. singleChargeTx handles Bronze->Silver upgrade (9 ADA) & Silver->Gold upgrade (8 ADA)", async () => {
    for (const scenario of [
      { paidCycles: 1, expectedFee: 10_000_000n, expectedNext: 2 },
      { paidCycles: 2, expectedFee: 9_000_000n, expectedNext: 3 },
      { paidCycles: 5, expectedFee: 8_000_000n, expectedNext: 6 },
    ]) {
      const dueTime = NOW_MS - 5_000;
      const vault = makeVault({
        memberId: 7,
        paidCycles: scenario.paidCycles,
        nextDue: dueTime,
        lovelace: 30_000_000n,
        nowMs: NOW_MS,
      });
      const providerUtxo = makeWalletUtxo(PROVIDER_ADDRESS, 20_000_000n, [], 41);
      const collateral = makeCollateralUtxo(PROVIDER_ADDRESS, 42);
      const { evaluator, createTxBuilder } = createOfflineEnv([
        vault.utxo,
        providerUtxo,
        collateral,
      ]);
      const wallet = createMockWallet([providerUtxo], [collateral], PROVIDER_ADDRESS);

      const { unsignedTx, feeCharged, newCycles } = await singleChargeTx(
        createTxBuilder(),
        wallet,
        TEST_CONFIG,
        vault,
        NOW_MS
      );

      expect(feeCharged).toBe(scenario.expectedFee);
      expect(newCycles).toBe(scenario.expectedNext);

      const metrics = await measureTx(evaluator, unsignedTx);
      expect(metrics.actions).toHaveLength(1);
      expect(metrics.actions[0].tag).toBe("SPEND");
    }
  });

  it("6. singleChargeTx late charge (30 min overdue) charges only 1 cycle & slides next_due", async () => {
    const overdueTime = NOW_MS - 30 * 60_000; // 3 full cycles late!
    const vault = makeVault({
      memberId: 3,
      paidCycles: 1,
      nextDue: overdueTime,
      lovelace: 40_000_000n,
      nowMs: NOW_MS,
    });
    const providerUtxo = makeWalletUtxo(PROVIDER_ADDRESS, 20_000_000n, [], 51);
    const collateral = makeCollateralUtxo(PROVIDER_ADDRESS, 52);
    const { evaluator, createTxBuilder } = createOfflineEnv([
      vault.utxo,
      providerUtxo,
      collateral,
    ]);
    const wallet = createMockWallet([providerUtxo], [collateral], PROVIDER_ADDRESS);

    const { unsignedTx, feeCharged, newCycles, newNextDue } = await singleChargeTx(
      createTxBuilder(),
      wallet,
      TEST_CONFIG,
      vault,
      NOW_MS
    );

    expect(feeCharged).toBe(10_000_000n);
    expect(newCycles).toBe(2); // ONLY 1 cycle charged, NOT 4!
    expect(newNextDue).toBeGreaterThan(NOW_MS + DEFAULT_CYCLE_DURATION_MS - 15_000);

    const metrics = await measureTx(evaluator, unsignedTx);
    expect(metrics.actions).toHaveLength(1);
  });

  it("7. cancelTx burns BOTH CIP-68 (100) + (222) and refunds Vault ADA", async () => {
    const vault = makeVault({
      memberId: 4,
      paidCycles: 3,
      nextDue: NOW_MS + 100_000,
      lovelace: 25_000_000n,
      nowMs: NOW_MS,
    });
    const userNftUtxo = makeUserNftUtxo(SUBSCRIBER_ADDRESS, 4, 61);
    const adaUtxo = makeWalletUtxo(SUBSCRIBER_ADDRESS, 10_000_000n, [], 62);
    const collateral = makeCollateralUtxo(SUBSCRIBER_ADDRESS, 63);
    const { evaluator, createTxBuilder } = createOfflineEnv([
      vault.utxo,
      userNftUtxo,
      adaUtxo,
      collateral,
    ]);
    const wallet = createMockWallet([userNftUtxo, adaUtxo], [collateral], SUBSCRIBER_ADDRESS);

    const unsignedTx = await cancelTx(createTxBuilder(), wallet, TEST_CONFIG, vault);
    const metrics = await measureTx(evaluator, unsignedTx);
    expect(metrics.actions.some((a) => a.tag === "SPEND")).toBe(true);
    expect(metrics.actions.some((a) => a.tag === "MINT")).toBe(true);
  });

  it("8. batchCollectTx (Withdraw-Zero) collects 3 mixed-tier Vaults passed in SCRAMBLED order", async () => {
    // Pass in reverse txSeed order to verify canonical sorting aligns O(N) lockstep!
    const vGold = makeVault({
      memberId: 3,
      paidCycles: 5, // Cycle 6 -> Gold (8 ADA)
      nextDue: NOW_MS - 120_000,
      lovelace: 20_000_000n,
      txSeed: 903,
      nowMs: NOW_MS,
    });
    const vBronze = makeVault({
      memberId: 1,
      paidCycles: 1, // Cycle 2 -> Bronze (10 ADA)
      nextDue: NOW_MS - 15_000,
      lovelace: 25_000_000n,
      txSeed: 901,
      nowMs: NOW_MS,
    });
    const vSilver = makeVault({
      memberId: 2,
      paidCycles: 2, // Cycle 3 -> Silver (9 ADA)
      nextDue: NOW_MS - 60_000,
      lovelace: 22_000_000n,
      txSeed: 902,
      nowMs: NOW_MS,
    });

    const providerUtxo = makeWalletUtxo(PROVIDER_ADDRESS, 30_000_000n, [], 71);
    const collateral = makeCollateralUtxo(PROVIDER_ADDRESS, 72);
    const { evaluator, createTxBuilder } = createOfflineEnv([
      vGold.utxo,
      vBronze.utxo,
      vSilver.utxo,
      providerUtxo,
      collateral,
    ]);
    const wallet = createMockWallet([providerUtxo], [collateral], PROVIDER_ADDRESS);

    const { unsignedTx, totalFeeLovelace, chargedCount } = await batchCollectTx(
      createTxBuilder(),
      wallet,
      TEST_CONFIG,
      [vGold, vBronze, vSilver], // intentionally scrambled!
      NOW_MS
    );

    expect(chargedCount).toBe(3);
    expect(totalFeeLovelace).toBe(27_000_000n); // 10 + 9 + 8 ADA

    const metrics = await measureTx(evaluator, unsignedTx);
    // 3x SPEND (BatchCharge) + 1x REWARD (Withdraw-Zero central validator)
    expect(metrics.actions.filter((a) => a.tag === "SPEND")).toHaveLength(3);
    expect(metrics.actions.filter((a) => a.tag === "REWARD")).toHaveLength(1);
    expect(metrics.totalMem).toBeLessThanOrEqual(Number(DEFAULT_PROTOCOL_PARAMETERS.maxTxExMem));
    expect(metrics.totalSteps).toBeLessThanOrEqual(Number(DEFAULT_PROTOCOL_PARAMETERS.maxTxExSteps));
  });

  it("9. inline-script fallback mode also succeeds when Ref Scripts are omitted", async () => {
    const vault = makeVault(
      {
        memberId: 1,
        paidCycles: 1,
        nextDue: NOW_MS - 5_000,
        lovelace: 25_000_000n,
        nowMs: NOW_MS,
      },
      TEST_CONFIG_INLINE
    );
    const providerUtxo = makeWalletUtxo(PROVIDER_ADDRESS, 20_000_000n, [], 81);
    const collateral = makeCollateralUtxo(PROVIDER_ADDRESS, 82);
    const { evaluator, createTxBuilder } = createOfflineEnv(
      [vault.utxo, providerUtxo, collateral],
      false
    );
    const wallet = createMockWallet([providerUtxo], [collateral], PROVIDER_ADDRESS);

    const { unsignedTx } = await singleChargeTx(
      createTxBuilder(),
      wallet,
      TEST_CONFIG_INLINE,
      vault,
      NOW_MS
    );
    const metrics = await measureTx(evaluator, unsignedTx);
    expect(metrics.actions).toHaveLength(1);
  });

  it("10. Off-chain guards block early charge, low balance (< fee + min-UTxO), and missing User NFT", async () => {
    const earlyVault = makeVault({
      memberId: 1,
      paidCycles: 1,
      nextDue: NOW_MS + 60_000,
      lovelace: 30_000_000n,
      nowMs: NOW_MS,
    });
    const lowBalanceVault = makeVault({
      memberId: 2,
      paidCycles: 1,
      nextDue: NOW_MS - 10_000,
      lovelace: 11_500_000n, // < 10 ADA fee + 2 ADA min-UTxO
      nowMs: NOW_MS,
    });
    const walletUtxo = makeWalletUtxo(PROVIDER_ADDRESS, 50_000_000n, [], 91);
    const collateral = makeCollateralUtxo(PROVIDER_ADDRESS, 92);
    const { createTxBuilder } = createOfflineEnv([
      earlyVault.utxo,
      lowBalanceVault.utxo,
      walletUtxo,
      collateral,
    ]);
    const wallet = createMockWallet([walletUtxo], [collateral], PROVIDER_ADDRESS);

    await expect(
      singleChargeTx(createTxBuilder(), wallet, TEST_CONFIG, earlyVault, NOW_MS)
    ).rejects.toThrow("chưa đến hạn");

    await expect(
      singleChargeTx(createTxBuilder(), wallet, TEST_CONFIG, lowBalanceVault, NOW_MS)
    ).rejects.toThrow("thiếu số dư");

    await expect(
      cancelTx(createTxBuilder(), wallet, TEST_CONFIG, earlyVault)
    ).rejects.toThrow("không nắm giữ thẻ hội viên");
  });

  it("11. Real Plutus V3 VM rejects a raw Double Satisfaction Batch Collect attack (underpaid Provider)", async () => {
    const v1 = makeVault({ memberId: 1, paidCycles: 1, nextDue: NOW_MS - 30_000, lovelace: 25_000_000n, txSeed: 951, nowMs: NOW_MS });
    const v2 = makeVault({ memberId: 2, paidCycles: 2, nextDue: NOW_MS - 30_000, lovelace: 22_000_000n, txSeed: 952, nowMs: NOW_MS });
    const attackerUtxo = makeWalletUtxo(HELPER_ADDRESS, 20_000_000n, [], 953);
    const col = makeCollateralUtxo(PROVIDER_ADDRESS, 954);
    const { evaluator, fetcher } = createOfflineEnv([v1.utxo, v2.utxo, attackerUtxo, col]);

    const { validFromSlot, validToSlot, exactValidToMs } = computeSlotWindow(NOW_MS, {
      minValidFromMs: NOW_MS - 30_000,
    });
    const newDue = exactValidToMs + DEFAULT_CYCLE_DURATION_MS;

    const rawTb = new (await import("@meshsdk/core")).MeshTxBuilder({ fetcher, evaluator });
    await expect(
      rawTb
        .spendingPlutusScriptV3()
        .txIn(v1.utxo.input.txHash, v1.utxo.input.outputIndex, v1.utxo.output.amount, v1.utxo.output.address)
        .txInInlineDatumPresent()
        .spendingTxInReference(TEST_CONFIG.vaultRefScript!.txHash, TEST_CONFIG.vaultRefScript!.outputIndex, String(TEST_CONFIG.vaultCbor.length / 2), TEST_CONFIG.vaultPolicyId)
        .txInRedeemerValue(mConStr2([]))
        .spendingPlutusScriptV3()
        .txIn(v2.utxo.input.txHash, v2.utxo.input.outputIndex, v2.utxo.output.amount, v2.utxo.output.address)
        .txInInlineDatumPresent()
        .spendingTxInReference(TEST_CONFIG.vaultRefScript!.txHash, TEST_CONFIG.vaultRefScript!.outputIndex, String(TEST_CONFIG.vaultCbor.length / 2), TEST_CONFIG.vaultPolicyId)
        .txInRedeemerValue(mConStr2([]))
        .txOut(TEST_CONFIG.vaultAddress, [{ unit: "lovelace", quantity: "15000000" }, { unit: v1.refAssetUnit, quantity: "1" }])
        .txOutInlineDatumValue(buildVaultDatumJson(1, 2, newDue), "JSON")
        .txOut(TEST_CONFIG.vaultAddress, [{ unit: "lovelace", quantity: "13000000" }, { unit: v2.refAssetUnit, quantity: "1" }])
        .txOutInlineDatumValue(buildVaultDatumJson(2, 3, newDue), "JSON")
        // ATTACK: 19 ADA owed to Provider (10 + 9), only sends 10 ADA to Provider and steals 9 ADA to HELPER_ADDRESS!
        .txOut(PROVIDER_ADDRESS, [{ unit: "lovelace", quantity: "10000000" }])
        .withdrawalPlutusScriptV3()
        .withdrawal(TEST_CONFIG.vaultRewardAddress, "0")
        .withdrawalTxInReference(TEST_CONFIG.vaultRefScript!.txHash, TEST_CONFIG.vaultRefScript!.outputIndex, String(TEST_CONFIG.vaultCbor.length / 2), TEST_CONFIG.vaultPolicyId)
        .withdrawalRedeemerValue(mConStr0([]))
        .invalidBefore(validFromSlot)
        .invalidHereafter(validToSlot)
        .requiredSignerHash(TEST_CONFIG.providerPubKeyHash)
        .txInCollateral(col.input.txHash, col.input.outputIndex, col.output.amount, col.output.address)
        .changeAddress(HELPER_ADDRESS)
        .selectUtxosFrom([attackerUtxo])
        .setNetwork(NETWORK_NAME)
        .complete()
    ).rejects.toThrow(/Reward\[0\] failed/);
  });

  it("12. Real Plutus V3 VM rejects a raw Early SingleCharge attack (before next_due)", async () => {
    const futureDue = NOW_MS + 120_000;
    const vault = makeVault({ memberId: 5, paidCycles: 1, nextDue: futureDue, lovelace: 25_000_000n, txSeed: 961, nowMs: NOW_MS });
    const pUtxo = makeWalletUtxo(PROVIDER_ADDRESS, 20_000_000n, [], 962);
    const col = makeCollateralUtxo(PROVIDER_ADDRESS, 963);
    const { evaluator, fetcher } = createOfflineEnv([vault.utxo, pUtxo, col]);

    const { validFromSlot, validToSlot, exactValidToMs } = computeSlotWindow(NOW_MS);
    const newDue = exactValidToMs + DEFAULT_CYCLE_DURATION_MS;

    const rawTb = new (await import("@meshsdk/core")).MeshTxBuilder({ fetcher, evaluator });
    await expect(
      rawTb
        .spendingPlutusScriptV3()
        .txIn(vault.utxo.input.txHash, vault.utxo.input.outputIndex, vault.utxo.output.amount, vault.utxo.output.address)
        .txInInlineDatumPresent()
        .spendingTxInReference(TEST_CONFIG.vaultRefScript!.txHash, TEST_CONFIG.vaultRefScript!.outputIndex, String(TEST_CONFIG.vaultCbor.length / 2), TEST_CONFIG.vaultPolicyId)
        .txInRedeemerValue(mConStr1([]))
        .txOut(TEST_CONFIG.vaultAddress, [{ unit: "lovelace", quantity: "15000000" }, { unit: vault.refAssetUnit, quantity: "1" }])
        .txOutInlineDatumValue(buildVaultDatumJson(5, 2, newDue), "JSON")
        .txOut(PROVIDER_ADDRESS, [{ unit: "lovelace", quantity: "10000000" }])
        .invalidBefore(validFromSlot)
        .invalidHereafter(validToSlot)
        .requiredSignerHash(TEST_CONFIG.providerPubKeyHash)
        .txInCollateral(col.input.txHash, col.input.outputIndex, col.output.amount, col.output.address)
        .changeAddress(PROVIDER_ADDRESS)
        .selectUtxosFrom([pUtxo])
        .setNetwork(NETWORK_NAME)
        .complete()
    ).rejects.toThrow(/Spend\[0\] failed/);
  });
});
