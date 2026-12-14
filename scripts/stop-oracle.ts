import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { BlockfrostProvider, MeshTxBuilder, MeshWallet } from "@meshsdk/core";
import {
  DEFAULT_BASE_FEE_LOVELACE,
  DEFAULT_CYCLE_DURATION_MS,
  NETWORK_ID,
  buildProtocolConfig,
  fetchOracleState,
  parseRefUtxoString,
  stopOracleTx,
} from "@subvault/offchain";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

async function main() {
  const apiKey = process.env.BLOCKFROST_API_KEY?.trim();
  const mnemonic = process.env.PROVIDER_MNEMONIC?.trim().split(/\s+/).filter(Boolean) ?? [];
  if (!apiKey || ![12, 15, 24].includes(mnemonic.length)) {
    throw new Error("Kiểm tra BLOCKFROST_API_KEY và PROVIDER_MNEMONIC (12, 15 hoặc 24 từ) trong scripts/.env");
  }

  const deploymentPath = path.resolve(process.cwd(), "deployment.json");
  if (!fs.existsSync(deploymentPath)) {
    throw new Error("Không tìm thấy scripts/deployment.json. Hãy chạy setup-protocol trước.");
  }
  const deployment = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));

  const provider = new BlockfrostProvider(apiKey);
  const wallet = new MeshWallet({
    networkId: NETWORK_ID,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: mnemonic },
  });
  await wallet.init();

  const [seedHash, seedIdx] = deployment.oracleSeedUtxo.split("#");
  const config = buildProtocolConfig({
    oracleSeedUtxo: { txHash: seedHash, outputIndex: Number(seedIdx) },
    providerAddress: deployment.providerAddress,
    cycleDurationMs: DEFAULT_CYCLE_DURATION_MS,
    baseFeeLovelace: DEFAULT_BASE_FEE_LOVELACE,
    oracleRefScript: parseRefUtxoString(deployment.oracleRefUtxo),
    vaultRefScript: parseRefUtxoString(deployment.vaultRefUtxo),
  });

  const oracleState = await fetchOracleState(provider, config);
  if (!oracleState) {
    console.log("ℹ️  Oracle UTxO đã đóng hoặc không tồn tại.");
    return;
  }

  const txBuilder = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
  const unsignedTx = await stopOracleTx(txBuilder, wallet, config, oracleState);
  const txHash = await wallet.submitTx(await wallet.signTx(unsignedTx));
  console.log(`✅ Đã gửi lệnh đóng Oracle: https://preprod.cardanoscan.io/transaction/${txHash}`);
}

main().catch((err) => {
  console.error("❌ Stop Oracle thất bại:", err);
  process.exit(1);
});
