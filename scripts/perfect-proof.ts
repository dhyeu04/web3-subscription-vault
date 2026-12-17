import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { BlockfrostProvider, MeshTxBuilder, MeshWallet } from "@meshsdk/core";
import {
  DEFAULT_BASE_FEE_LOVELACE,
  DEFAULT_CYCLE_DURATION_MS,
  MIN_VAULT_LOVELACE,
  NETWORK_ID,
  batchCollectTx,
  buildProtocolConfig,
  fetchOracleState,
  fetchVaultByMemberId,
  parseRefUtxoString,
  singleChargeTx,
  subscribeTx,
  topUpTx,
} from "@subvault/offchain";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

interface DetailedTxMetric {
  label: string;
  txHash: string;
  feeAda: string;
  sizeBytes: number;
  totalMem: number;
  totalSteps: number;
  blockTime: number;
  delayAfterDueSec?: number;
  redeemers: Array<{ purpose: string; mem: number; steps: number }>;
}

async function getChainNowMs(provider: BlockfrostProvider): Promise<number> {
  const latest = await provider.fetchLatestBlock();
  return Number(latest.time) * 1000;
}

async function waitUntilChainTime(
  provider: BlockfrostProvider,
  targetMs: number,
  reason: string
): Promise<number> {
  while (true) {
    const chainNow = await getChainNowMs(provider);
    const diff = targetMs - chainNow;
    if (diff <= 0) return chainNow;
    const waitMs = Math.min(diff + 5_000, 30_000);
    console.log(
      `⏰ [${reason}] Chờ Preprod tip đạt hạn (còn ~${Math.ceil(diff / 1000)}s)...`
    );
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

async function withRetry<T>(label: string, fn: () => Promise<T>, maxAttempts = 4): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt === maxAttempts) throw err;
      console.warn(`⚠️  [${label}] Lần ${attempt} gặp lỗi (${msg.slice(0, 140)}). Thử lại sau 10s...`);
      await new Promise((r) => setTimeout(r, 10_000));
    }
  }
  throw new Error("Unreachable");
}

async function waitAndMeasure(
  provider: BlockfrostProvider,
  baseUrl: string,
  headers: Record<string, string>,
  txHash: string,
  label: string,
  expectedDueMs?: number
): Promise<DetailedTxMetric> {
  console.log(`⏳ [${label}] Đang chờ xác nhận Preprod: ${txHash}`);
  for (let i = 0; i < 60; i++) {
    try {
      const info = await provider.fetchTxInfo(txHash);
      const redRes = await fetch(`${baseUrl}/txs/${txHash}/redeemers`, { headers });
      const reds = (redRes.ok ? await redRes.json() : []) as Array<{
        purpose: string;
        unit_mem: string;
        unit_steps: string;
      }>;
      const totalMem = reds.reduce((s, r) => s + Number(r.unit_mem || 0), 0);
      const totalSteps = reds.reduce((s, r) => s + Number(r.unit_steps || 0), 0);
      const feeAda = (Number(info.fees) / 1_000_000).toFixed(6);
      const sizeBytes = Number(info.size || 0);
      const blockTime = Number(info.block_time || 0);
      const delayAfterDueSec =
        expectedDueMs !== undefined && blockTime > 0
          ? Math.round((blockTime * 1000 - expectedDueMs) / 1000)
          : undefined;
      console.log(
        `✅ [${label}] Fee=${feeAda} ADA | Size=${sizeBytes}B | Mem=${totalMem} | Steps=${totalSteps}${
          delayAfterDueSec !== undefined ? ` | Delay=+${delayAfterDueSec}s` : ""
        }\n   https://preprod.cardanoscan.io/transaction/${txHash}\n`
      );
      return {
        label,
        txHash,
        feeAda,
        sizeBytes,
        totalMem,
        totalSteps,
        blockTime,
        delayAfterDueSec,
        redeemers: reds.map((r) => ({
          purpose: r.purpose,
          mem: Number(r.unit_mem || 0),
          steps: Number(r.unit_steps || 0),
        })),
      };
    } catch {
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
  throw new Error(`Timeout chờ xác nhận ${label}: ${txHash}`);
}

/**
 * Generates ultra-clean On-Time (<90s after next_due) Preprod proofs using Preprod on-chain block time:
 * 1. Single Charge ON-TIME + Silver -> Gold Tier Upgrade (Member #1: Cycle 5 -> Cycle 6, 8 ADA, -20%)
 * 2. Batch Collect ON-TIME across ALL 3 TIERS simultaneously:
 *    - Member #1 (Gold   -20%:  8 ADA)
 *    - Member #2 (Silver -10%:  9 ADA)
 *    - New Member (Bronze  0%: 10 ADA)
 *    Total = 27 ADA in 1 Withdraw-Zero Tx!
 */
async function main() {
  const apiKey = process.env.BLOCKFROST_API_KEY?.trim();
  const providerWords = process.env.PROVIDER_MNEMONIC?.trim().split(/\s+/).filter(Boolean) ?? [];
  const rawSubWords = process.env.SUBSCRIBER_MNEMONIC?.trim().split(/\s+/).filter(Boolean) ?? [];
  const subWords = rawSubWords.length > 0 ? rawSubWords : providerWords;

  if (!apiKey || ![12, 15, 24].includes(providerWords.length)) {
    throw new Error("Kiểm tra BLOCKFROST_API_KEY và PROVIDER_MNEMONIC trong scripts/.env");
  }

  const baseUrl = apiKey.startsWith("http")
    ? apiKey.replace(/\/+$/, "")
    : "https://cardano-preprod.blockfrost.io/api/v0";
  const headers: Record<string, string> = apiKey.startsWith("http")
    ? {}
    : { project_id: apiKey };

  const deploymentPath = path.resolve(process.cwd(), "deployment.json");
  if (!fs.existsSync(deploymentPath)) {
    throw new Error("Chưa có scripts/deployment.json — hãy chạy `npm run setup:protocol` trước.");
  }
  const deployment = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));
  const [seedHash, seedIdx] = deployment.oracleSeedUtxo.split("#");

  const provider = new BlockfrostProvider(apiKey);
  const providerWallet = new MeshWallet({
    networkId: NETWORK_ID,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: providerWords },
  });
  const subWallet = new MeshWallet({
    networkId: NETWORK_ID,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: subWords },
  });
  await Promise.all([providerWallet.init(), subWallet.init()]);

  const config = buildProtocolConfig({
    oracleSeedUtxo: { txHash: seedHash, outputIndex: Number(seedIdx) },
    providerAddress: deployment.providerAddress,
    cycleDurationMs: DEFAULT_CYCLE_DURATION_MS,
    baseFeeLovelace: DEFAULT_BASE_FEE_LOVELACE,
    oracleRefScript: parseRefUtxoString(deployment.oracleRefUtxo),
    vaultRefScript: parseRefUtxoString(deployment.vaultRefUtxo),
  });

  const metrics: DetailedTxMetric[] = [];

  // Phase 1: Advance Member #1 to Cycle 5 (already Cycle 5 -> goes straight to Phase 2!)
  let v1 = await fetchVaultByMemberId(provider, config, 1);
  if (!v1) throw new Error("Không tìm thấy Member #1.");
  if (v1.lovelace < 18_000_000n) {
    const hash = await withRetry("Prep TopUp #1", async () => {
      const freshV1 = (await fetchVaultByMemberId(provider, config, 1))!;
      const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
      const tx = await topUpTx(tb, subWallet, config, freshV1, 20_000_000n);
      return subWallet.submitTx(await subWallet.signTx(tx));
    });
    await waitAndMeasure(provider, baseUrl, headers, hash, "Prep TopUp Member #1");
    v1 = (await fetchVaultByMemberId(provider, config, 1))!;
  }
  if (v1.paidCycles < 5) {
    await waitUntilChainTime(provider, v1.nextDue + 5_000, "Prep Charge Member #1 to Cycle 5");
    const hash = await withRetry("Prep Charge #1 -> Cycle 5", async () => {
      const [freshV1, chainNow] = await Promise.all([
        fetchVaultByMemberId(provider, config, 1),
        getChainNowMs(provider),
      ]);
      const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
      const { unsignedTx } = await singleChargeTx(tb, providerWallet, config, freshV1!, chainNow);
      return providerWallet.submitTx(await providerWallet.signTx(unsignedTx));
    });
    await waitAndMeasure(provider, baseUrl, headers, hash, "Prep Member #1 -> Cycle 5");
    v1 = (await fetchVaultByMemberId(provider, config, 1))!;
  }

  // Phase 2: Wait until Preprod tip reaches Member #1 next_due -> ON-TIME SingleCharge Silver -> Gold (8 ADA)
  const v1DueForGold = v1.nextDue;
  await waitUntilChainTime(
    provider,
    v1DueForGold + 5_000,
    "ON-TIME SingleCharge Member #1 -> Gold Upgrade (8 ADA)"
  );
  {
    const m = await withRetry("SingleCharge Gold Upgrade", async () => {
      const [freshV1, chainNow] = await Promise.all([
        fetchVaultByMemberId(provider, config, 1),
        getChainNowMs(provider),
      ]);
      const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
      const { unsignedTx } = await singleChargeTx(tb, providerWallet, config, freshV1!, chainNow);
      const hash = await providerWallet.submitTx(await providerWallet.signTx(unsignedTx));
      return waitAndMeasure(
        provider,
        baseUrl,
        headers,
        hash,
        "SingleCharge ON-TIME Gold Upgrade (Member #1 Cycle 5->6, 8 ADA)",
        v1DueForGold
      );
    });
    metrics.push(m);
  }

  // Phase 3: Align Member #2 (Silver) and a fresh Bronze Member to become due right alongside Member #1 (Gold)
  let v2 = await fetchVaultByMemberId(provider, config, 2);
  if (!v2) throw new Error("Không tìm thấy Member #2.");
  if (v2.lovelace < 22_000_000n) {
    const hash = await withRetry("Prep TopUp #2", async () => {
      const freshV2 = (await fetchVaultByMemberId(provider, config, 2))!;
      const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
      const tx = await topUpTx(tb, subWallet, config, freshV2, 18_000_000n);
      return subWallet.submitTx(await subWallet.signTx(tx));
    });
    await waitAndMeasure(provider, baseUrl, headers, hash, "Prep TopUp Member #2");
    v2 = (await fetchVaultByMemberId(provider, config, 2))!;
  }
  {
    await waitUntilChainTime(provider, v2.nextDue + 5_000, "Align Member #2 next_due");
    const hash = await withRetry("Align Member #2", async () => {
      const [freshV2, chainNow] = await Promise.all([
        fetchVaultByMemberId(provider, config, 2),
        getChainNowMs(provider),
      ]);
      const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
      const { unsignedTx } = await singleChargeTx(tb, providerWallet, config, freshV2!, chainNow);
      return providerWallet.submitTx(await providerWallet.signTx(unsignedTx));
    });
    await waitAndMeasure(provider, baseUrl, headers, hash, "Align Member #2 (Silver)");
  }

  let bronzeMemberId = 0;
  {
    const hash = await withRetry("Subscribe Bronze Member", async () => {
      const [oracle, chainNow] = await Promise.all([
        fetchOracleState(provider, config),
        getChainNowMs(provider),
      ]);
      if (!oracle) throw new Error("Không tìm thấy Oracle UTxO.");
      const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
      const { unsignedTx, memberId } = await subscribeTx(
        tb,
        subWallet,
        config,
        oracle,
        25_000_000n,
        chainNow
      );
      bronzeMemberId = memberId;
      return subWallet.submitTx(await subWallet.signTx(unsignedTx));
    });
    await waitAndMeasure(provider, baseUrl, headers, hash, `Subscribe Bronze Member #${bronzeMemberId}`);
  }

  // Phase 4: Wait until all 3 (Gold #1, Silver #2, Bronze #N) are due -> Execute ON-TIME 3-Tier Batch Collect!
  const [goldV, silverV, bronzeV] = await Promise.all([
    fetchVaultByMemberId(provider, config, 1),
    fetchVaultByMemberId(provider, config, 2),
    fetchVaultByMemberId(provider, config, bronzeMemberId),
  ]);
  if (!goldV || !silverV || !bronzeV) throw new Error("Thiếu 1 trong 3 Vault cho Batch Collect.");
  if (goldV.lovelace < 8_000_000n + MIN_VAULT_LOVELACE) {
    throw new Error("Member #1 không đủ số dư cho Gold charge.");
  }

  const maxDue = Math.max(goldV.nextDue, silverV.nextDue, bronzeV.nextDue);
  await waitUntilChainTime(
    provider,
    maxDue + 5_000,
    `ON-TIME 3-Tier Batch Collect (#1 Gold 8 + #2 Silver 9 + #${bronzeMemberId} Bronze 10 = 27 ADA)`
  );
  {
    const m = await withRetry("BatchCollect 3 Tiers", async () => {
      const [g, s, b, chainNow] = await Promise.all([
        fetchVaultByMemberId(provider, config, 1),
        fetchVaultByMemberId(provider, config, 2),
        fetchVaultByMemberId(provider, config, bronzeMemberId),
        getChainNowMs(provider),
      ]);
      if (!g || !s || !b) throw new Error("Không đọc lại được 3 Vault.");
      const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
      const { unsignedTx, totalFeeLovelace } = await batchCollectTx(
        tb,
        providerWallet,
        config,
        [g, s, b],
        chainNow
      );
      const totalAda = Number(totalFeeLovelace) / 1_000_000;
      const hash = await providerWallet.submitTx(await providerWallet.signTx(unsignedTx));
      return waitAndMeasure(
        provider,
        baseUrl,
        headers,
        hash,
        `BatchCollect ON-TIME 3 Tiers (#1 Gold 8 + #2 Silver 9 + #${bronzeMemberId} Bronze 10 = ${totalAda} ADA)`,
        maxDue
      );
    });
    metrics.push(m);
  }

  const outPath = path.resolve(process.cwd(), "perfect-proof-results.json");
  fs.writeFileSync(
    outPath,
    JSON.stringify({ bronzeMemberId, metrics }, null, 2)
  );
  console.log("\n🏆 KẾT QUẢ PREPROD ON-TIME & 3-TIER PROOF (saved to scripts/perfect-proof-results.json):");
  console.table(
    metrics.map((m) => ({
      label: m.label,
      txHash: m.txHash,
      feeAda: m.feeAda,
      sizeBytes: m.sizeBytes,
      totalMem: m.totalMem,
      totalSteps: m.totalSteps,
      delaySec: m.delayAfterDueSec,
    }))
  );
}

main().catch((err) => {
  console.error("❌ Script thất bại:", err);
  process.exit(1);
});
