import { describe, expect, it } from "vitest";
import {
  batchCollectTx,
  cancelTx,
  singleChargeTx,
  subscribeTx,
  topUpTx,
} from "../src";
import {
  DEFAULT_PROTOCOL_PARAMETERS,
  PROVIDER_ADDRESS,
  SUBSCRIBER_ADDRESS,
  TEST_CONFIG,
  createMockWallet,
  createOfflineEnv,
  makeCollateralUtxo,
  makeOracleState,
  makeUserNftUtxo,
  makeVault,
  makeWalletUtxo,
  measureTx,
} from "./helpers/offline-env";

const NOW_MS = 1_765_000_000_000;

describe("ExUnits, Tx Size & Fee Benchmark (Plutus V3 + CIP-33 Ref Scripts + Withdraw-Zero)", () => {
  it("benchmarks all core transactions and Batch Collect scaling (N = 1, 3, 5, 10, 15)", async () => {
    const rows: Array<{
      name: string;
      mem: number;
      steps: number;
      bytes: number;
      feeAda: string;
      memPct: string;
      stepsPct: string;
    }> = [];

    const maxMem = Number(DEFAULT_PROTOCOL_PARAMETERS.maxTxExMem);
    const maxSteps = Number(DEFAULT_PROTOCOL_PARAMETERS.maxTxExSteps);
    const maxBytes = Number(DEFAULT_PROTOCOL_PARAMETERS.maxTxSize);

    const record = (name: string, m: Awaited<ReturnType<typeof measureTx>>) => {
      expect(m.totalMem).toBeLessThanOrEqual(maxMem);
      expect(m.totalSteps).toBeLessThanOrEqual(maxSteps);
      expect(m.txBytes).toBeLessThanOrEqual(maxBytes);
      rows.push({
        name,
        mem: m.totalMem,
        steps: m.totalSteps,
        bytes: m.txBytes,
        feeAda: (m.feeLovelace / 1_000_000).toFixed(6),
        memPct: ((m.totalMem / maxMem) * 100).toFixed(2) + "%",
        stepsPct: ((m.totalSteps / maxSteps) * 100).toFixed(2) + "%",
      });
    };

    // Subscribe
    {
      const oracle = makeOracleState(1, 10);
      const u = makeWalletUtxo(SUBSCRIBER_ADDRESS, 80_000_000n, [], 11);
      const col = makeCollateralUtxo(SUBSCRIBER_ADDRESS, 12);
      const { evaluator, createTxBuilder } = createOfflineEnv([oracle.utxo, u, col]);
      const wallet = createMockWallet([u], [col], SUBSCRIBER_ADDRESS);
      const { unsignedTx } = await subscribeTx(
        createTxBuilder(),
        wallet,
        TEST_CONFIG,
        oracle,
        30_000_000n,
        NOW_MS
      );
      record("Subscribe", await measureTx(evaluator, unsignedTx));
    }

    // TopUp
    {
      const v = makeVault({ memberId: 1, paidCycles: 1, nextDue: NOW_MS + 300_000, lovelace: 20_000_000n, nowMs: NOW_MS });
      const u = makeWalletUtxo(SUBSCRIBER_ADDRESS, 50_000_000n, [], 21);
      const col = makeCollateralUtxo(SUBSCRIBER_ADDRESS, 22);
      const { evaluator, createTxBuilder } = createOfflineEnv([v.utxo, u, col]);
      const wallet = createMockWallet([u], [col], SUBSCRIBER_ADDRESS);
      const tx = await topUpTx(createTxBuilder(), wallet, TEST_CONFIG, v, 15_000_000n);
      record("TopUp", await measureTx(evaluator, tx));
    }

    // Cancel
    {
      const v = makeVault({ memberId: 1, paidCycles: 2, nextDue: NOW_MS + 300_000, lovelace: 20_000_000n, nowMs: NOW_MS });
      const nft = makeUserNftUtxo(SUBSCRIBER_ADDRESS, 1, 31);
      const u = makeWalletUtxo(SUBSCRIBER_ADDRESS, 10_000_000n, [], 32);
      const col = makeCollateralUtxo(SUBSCRIBER_ADDRESS, 33);
      const { evaluator, createTxBuilder } = createOfflineEnv([v.utxo, nft, u, col]);
      const wallet = createMockWallet([nft, u], [col], SUBSCRIBER_ADDRESS);
      const tx = await cancelTx(createTxBuilder(), wallet, TEST_CONFIG, v);
      record("Cancel", await measureTx(evaluator, tx));
    }

    // SingleCharge
    {
      const v = makeVault({ memberId: 1, paidCycles: 2, nextDue: NOW_MS - 5_000, lovelace: 30_000_000n, nowMs: NOW_MS });
      const u = makeWalletUtxo(PROVIDER_ADDRESS, 20_000_000n, [], 41);
      const col = makeCollateralUtxo(PROVIDER_ADDRESS, 42);
      const { evaluator, createTxBuilder } = createOfflineEnv([v.utxo, u, col]);
      const wallet = createMockWallet([u], [col], PROVIDER_ADDRESS);
      const { unsignedTx } = await singleChargeTx(createTxBuilder(), wallet, TEST_CONFIG, v, NOW_MS);
      record("SingleCharge (1)", await measureTx(evaluator, unsignedTx));
    }

    // Batch Collect scaling: N = 3, 5, 10, 15, 25, 30
    for (const batchSize of [3, 5, 10, 15, 25, 30]) {
      const vaults = Array.from({ length: batchSize }, (_, idx) => {
        const tiers = [1, 2, 5]; // Bronze, Silver upgrade, Gold upgrade
        return makeVault({
          memberId: idx + 1,
          paidCycles: tiers[idx % 3],
          nextDue: NOW_MS - (idx + 1) * 5_000,
          lovelace: 30_000_000n,
          txSeed: 1000 + idx,
          nowMs: NOW_MS,
        });
      });
      const u = makeWalletUtxo(PROVIDER_ADDRESS, 50_000_000n, [], 500 + batchSize);
      const col = makeCollateralUtxo(PROVIDER_ADDRESS, 600 + batchSize);
      const { evaluator, createTxBuilder } = createOfflineEnv([
        ...vaults.map((v) => v.utxo),
        u,
        col,
      ]);
      const wallet = createMockWallet([u], [col], PROVIDER_ADDRESS);

      const { unsignedTx } = await batchCollectTx(
        createTxBuilder(),
        wallet,
        TEST_CONFIG,
        vaults,
        NOW_MS
      );
      record(`BatchCollect (${batchSize})`, await measureTx(evaluator, unsignedTx));
    }

    console.table(rows);
    expect(rows.length).toBe(10);
  });
});
