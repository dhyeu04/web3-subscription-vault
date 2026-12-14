import {
  CIP68_100,
  CIP68_222,
  SLOT_CONFIG_NETWORK,
  deserializeDatum,
  mConStr0,
  serializeData,
  slotToBeginUnixTime,
  stringToHex,
  unixTimeToEnclosingSlot,
} from "@meshsdk/core";
import {
  DEFAULT_BASE_FEE_LOVELACE,
  DEFAULT_TX_TTL_MS,
  MAX_TX_VALIDITY_WINDOW_MS,
  MEMBER_NAME_PREFIX,
  MIN_VAULT_LOVELACE,
  NFT_DESCRIPTION,
  TIER_IMAGES,
} from "./config";
import type {
  ParsedVaultMetadata,
  SubscriptionVault,
  TierInfo,
  TierName,
  VaultStatus,
} from "./types";

// ─── Tier & Fee Calculations (Exact Match with On-Chain Aiken) ──────────────

/**
 * Calculate discounted fee for paying `cycleNumber` (1-indexed):
 * - Cycles 1..2 (Bronze):  0% discount -> 10 ADA
 * - Cycles 3..5 (Silver): 10% discount ->  9 ADA
 * - Cycles 6+   (Gold):   20% discount ->  8 ADA
 */
export function calculateCycleFee(
  cycleNumber: number,
  baseFeeLovelace: bigint = DEFAULT_BASE_FEE_LOVELACE
): bigint {
  if (cycleNumber >= 6) return (baseFeeLovelace * 80n) / 100n;
  if (cycleNumber >= 3) return (baseFeeLovelace * 90n) / 100n;
  return baseFeeLovelace;
}

/**
 * Resolve tier metadata for a given `paidCycles` count.
 */
export function getTierInfo(
  paidCycles: number,
  baseFeeLovelace: bigint = DEFAULT_BASE_FEE_LOVELACE
): TierInfo {
  if (paidCycles >= 6) {
    return {
      name: "Gold",
      discountPct: 20,
      discountLabel: "20%",
      feeLovelace: (baseFeeLovelace * 80n) / 100n,
      image: TIER_IMAGES.Gold,
      nextTier: null,
      cyclesToNextTier: 0,
    };
  }
  if (paidCycles >= 3) {
    return {
      name: "Silver",
      discountPct: 10,
      discountLabel: "10%",
      feeLovelace: (baseFeeLovelace * 90n) / 100n,
      image: TIER_IMAGES.Silver,
      nextTier: "Gold",
      cyclesToNextTier: 6 - paidCycles,
    };
  }
  return {
    name: "Bronze",
    discountPct: 0,
    discountLabel: "0%",
    feeLovelace: baseFeeLovelace,
    image: TIER_IMAGES.Bronze,
    nextTier: "Silver",
    cyclesToNextTier: Math.max(0, 3 - paidCycles),
  };
}

// ─── CIP-68 Asset Naming Helpers ────────────────────────────────────────────

export function getMemberSuffix(memberId: number): string {
  return `${MEMBER_NAME_PREFIX}${memberId}`;
}

export function getMemberSuffixHex(memberId: number): string {
  return stringToHex(getMemberSuffix(memberId));
}

export function getRefAssetNameHex(memberId: number): string {
  return CIP68_100(getMemberSuffixHex(memberId));
}

export function getUserAssetNameHex(memberId: number): string {
  return CIP68_222(getMemberSuffixHex(memberId));
}

export function hexToUtf8(hex: string): string {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Parse a Member ID from a CIP-68 (222) or (100) asset name hex (without policyId).
 */
export function parseMemberIdFromAssetNameHex(assetNameHex: string): number | null {
  if (assetNameHex.length <= 8) return null;
  const prefix = assetNameHex.slice(0, 8).toLowerCase();
  if (prefix !== "000643b0" && prefix !== "000de140") return null;
  const suffix = hexToUtf8(assetNameHex.slice(8));
  if (!suffix.startsWith(MEMBER_NAME_PREFIX)) return null;
  const num = Number(suffix.slice(MEMBER_NAME_PREFIX.length));
  return Number.isInteger(num) && num >= 1 ? num : null;
}

// ─── CIP-68 Datum Builders & Parsers ────────────────────────────────────────

export type PlutusJsonData =
  | { constructor: number; fields: PlutusJsonData[] }
  | { map: Array<{ k: PlutusJsonData; v: PlutusJsonData }> }
  | { list: PlutusJsonData[] }
  | { bytes: string }
  | { int: number | bigint };

/**
 * Build the exact canonical CIP-68 Inline Datum JSON matching Aiken `expected_vault_datum`.
 */
export function buildVaultDatumJson(
  memberId: number,
  paidCycles: number,
  nextDue: number
): PlutusJsonData {
  const tier = getTierInfo(paidCycles);
  return {
    constructor: 0,
    fields: [
      {
        map: [
          { k: { bytes: stringToHex("name") }, v: { bytes: stringToHex(getMemberSuffix(memberId)) } },
          { k: { bytes: stringToHex("image") }, v: { bytes: stringToHex(tier.image) } },
          { k: { bytes: stringToHex("description") }, v: { bytes: stringToHex(NFT_DESCRIPTION) } },
          { k: { bytes: stringToHex("tier") }, v: { bytes: stringToHex(tier.name) } },
          { k: { bytes: stringToHex("discount") }, v: { bytes: stringToHex(tier.discountLabel) } },
          { k: { bytes: stringToHex("member_id") }, v: { int: memberId } },
          { k: { bytes: stringToHex("paid_cycles") }, v: { int: paidCycles } },
          { k: { bytes: stringToHex("next_due") }, v: { int: nextDue } },
        ],
      },
      { int: 1 },
      {
        constructor: 0,
        fields: [{ int: memberId }, { int: paidCycles }, { int: nextDue }],
      },
    ],
  };
}

export function buildVaultDatumCbor(
  memberId: number,
  paidCycles: number,
  nextDue: number
): string {
  return serializeData(buildVaultDatumJson(memberId, paidCycles, nextDue) as never, "JSON");
}

export function buildOracleDatum(nextMemberId: number) {
  return mConStr0([nextMemberId]);
}

export function buildOracleDatumCbor(nextMemberId: number): string {
  return serializeData(buildOracleDatum(nextMemberId));
}

export function parseOracleDatum(plutusDataCbor: string): { nextMemberId: number } {
  const decoded = deserializeDatum(plutusDataCbor);
  const fields = decoded?.fields;
  if (!Array.isArray(fields) || fields.length < 1 || fields[0]?.int === undefined) {
    throw new Error("Invalid OracleDatum CBOR");
  }
  return { nextMemberId: Number(fields[0].int) };
}

export function parseVaultDatum(plutusDataCbor: string): ParsedVaultMetadata {
  const decoded = deserializeDatum(plutusDataCbor);
  const fields = decoded?.fields;
  if (!Array.isArray(fields) || fields.length < 3) {
    throw new Error("Invalid CIP-68 VaultDatum CBOR");
  }
  const extraFields = fields[2]?.fields;
  if (!Array.isArray(extraFields) || extraFields.length < 3) {
    throw new Error("Invalid VaultState in CIP-68 extra field");
  }

  const memberId = Number(extraFields[0].int);
  const paidCycles = Number(extraFields[1].int);
  const nextDue = Number(extraFields[2].int);
  const tierInfo = getTierInfo(paidCycles);

  const metaMap = new Map<string, string | number>();
  const mapEntries = fields[0]?.map;
  if (Array.isArray(mapEntries)) {
    for (const entry of mapEntries) {
      if (entry?.k?.bytes) {
        const key = hexToUtf8(entry.k.bytes);
        if (entry.v?.bytes !== undefined) {
          metaMap.set(key, hexToUtf8(entry.v.bytes));
        } else if (entry.v?.int !== undefined) {
          metaMap.set(key, Number(entry.v.int));
        }
      }
    }
  }

  return {
    name: String(metaMap.get("name") ?? getMemberSuffix(memberId)),
    image: String(metaMap.get("image") ?? tierInfo.image),
    description: String(metaMap.get("description") ?? NFT_DESCRIPTION),
    tier: (metaMap.get("tier") as TierName) ?? tierInfo.name,
    discount: String(metaMap.get("discount") ?? tierInfo.discountLabel),
    memberId,
    paidCycles,
    nextDue,
  };
}

// ─── Vault Classification & Estimation ──────────────────────────────────────

/**
 * Classify a Vault UTxO into the 3 Provider Dashboard statuses,
 * accounting for both discounted cycle fee AND min-UTxO continuing requirement.
 */
export function classifyVaultStatus(
  lovelace: bigint,
  paidCycles: number,
  nextDue: number,
  nowMs: number,
  baseFeeLovelace: bigint = DEFAULT_BASE_FEE_LOVELACE
): VaultStatus {
  if (nowMs < nextDue) {
    return "ACTIVE";
  }
  const nextCycleFee = calculateCycleFee(paidCycles + 1, baseFeeLovelace);
  const minRequired = nextCycleFee + MIN_VAULT_LOVELACE;
  return lovelace >= minRequired ? "DUE_READY" : "DUE_LOW_BALANCE";
}

/**
 * Estimate how many future full cycles the current Vault balance can sustain
 * while keeping MIN_VAULT_LOVELACE for the continuing CIP-68 output.
 */
export function estimateRemainingCycles(
  lovelace: bigint,
  paidCycles: number,
  baseFeeLovelace: bigint = DEFAULT_BASE_FEE_LOVELACE
): number {
  let available = lovelace - MIN_VAULT_LOVELACE;
  let cycle = paidCycles + 1;
  let count = 0;
  while (available > 0n && count < 500) {
    const fee = calculateCycleFee(cycle, baseFeeLovelace);
    if (available < fee) break;
    available -= fee;
    cycle += 1;
    count += 1;
  }
  return count;
}

// ─── Slot & Validity Window Helpers ─────────────────────────────────────────

/**
 * Compute exact Cardano Preprod slot bounds (`validFromSlot`, `validToSlot`)
 * and their exact Plutus V3 POSIXTime equivalents in milliseconds.
 *
 * Guarantees:
 * - `exactValidFromMs >= minValidFromMs` (if provided, prevents 1-slot rounding underflow)
 * - `0 <= exactValidToMs - exactValidFromMs <= MAX_TX_VALIDITY_WINDOW_MS`
 */
export function computeSlotWindow(
  nowMs: number,
  options?: {
    minValidFromMs?: number;
    ttlMs?: number;
  }
) {
  const slotConfig = SLOT_CONFIG_NETWORK.preprod;
  const ttlMs = Math.min(options?.ttlMs ?? DEFAULT_TX_TTL_MS, MAX_TX_VALIDITY_WINDOW_MS - 10_000);

  // Start slightly in the past (-10s) so Preprod tip never rejects tx as "outside validity interval"
  const desiredFromMs = Math.max(nowMs - 10_000, options?.minValidFromMs ?? 0);
  let validFromSlot = unixTimeToEnclosingSlot(desiredFromMs, slotConfig);
  let exactValidFromMs = slotToBeginUnixTime(validFromSlot, slotConfig);

  // If slot quantization rounded slightly below `minValidFromMs`, bump by 1 slot
  if (options?.minValidFromMs !== undefined && exactValidFromMs < options.minValidFromMs) {
    validFromSlot += 1;
    exactValidFromMs = slotToBeginUnixTime(validFromSlot, slotConfig);
  }

  const desiredToMs = exactValidFromMs + ttlMs;
  const validToSlot = unixTimeToEnclosingSlot(desiredToMs, slotConfig);
  const exactValidToMs = slotToBeginUnixTime(validToSlot, slotConfig);

  if (exactValidToMs - exactValidFromMs > MAX_TX_VALIDITY_WINDOW_MS) {
    throw new Error("Computed validity window exceeds on-chain MAX_TX_VALIDITY_WINDOW_MS");
  }

  return {
    validFromSlot,
    validToSlot,
    exactValidFromMs,
    exactValidToMs,
  };
}

/**
 * Sort Vaults in canonical Cardano Ledger input order: (txHash ASC, outputIndex ASC).
 * Required so Batch Collect `vault_inputs` and `vault_outputs` align 1-to-1 in O(N) lockstep!
 */
export function sortVaultsCanonical(vaults: SubscriptionVault[]): SubscriptionVault[] {
  return [...vaults].sort((a, b) => {
    const hashCmp = a.utxo.input.txHash
      .toLowerCase()
      .localeCompare(b.utxo.input.txHash.toLowerCase());
    if (hashCmp !== 0) return hashCmp;
    return a.utxo.input.outputIndex - b.utxo.input.outputIndex;
  });
}

// ─── Formatting & Friendly Error Translation ────────────────────────────────

export function formatAda(lovelace: bigint, decimals = 2): string {
  const whole = lovelace / 1_000_000n;
  const frac = lovelace % 1_000_000n;
  if (decimals === 0) return whole.toString();
  const fracStr = frac.toString().padStart(6, "0").slice(0, decimals);
  return `${whole}.${fracStr}`;
}

export function formatCountdown(remainingMs: number): string {
  if (remainingMs <= 0) return "Đã đến hạn";
  const totalSec = Math.ceil(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}g ${mins % 60}p ${secs}s`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function parseFriendlyError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();

  if (lower.includes("user declined") || lower.includes("cancel") && lower.includes("sign")) {
    return "Bạn đã hủy ký giao dịch trên ví.";
  }
  if (lower.includes("collateral")) {
    return "Ví chưa thiết lập Collateral (cần 5 ADA tách riêng trong cài đặt ví CIP-30).";
  }
  if (lower.includes("not enough") || lower.includes("insufficient") || lower.includes("utxo balance")) {
    return "Số dư ADA trong ví không đủ để thực hiện giao dịch và trả phí mạng.";
  }
  if (lower.includes("valid_from >= next_due") || lower.includes("chưa đến hạn")) {
    return "Gói thuê bao chưa đến hạn thu phí. Vui lòng đợi hết đếm ngược.";
  }
  if (lower.includes("outsidevalidityintervalutxo")) {
    return "Khung thời gian giao dịch lệch nhẹ với block mới nhất trên Preprod. Hãy thử lại sau vài giây.";
  }
  if (lower.includes("badinputsutxo")) {
    return "UTxO vừa được sử dụng bởi giao dịch khác (Oracle hoặc Vault đang bận). Vui lòng tải lại và thử lại.";
  }
  return msg;
}
