import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { BlockfrostProvider, MeshTxBuilder, MeshWallet } from "@meshsdk/core";
import {
  DEFAULT_BASE_FEE_LOVELACE,
  DEFAULT_CYCLE_DURATION_MS,
  NETWORK_ID,
  batchCollectTx,
  buildProtocolConfig,
  cancelTx,
  fetchOracleState,
  fetchVaultByMemberId,
  parseRefUtxoString,
  singleChargeTx,
  subscribeTx,
  topUpTx,
} from "@subvault/offchain";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

interface TxMetric {
  label: string;
  txHash: string;
  feesLovelace?: string;
}

async function waitForTx(provider: BlockfrostProvider, txHash: string, label: string): Promise<TxMetric> {
  console.log(`⏳ [${label}] Chờ xác nhận: ${txHash}`);
  for (let i = 0; i < 60; i++) {
    try {
      const info = await provider.fetchTxInfo(txHash);
      console.log(`✅ [${label}] Confirmed! Fee: ${Number(info.fees) / 1_000_000} ADA`);
      console.log(`   https://preprod.cardanoscan.io/transaction/${txHash}\n`);
      return { label, txHash, feesLovelace: info.fees };
    } catch {
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
  throw new Error(`Timeout chờ xác nhận ${label}: ${txHash}`);
}

async function sleepUntil(targetMs: number, reason: string) {
  const diff = targetMs - Date.now();
  if (diff <= 0) return;
  const secs = Math.ceil(diff / 1000);
  console.log(`⏰ Chờ ${secs}s (${reason})...`);
  await new Promise((r) => setTimeout(r, diff));
}

/**
 * Automated Preprod E2E Demo Runner:
 * Produces ALL 6 required Preprod TxHashes for `README.md`:
 * 1. Subscribe (Members #1, #2, #3, #4)
 * 2. TopUp (Member #1)
 * 3. Cancel (Member #4)
 * 4. Single Charge On-Time + Tier Upgrade Bronze -> Silver (Member #1: Cycle 2 -> Cycle 3)
 * 5. Single Charge Late / Overdue (Member #2: waits > 1 cycle past due)
 * 6. Batch Collect (EXACTLY 3 due Vaults: Members #1, #2, #3 in 1 Withdraw-Zero Tx!)
 */
async function main() {
  const apiKey = process.env.BLOCKFROST_API_KEY?.trim();
  const providerWords = process.env.PROVIDER_MNEMONIC?.trim().split(/\s+/).filter(Boolean) ?? [];
  const rawSubWords =
    process.env.SUBSCRIBER_MNEMONIC?.trim().split(/\s+/).filter(Boolean) ?? [];
  const subWords = rawSubWords.length > 0 ? rawSubWords : providerWords;

  if (!apiKey || ![12, 15, 24].includes(providerWords.length)) {
    throw new Error("Kiểm tra BLOCKFROST_API_KEY và PROVIDER_MNEMONIC (12, 15 hoặc 24 từ) trong scripts/.env");
  }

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

  const metrics: TxMetric[] = [];
  const createdIds: number[] = [];

  // 1. Subscribe 4 members (Members #N .. #N+3)
  for (let i = 0; i < 4; i++) {
    const oracle = await fetchOracleState(provider, config);
    if (!oracle) throw new Error("Không tìm thấy Oracle UTxO.");
    const budget = i === 0 ? 45_000_000n : 35_000_000n;
    const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
    const { unsignedTx, memberId } = await subscribeTx(tb, subWallet, config, oracle, budget);
    const txHash = await subWallet.submitTx(await subWallet.signTx(unsignedTx));
    metrics.push(await waitForTx(provider, txHash, `Subscribe Member #${memberId}`));
    createdIds.push(memberId);
  }

  const [m1, m2, m3, m4] = createdIds;

  // 2. TopUp Member #1 (+15 ADA)
  {
    const v1 = await fetchVaultByMemberId(provider, config, m1);
    if (!v1) throw new Error(`Không tìm thấy Vault #${m1}`);
    const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
    const unsigned = await topUpTx(tb, subWallet, config, v1, 15_000_000n);
    const txHash = await subWallet.submitTx(await subWallet.signTx(unsigned));
    metrics.push(await waitForTx(provider, txHash, `TopUp Member #${m1} (+15 ADA)`));
  }

  // 3. Cancel Member #4 (burns 100 + 222 & refunds ADA)
  {
    const v4 = await fetchVaultByMemberId(provider, config, m4);
    if (!v4) throw new Error(`Không tìm thấy Vault #${m4}`);
    const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
    const unsigned = await cancelTx(tb, subWallet, config, v4);
    const txHash = await subWallet.submitTx(await subWallet.signTx(unsigned));
    metrics.push(await waitForTx(provider, txHash, `Cancel Member #${m4}`));
  }

  // 4. Single Charge On-Time for Member #1 (Cycle 2: 10 ADA) -> then Cycle 3 (Silver Upgrade: 9 ADA)
  for (const cycleLabel of ["Single Charge On-Time (Cycle 2 — Bronze 10 ADA)", "Single Charge Tier Upgrade (Cycle 3 — Silver 9 ADA)"]) {
    const v1 = await fetchVaultByMemberId(provider, config, m1);
    if (!v1) throw new Error(`Không tìm thấy Vault #${m1}`);
    await sleepUntil(v1.nextDue + 15_000, cycleLabel);
    const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
    const { unsignedTx } = await singleChargeTx(tb, providerWallet, config, v1);
    const txHash = await providerWallet.submitTx(await providerWallet.signTx(unsignedTx));
    metrics.push(await waitForTx(provider, txHash, `${cycleLabel} [Member #${m1}]`));
  }

  // 5. Single Charge Late (Member #2 is now > 1 full cycle overdue!)
  {
    const v2 = await fetchVaultByMemberId(provider, config, m2);
    if (!v2) throw new Error(`Không tìm thấy Vault #${m2}`);
    await sleepUntil(v2.nextDue + DEFAULT_CYCLE_DURATION_MS + 15_000, "Late Charge (>1 cycle overdue)");
    const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
    const { unsignedTx } = await singleChargeTx(tb, providerWallet, config, v2);
    const txHash = await providerWallet.submitTx(await providerWallet.signTx(unsignedTx));
    metrics.push(await waitForTx(provider, txHash, `Single Charge Late [Member #${m2}]`));
  }

  // 6. Batch Collect EXACTLY 3 due Vaults (Members #1, #2, #3 in 1 Withdraw-Zero Tx!)
  {
    const [v1, v2, v3] = await Promise.all([
      fetchVaultByMemberId(provider, config, m1),
      fetchVaultByMemberId(provider, config, m2),
      fetchVaultByMemberId(provider, config, m3),
    ]);
    if (!v1 || !v2 || !v3) throw new Error("Thiếu Vault cho Batch Collect 3 gói.");
    const latestDue = Math.max(v1.nextDue, v2.nextDue, v3.nextDue);
    await sleepUntil(latestDue + 15_000, "Batch Collect 3 Vaults (Withdraw-Zero)");

    const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
    const { unsignedTx, totalFeeLovelace } = await batchCollectTx(
      tb,
      providerWallet,
      config,
      [v1, v2, v3]
    );
    const txHash = await providerWallet.submitTx(await providerWallet.signTx(unsignedTx));
    metrics.push(
      await waitForTx(
        provider,
        txHash,
        `Batch Collect 3 Vaults (Total ${Number(totalFeeLovelace) / 1_000_000} ADA)`
      )
    );
  }

  console.log("\n📊 TỔNG HỢP PREPROD TXHASH CHO README.md:");
  console.log("| Giao dịch | TxHash | Fee (ADA) |");
  console.log("| :--- | :--- | :---: |");
  for (const m of metrics) {
    const feeAda = m.feesLovelace ? (Number(m.feesLovelace) / 1_000_000).toFixed(6) : "-";
    console.log(`| ${m.label} | \`${m.txHash}\` | ${feeAda} |`);
  }
}

main().catch((err) => {
  console.error("❌ Demo flow thất bại:", err);
  process.exit(1);
});
