/// CIP-68 Label 100 (Reference NFT) 4-byte prefix: 000643b0
pub const prefix_100: ByteArray = #"000643b0"

/// CIP-68 Label 222 (User NFT) 4-byte prefix: 000de140
pub const prefix_222: ByteArray = #"000de140"

/// State Thread Token name for the on-chain Member ID counter Oracle
pub const oracle_token_name: ByteArray = "SUB_ORACLE"

/// Asset name prefix before sequential member ID ("Member #1", "Member #2", ...)
pub const member_name_prefix: ByteArray = "Member #"

/// Maximum allowed transaction validity window (3 minutes in milliseconds)
/// Prevents subscribers from pushing `next_due` far into the future and
/// prevents providers from exploiting stale lower bounds on late charges.
pub const max_tx_validity_window: Int = 180_000

/// Minimum lovelace required to remain in a newly created Vault UTxO
pub const min_vault_lovelace: Int = 2_000_000

/// CIP-68 Metadata keys
pub const key_name: ByteArray = "name"

pub const key_image: ByteArray = "image"

pub const key_description: ByteArray = "description"

pub const key_tier: ByteArray = "tier"

pub const key_discount: ByteArray = "discount"

pub const key_member_id: ByteArray = "member_id"

pub const key_paid_cycles: ByteArray = "paid_cycles"

pub const key_next_due: ByteArray = "next_due"

/// Static description & dynamic tier badge artwork URIs (<= 64 bytes each for CIP-68 compatibility)
pub const nft_description: ByteArray = "Web3 Subscription Vault Dynamic Member Card"

pub const tier_bronze: ByteArray = "Bronze"

pub const tier_silver: ByteArray = "Silver"

pub const tier_gold: ByteArray = "Gold"

pub const discount_bronze: ByteArray = "0%"

pub const discount_silver: ByteArray = "10%"

pub const discount_gold: ByteArray = "20%"

pub const image_bronze: ByteArray = "ipfs://QmSubVaultBronzeTierBadgeV1"

pub const image_silver: ByteArray = "ipfs://QmSubVaultSilverTierBadgeV1"

pub const image_gold: ByteArray = "ipfs://QmSubVaultGoldTierBadgeV1"
