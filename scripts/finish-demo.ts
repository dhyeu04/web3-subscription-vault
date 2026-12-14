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
  fetchVaultByMemberId,
  parseRefUtxoString,
  singleChargeTx,
} from "@subvault/offchain";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

async function getChainNowMs(provider: BlockfrostProvider): Promise<number> {
  const latest = await provider.fetchLatestBlock();
  // `latest.time` is Unix seconds on Preprod tip
  return Number(latest.time) * 1000;
}

async function waitUntilChainTime(
  provider: BlockfrostProvider,
  targetMs: number,
  reason: string
) {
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

async function waitForTx(
  provider: BlockfrostProvider,
  txHash: string,
  label: string
) {
  console.log(`⏳ [${label}] Chờ xác nhận: ${txHash}`);
  for (let i = 0; i < 60; i++) {
    try {
      const info = await provider.fetchTxInfo(txHash);
      const feeAda = (Number(info.fees) / 1_000_000).toFixed(6);
      console.log(`✅ [${label}] Confirmed! Fee: ${feeAda} ADA`);
      console.log(`   https://preprod.cardanoscan.io/transaction/${txHash}\n`);
      return { label, txHash, feeAda };
    } catch {
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
  throw new Error(`Timeout chờ xác nhận ${label}: ${txHash}`);
}

/**
 * Resumes from existing Members #1, #2, #3 already on Preprod and completes
 * the remaining 3 transactions using Preprod on-chain block time (immune to local clock drift):
 * 1. Single Charge Late (Member #2 — already overdue > 1 cycle)
 * 2. Single Charge Tier Upgrade Bronze -> Silver 9 ADA (Member #1 — Cycle 2 -> Cycle 3)
 * 3. Batch Collect EXACTLY 3 due Vaults (Members #1, #2, #3 in 1 Withdraw-Zero Tx!)
 */
async function main() {
  const apiKey = process.env.BLOCKFROST_API_KEY?.trim();
  const providerWords =
    process.env.PROVIDER_MNEMONIC?.trim().split(/\s+/).filter(Boolean) ?? [];
  if (!apiKey || ![12, 15, 24].includes(providerWords.length)) {
    throw new Error("Kiểm tra BLOCKFROST_API_KEY và PROVIDER_MNEMONIC trong scripts/.env");
  }

  const deploymentPath = path.resolve(process.cwd(), "deployment.json");
  const deployment = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));
  const [seedHash, seedIdx] = deployment.oracleSeedUtxo.split("#");

  const provider = new BlockfrostProvider(apiKey);
  const wallet = new MeshWallet({
    networkId: NETWORK_ID,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: providerWords },
  });
  await wallet.init();

  const config = buildProtocolConfig({
    oracleSeedUtxo: { txHash: seedHash, outputIndex: Number(seedIdx) },
    providerAddress: deployment.providerAddress,
    cycleDurationMs: DEFAULT_CYCLE_DURATION_MS,
    baseFeeLovelace: DEFAULT_BASE_FEE_LOVELACE,
    oracleRefScript: parseRefUtxoString(deployment.oracleRefUtxo),
    vaultRefScript: parseRefUtxoString(deployment.vaultRefUtxo),
  });

  const results: Array<{ label: string; txHash: string; feeAda: string }> = [];

  // 1. Single Charge Late on Member #2 (already > 1 cycle overdue!)
  {
    const v2 = await fetchVaultByMemberId(provider, config, 2);
    if (!v2) throw new Error("Không tìm thấy Vault Member #2");
    const chainNow = await waitUntilChainTime(
      provider,
      v2.nextDue + 5_000,
      "Single Charge Late [Member #2]"
    );
    const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
    const { unsignedTx } = await singleChargeTx(tb, wallet, config, v2, chainNow);
    const txHash = await wallet.submitTx(await wallet.signTx(unsignedTx));
    results.push(
      await waitForTx(provider, txHash, "Single Charge Late [Member #2]")
    );
  }

  // 2. Single Charge On-Time + Tier Upgrade Bronze -> Silver (9 ADA) on Member #1 (Cycle 2 -> 3)
  {
    const v1 = await fetchVaultByMemberId(provider, config, 1);
    if (!v1) throw new Error("Không tìm thấy Vault Member #1");
    const chainNow = await waitUntilChainTime(
      provider,
      v1.nextDue + 5_000,
      "Single Charge Tier Upgrade Silver (9 ADA) [Member #1]"
    );
    const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
    const { unsignedTx } = await singleChargeTx(tb, wallet, config, v1, chainNow);
    const txHash = await wallet.submitTx(await wallet.signTx(unsignedTx));
    results.push(
      await waitForTx(
        provider,
        txHash,
        "Single Charge Tier Upgrade (Cycle 3 — Silver 9 ADA) [Member #1]"
      )
    );
  }

  // 3. Batch Collect EXACTLY 3 due Vaults (Members #1, #2, #3 in 1 Withdraw-Zero Tx!)
  {
    const [v1, v2, v3] = await Promise.all([
      fetchVaultByMemberId(provider, config, 1),
      fetchVaultByMemberId(provider, config, 2),
      fetchVaultByMemberId(provider, config, 3),
    ]);
    if (!v1 || !v2 || !v3) throw new Error("Thiếu Vault #1, #2 hoặc #3");
    const latestDue = Math.max(v1.nextDue, v2.nextDue, v3.nextDue);
    const chainNow = await waitUntilChainTime(
      provider,
      latestDue + 5_000,
      "Batch Collect 3 Vaults (Withdraw-Zero)"
    );
    const tb = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
    const { unsignedTx, totalFeeLovelace } = await batchCollectTx(
      tb,
      wallet,
      config,
      [v1, v2, v3],
      chainNow
    );
    const txHash = await wallet.submitTx(await wallet.signTx(unsignedTx));
    results.push(
      await waitForTx(
        provider,
        txHash,
        `Batch Collect 3 Vaults (Total ${Number(totalFeeLovelace) / 1_000_000} ADA)`
      )
    );
  }

  console.log("\n📊 KẾT QUẢ 3 GIAO DỊCH CUỐI CHO README.md:");
  console.log("| Giao dịch | TxHash | Fee (ADA) |");
  console.log("| :--- | :--- | :---: |");
  for (const r of results) {
    console.log(`| ${r.label} | \`${r.txHash}\` | ${r.feeAda} |`);
  }
}

main().catch((err) => {
  console.error("❌ Finish demo thất bại:", err);
  process.exit(1);
});
