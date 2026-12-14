use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId, Value, add, from_lovelace, lovelace_of}
use cardano/transaction.{Output, ValidityRange}
use cocktail/vodka_converter.{convert_int_to_bytes}
use subscription/constants.{
  discount_bronze, discount_gold, discount_silver, image_bronze, image_gold,
  image_silver, key_description, key_discount, key_image, key_member_id,
  key_name, key_next_due, key_paid_cycles, key_tier, max_tx_validity_window,
  member_name_prefix, nft_description, prefix_100, prefix_222, tier_bronze,
  tier_gold, tier_silver,
}
use subscription/types.{CIP68VaultDatum, VaultState}

/// Calculate discounted cycle fee based on the cycle number being paid:
/// - Cycles 1..2 (Bronze): 0% discount  -> 100% of base_fee (10 ADA)
/// - Cycles 3..5 (Silver): 10% discount ->  90% of base_fee ( 9 ADA)
/// - Cycles 6+   (Gold):   20% discount ->  80% of base_fee ( 8 ADA)
pub fn calculate_cycle_fee(base_fee: Int, cycle_number: Int) -> Int {
  if cycle_number >= 6 {
    base_fee * 80 / 100
  } else if cycle_number >= 3 {
    base_fee * 90 / 100
  } else {
    base_fee
  }
}

/// Return dynamic CIP-68 display attributes (tier, discount, image) for `paid_cycles`
pub fn tier_attributes(paid_cycles: Int) -> (ByteArray, ByteArray, ByteArray) {
  if paid_cycles >= 6 {
    (tier_gold, discount_gold, image_gold)
  } else if paid_cycles >= 3 {
    (tier_silver, discount_silver, image_silver)
  } else {
    (tier_bronze, discount_bronze, image_bronze)
  }
}

/// Deterministic CIP-68 asset suffix: "Member #<id>"
pub fn member_suffix(member_id: Int) -> ByteArray {
  bytearray.concat(member_name_prefix, convert_int_to_bytes(member_id))
}

/// CIP-68 Reference NFT (100) asset name for a member ID
pub fn ref_asset_name(member_id: Int) -> AssetName {
  bytearray.concat(prefix_100, member_suffix(member_id))
}

/// CIP-68 User NFT (222) asset name for a member ID
pub fn user_asset_name(member_id: Int) -> AssetName {
  bytearray.concat(prefix_222, member_suffix(member_id))
}

/// Derive User NFT (222) name directly from Reference NFT (100) name
pub fn user_name_from_ref(ref_name: AssetName) -> AssetName {
  bytearray.concat(prefix_222, bytearray.drop(ref_name, 4))
}

/// Build the canonical CIP-68 Reference NFT Inline Datum.
/// Validating against this deterministic builder guarantees 100% synchronization
/// between dynamic CIP-68 metadata (tier, discount, image, paid_cycles, next_due)
/// and the typed `extra` VaultState with minimal ExUnits.
pub fn expected_vault_datum(
  member_id: Int,
  paid_cycles: Int,
  next_due: Int,
) -> CIP68VaultDatum {
  let (tier_name, discount_label, tier_image) = tier_attributes(paid_cycles)
  let name_data: Data = member_suffix(member_id)
  let image_data: Data = tier_image
  let desc_data: Data = nft_description
  let tier_data: Data = tier_name
  let discount_data: Data = discount_label
  let member_id_data: Data = member_id
  let paid_cycles_data: Data = paid_cycles
  let next_due_data: Data = next_due

  CIP68VaultDatum {
    metadata: [
      Pair(key_name, name_data),
      Pair(key_image, image_data),
      Pair(key_description, desc_data),
      Pair(key_tier, tier_data),
      Pair(key_discount, discount_data),
      Pair(key_member_id, member_id_data),
      Pair(key_paid_cycles, paid_cycles_data),
      Pair(key_next_due, next_due_data),
    ],
    version: 1,
    extra: VaultState { member_id, paid_cycles, next_due },
  }
}

/// Extract and validate finite transaction validity bounds [valid_from, valid_to]
/// enforcing 0 <= valid_to - valid_from <= max_tx_validity_window.
pub fn extract_valid_time_bounds(validity_range: ValidityRange) -> (Int, Int) {
  let Interval { lower_bound, upper_bound } = validity_range
  expect IntervalBound { bound_type: Finite(valid_from), .. } = lower_bound
  expect IntervalBound { bound_type: Finite(valid_to), .. } = upper_bound
  expect valid_to >= valid_from
  expect valid_to - valid_from <= max_tx_validity_window
  (valid_from, valid_to)
}

/// Verify provider authorization (supports both PubKey and Script/Multisig provider addresses)
pub fn is_provider_authorized(
  provider: Address,
  extra_signatories: List<VerificationKeyHash>,
  withdrawals: Pairs<address.Credential, Int>,
) -> Bool {
  when provider.payment_credential is {
    VerificationKey(pkh) -> list.has(extra_signatories, pkh)
    Script(script_hash) -> pairs.has_key(withdrawals, Script(script_hash))
  }
}

/// Sum total lovelace paid to `target_address` across all transaction outputs
pub fn total_lovelace_to(outputs: List<Output>, target_address: Address) -> Int {
  list.foldl(
    outputs,
    0,
    fn(output, acc) {
      if output.address == target_address {
        acc + lovelace_of(output.value)
      } else {
        acc
      }
    },
  )
}

/// Verify that an output Value is strictly clean: ONLY `lovelace` (> 0) and 1 token `(policy_id, asset_name)`
pub fn is_clean_single_token_value(
  value: Value,
  lovelace: Int,
  policy_id: PolicyId,
  asset_name: AssetName,
) -> Bool {
  if lovelace <= 0 {
    False
  } else {
    let expected =
      from_lovelace(lovelace)
        |> add(policy_id, asset_name, 1)
    value == expected
  }
}
