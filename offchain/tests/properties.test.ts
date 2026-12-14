import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_BASE_FEE_LOVELACE,
  MIN_VAULT_LOVELACE,
  batchCollectTx,
  buildVaultDatumCbor,
  calculateCycleFee,
  classifyVaultStatus,
  estimateRemainingCycles,
  parseVaultDatum,
  singleChargeTx,
} from "../src";
import {
  DEFAULT_PROTOCOL_PARAMETERS,
  PROVIDER_ADDRESS,
  TEST_CONFIG,
  createMockWallet,
  createOfflineEnv,
  makeCollateralUtxo,
  makeVault,
  makeWalletUtxo,
  measureTx,
} from "./helpers/offline-env";

const NOW_MS = 1_765_000_000_000;

describe("Off-Chain Property-Based Tests (fast-check + OfflineEvaluatorScalus)", () => {
  it("[P1] calculateCycleFee obeys Bronze(0%)/Silver(10%)/Gold(20%) & monotonicity", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 500 }), (cycle) => {
        const fee = calculateCycleFee(cycle, DEFAULT_BASE_FEE_LOVELACE);
        const nextFee = calculateCycleFee(cycle + 1, DEFAULT_BASE_FEE_LOVELACE);
        if (cycle <= 2) expect(fee).toBe(10_000_000n);
        else if (cycle <= 5) expect(fee).toBe(9_000_000n);
        else expect(fee).toBe(8_000_000n);
        return nextFee <= fee && fee > 0n;
      }),
      { numRuns: 300 }
    );
  });

  it("[P2] CIP-68 VaultDatum serialize -> parse round-trip preserves all fields", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000 }),
        fc.integer({ min: 1, max: 100 }),
        fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 }),
        (memberId, paidCycles, nextDue) => {
          const cbor = buildVaultDatumCbor(memberId, paidCycles, nextDue);
          const parsed = parseVaultDatum(cbor);
          const expectedTier =
            paidCycles >= 6 ? "Gold" : paidCycles >= 3 ? "Silver" : "Bronze";
          return (
            parsed.memberId === memberId &&
            parsed.paidCycles === paidCycles &&
            parsed.nextDue === nextDue &&
            parsed.tier === expectedTier &&
            parsed.name === `Member #${memberId}`
          );
        }
      ),
      { numRuns: 200 }
    );
  });

  it("[P3] classifyVaultStatus agrees with estimateRemainingCycles on sufficiency boundary", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 2_000_000n, max: 200_000_000n }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: -3_600_000, max: 3_600_000 }),
        (lovelace, paidCycles, dueOffsetMs) => {
          const nextDue = NOW_MS + dueOffsetMs;
          const status = classifyVaultStatus(lovelace, paidCycles, nextDue, NOW_MS);
          const cyclesLeft = estimateRemainingCycles(lovelace, paidCycles);

          if (dueOffsetMs > 0) return status === "ACTIVE";
          if (cyclesLeft >= 1) return status === "DUE_READY";
          return status === "DUE_LOW_BALANCE";
        }
      ),
      { numRuns: 300 }
    );
  });

  it("[P4] singleChargeTx passes REAL Plutus V3 VM for random tiers, budgets & late delays", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 999 }),
        fc.integer({ min: 1, max: 15 }),
        fc.bigInt({ min: 0n, max: 80_000_000n }),
        fc.integer({ min: 0, max: 7_200_000 }),
        async (memberId, paidCycles, extraAda, lateDelayMs) => {
          const nextFee = calculateCycleFee(paidCycles + 1);
          const lovelace = nextFee + MIN_VAULT_LOVELACE + extraAda;
          const dueTime = NOW_MS - lateDelayMs - 15_000;

          const vault = makeVault({
            memberId,
            paidCycles,
            nextDue: dueTime,
            lovelace,
            nowMs: NOW_MS,
          });
          const pUtxo = makeWalletUtxo(PROVIDER_ADDRESS, 25_000_000n, [], 801);
          const col = makeCollateralUtxo(PROVIDER_ADDRESS, 802);
          const { evaluator, createTxBuilder } = createOfflineEnv([vault.utxo, pUtxo, col]);
          const wallet = createMockWallet([pUtxo], [col], PROVIDER_ADDRESS);

          const { unsignedTx, feeCharged } = await singleChargeTx(
            createTxBuilder(),
            wallet,
            TEST_CONFIG,
            vault,
            NOW_MS
          );

          expect(feeCharged).toBe(nextFee);
          const metrics = await measureTx(evaluator, unsignedTx);
          expect(metrics.actions).toHaveLength(1);
          expect(metrics.totalMem).toBeLessThanOrEqual(Number(DEFAULT_PROTOCOL_PARAMETERS.maxTxExMem));
        }
      ),
      { numRuns: 25 }
    );
  });

  it("[P5] batchCollectTx passes REAL Plutus V3 VM for random 3-Vault mixed tiers & scrambled order", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 12 }),
        fc.boolean(),
        async (c1, c2, c3, reverseOrder) => {
          const vaults = [c1, c2, c3].map((paidCycles, idx) => {
            const fee = calculateCycleFee(paidCycles + 1);
            return makeVault({
              memberId: idx + 1,
              paidCycles,
              nextDue: NOW_MS - 30_000 - idx * 10_000,
              lovelace: fee + MIN_VAULT_LOVELACE + 5_000_000n,
              txSeed: 2000 + idx,
              nowMs: NOW_MS,
            });
          });

          const orderedInput = reverseOrder ? [...vaults].reverse() : vaults;
          const pUtxo = makeWalletUtxo(PROVIDER_ADDRESS, 30_000_000n, [], 850);
          const col = makeCollateralUtxo(PROVIDER_ADDRESS, 851);
          const { evaluator, createTxBuilder } = createOfflineEnv([
            ...vaults.map((v) => v.utxo),
            pUtxo,
            col,
          ]);
          const wallet = createMockWallet([pUtxo], [col], PROVIDER_ADDRESS);

          const expectedTotal =
            calculateCycleFee(c1 + 1) +
            calculateCycleFee(c2 + 1) +
            calculateCycleFee(c3 + 1);

          const { unsignedTx, totalFeeLovelace } = await batchCollectTx(
            createTxBuilder(),
            wallet,
            TEST_CONFIG,
            orderedInput,
            NOW_MS
          );

          expect(totalFeeLovelace).toBe(expectedTotal);
          const metrics = await measureTx(evaluator, unsignedTx);
          expect(metrics.actions.filter((a) => a.tag === "SPEND")).toHaveLength(3);
          expect(metrics.actions.filter((a) => a.tag === "REWARD")).toHaveLength(1);
        }
      ),
      { numRuns: 20 }
    );
  });
});
