import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { BlockfrostProvider, MeshTxBuilder, MeshWallet } from "@meshsdk/core";
import {
  DEFAULT_BASE_FEE_LOVELACE,
  DEFAULT_CYCLE_DURATION_MS,
  NETWORK_ID,
  buildProtocolConfig,
  deployReferenceScriptsTx,
  initOracleTx,
  registerVaultStakeTx,
} from "@subvault/offchain";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

const BLOCKFROST_API_KEY = process.env.BLOCKFROST_API_KEY?.trim();
const MNEMONIC = process.env.PROVIDER_MNEMONIC?.trim().split(/\s+/).filter(Boolean) ?? [];

if (!BLOCKFROST_API_KEY) {
  throw new Error("Thiếu BLOCKFROST_API_KEY trong scripts/.env");
}
if (![12, 15, 24].includes(MNEMONIC.length)) {
  throw new Error("PROVIDER_MNEMONIC phải có 12, 15 hoặc 24 từ trong scripts/.env");
}

async function waitForTx(provider: BlockfrostProvider, txHash: string, label: string) {
  console.log(`⏳ Đang chờ xác nhận on-chain (${label}): ${txHash}`);
  for (let i = 0; i < 60; i++) {
    try {
      await provider.fetchTxInfo(txHash);
      console.log(`✅ Đã xác nhận: https://preprod.cardanoscan.io/transaction/${txHash}\n`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
  throw new Error(`Timeout chờ xác nhận tx ${txHash}`);
}

async function main() {
  console.log("🚀 Web3 Subscription Vault — Preprod Protocol Setup");
  console.log("====================================================\n");

  const provider = new BlockfrostProvider(BLOCKFROST_API_KEY!);
  const wallet = new MeshWallet({
    networkId: NETWORK_ID,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: MNEMONIC },
  });
  await wallet.init();

  const providerAddress = await wallet.getChangeAddress();
  const utxos = await wallet.getUtxos();
  const collaterals = await wallet.getCollateral();

  if (!utxos.length) throw new Error("Ví Provider không có tADA trên Preprod.");
  if (!collaterals.length) throw new Error("Ví Provider chưa có Collateral UTxO.");

  // Pick a pure-ADA UTxO (distinct from collateral if possible) as One-Shot seed
  const seedUtxo =
    utxos.find(
      (u) =>
        u.output.amount.length === 1 &&
        (u.input.txHash !== collaterals[0].input.txHash ||
          u.input.outputIndex !== collaterals[0].input.outputIndex)
    ) ?? utxos[0];

  const seedUtxoStr = `${seedUtxo.input.txHash}#${seedUtxo.input.outputIndex}`;
  console.log(`📍 Provider Address: ${providerAddress}`);
  console.log(`🔑 Oracle Seed UTxO: ${seedUtxoStr}\n`);

  // Step 1: Init One-Shot Counter Oracle
  console.log("1️⃣  Khởi tạo On-Chain Counter Oracle (next_member_id = 1)...");
  const txBuilder1 = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
  const { unsignedTx: initUnsigned, oraclePolicyId, oracleCbor, oracleAddress } =
    await initOracleTx(txBuilder1, wallet, seedUtxo, providerAddress, DEFAULT_BASE_FEE_LOVELACE);
  const initTxHash = await wallet.submitTx(await wallet.signTx(initUnsigned));
  await waitForTx(provider, initTxHash, "Init Oracle");

  const baseConfig = buildProtocolConfig({
    oracleSeedUtxo: seedUtxo.input,
    providerAddress,
    cycleDurationMs: DEFAULT_CYCLE_DURATION_MS,
    baseFeeLovelace: DEFAULT_BASE_FEE_LOVELACE,
  });

  // Step 2: Deploy CIP-33 Reference Scripts (Oracle + Subscription Vault)
  console.log("2️⃣  Triển khai CIP-33 Reference Scripts (giảm tối đa Tx Fee)...");
  const txBuilder2 = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
  const refUnsigned = await deployReferenceScriptsTx(txBuilder2, wallet, baseConfig);
  const refTxHash = await wallet.submitTx(await wallet.signTx(refUnsigned));
  await waitForTx(provider, refTxHash, "Deploy Reference Scripts");

  const oracleRefUtxoStr = `${refTxHash}#0`;
  const vaultRefUtxoStr = `${refTxHash}#1`;

  const fullConfig = buildProtocolConfig({
    oracleSeedUtxo: seedUtxo.input,
    providerAddress,
    cycleDurationMs: DEFAULT_CYCLE_DURATION_MS,
    baseFeeLovelace: DEFAULT_BASE_FEE_LOVELACE,
    oracleRefScript: { txHash: refTxHash, outputIndex: 0 },
    vaultRefScript: { txHash: refTxHash, outputIndex: 1 },
  });

  // Step 3: Register Vault Stake Credential for Withdraw-Zero Batch Collect
  console.log("3️⃣  Đăng ký Script Stake Credential (kích hoạt Withdraw-Zero Batch Collect)...");
  const txBuilder3 = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
  const stakeUnsigned = await registerVaultStakeTx(txBuilder3, wallet, fullConfig);
  const stakeTxHash = await wallet.submitTx(await wallet.signTx(stakeUnsigned));
  await waitForTx(provider, stakeTxHash, "Register Vault Stake Credential");

  const deployment = {
    network: "preprod",
    providerAddress,
    cycleDurationMs: DEFAULT_CYCLE_DURATION_MS,
    baseFeeLovelace: DEFAULT_BASE_FEE_LOVELACE.toString(),
    oracleSeedUtxo: seedUtxoStr,
    oraclePolicyId,
    oracleAddress,
    vaultPolicyId: fullConfig.vaultPolicyId,
    vaultAddress: fullConfig.vaultAddress,
    vaultRewardAddress: fullConfig.vaultRewardAddress,
    oracleRefUtxo: oracleRefUtxoStr,
    vaultRefUtxo: vaultRefUtxoStr,
    txHashes: {
      initOracle: initTxHash,
      deployRefScripts: refTxHash,
      registerStake: stakeTxHash,
    },
    oracleCbor,
  };

  const outPath = path.resolve(process.cwd(), "deployment.json");
  fs.writeFileSync(outPath, JSON.stringify(deployment, null, 2));

  console.log("🎉 SETUP HOÀN TẤT! Đã lưu vào scripts/deployment.json\n");
  console.log("📋 Copy cấu hình sau vào `frontend/.env.local`:");
  console.log("------------------------------------------------------------");
  console.log(`NEXT_PUBLIC_BLOCKFROST_API_KEY="${BLOCKFROST_API_KEY}"`);
  console.log(`NEXT_PUBLIC_PROVIDER_ADDRESS="${providerAddress}"`);
  console.log(`NEXT_PUBLIC_ORACLE_SEED_UTXO="${seedUtxoStr}"`);
  console.log(`NEXT_PUBLIC_ORACLE_REF_UTXO="${oracleRefUtxoStr}"`);
  console.log(`NEXT_PUBLIC_VAULT_REF_UTXO="${vaultRefUtxoStr}"`);
  console.log("------------------------------------------------------------");
}

main().catch((err) => {
  console.error("❌ Setup thất bại:", err);
  process.exit(1);
});
