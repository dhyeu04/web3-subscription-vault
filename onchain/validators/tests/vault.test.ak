use cardano/address.{Address, from_script}
use cardano/assets.{add, from_lovelace}
use mocktail.{
  complete, invalid_before, invalid_hereafter, mint, mock_policy_id,
  mock_pub_key_address, mock_pub_key_hash, mock_utxo_ref, mocktail_tx,
  required_signer_hash, tx_in, tx_in_inline_datum, tx_out, tx_out_inline_datum,
}
use subscription/constants.{oracle_token_name}
use subscription/types.{
  BurnMember, CIP68VaultDatum, Cancel, MintMember, OracleDatum, SingleCharge,
  TopUp, VaultState,
}
use subscription/utils.{expected_vault_datum, ref_asset_name, user_asset_name}
use subscription_vault

const oracle_policy = mock_policy_id(1)

const oracle_addr: Address = from_script(oracle_policy)

const vault_policy = mock_policy_id(2)

const vault_addr: Address = from_script(vault_policy)

const provider_addr: Address = mock_pub_key_address(0, None)

const provider_pkh = mock_pub_key_hash(0)

const subscriber_addr: Address = mock_pub_key_address(1, None)

const helper_addr: Address = mock_pub_key_address(2, None)

const cycle_duration: Int = 600_000

const base_fee: Int = 10_000_000

const t0: Int = 1_700_000_000_000

fn oracle_val() {
  from_lovelace(2_000_000) |> add(oracle_policy, oracle_token_name, 1)
}

fn vault_val(member_id: Int, lovelace: Int) {
  from_lovelace(lovelace) |> add(vault_policy, ref_asset_name(member_id), 1)
}

fn user_nft_val(member_id: Int, lovelace: Int) {
  from_lovelace(lovelace) |> add(vault_policy, user_asset_name(member_id), 1)
}

// ─── SUBSCRIBE (MintMember) ─────────────────────────────────────────────────

test subscribe_succeeds() {
  let valid_from = t0
  let valid_to = t0 + 60_000
  let next_due = valid_to + cycle_duration
  let oracle_ref = mock_utxo_ref(1, 0)

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          oracle_ref.transaction_id,
          oracle_ref.output_index,
          oracle_val(),
          oracle_addr,
        )
      |> tx_in_inline_datum(True, OracleDatum { next_member_id: 1 })
      |> tx_out(True, oracle_addr, oracle_val())
      |> tx_out_inline_datum(True, OracleDatum { next_member_id: 2 })
      |> mint(True, 1, vault_policy, ref_asset_name(1))
      |> mint(True, 1, vault_policy, user_asset_name(1))
      |> tx_out(True, vault_addr, vault_val(1, 30_000_000))
      |> tx_out_inline_datum(True, expected_vault_datum(1, 1, next_due))
      |> tx_out(True, subscriber_addr, user_nft_val(1, 2_000_000))
      |> tx_out(True, provider_addr, from_lovelace(base_fee))
      |> complete()

  subscription_vault.subscription_vault.mint(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    MintMember,
    vault_policy,
    tx,
  )
}

test subscribe_fails_when_validity_window_too_wide() fail {
  // Attack: Subscriber sets a 1-hour validity window to push `next_due` far into the future
  let valid_from = t0
  let valid_to = t0 + 3_600_000
  let next_due = valid_to + cycle_duration
  let oracle_ref = mock_utxo_ref(1, 0)

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          oracle_ref.transaction_id,
          oracle_ref.output_index,
          oracle_val(),
          oracle_addr,
        )
      |> tx_in_inline_datum(True, OracleDatum { next_member_id: 1 })
      |> tx_out(True, oracle_addr, oracle_val())
      |> tx_out_inline_datum(True, OracleDatum { next_member_id: 2 })
      |> mint(True, 1, vault_policy, ref_asset_name(1))
      |> mint(True, 1, vault_policy, user_asset_name(1))
      |> tx_out(True, vault_addr, vault_val(1, 30_000_000))
      |> tx_out_inline_datum(True, expected_vault_datum(1, 1, next_due))
      |> tx_out(True, subscriber_addr, user_nft_val(1, 2_000_000))
      |> tx_out(True, provider_addr, from_lovelace(base_fee))
      |> complete()

  subscription_vault.subscription_vault.mint(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    MintMember,
    vault_policy,
    tx,
  )
}

test subscribe_fails_when_forging_gold_tier() {
  let valid_from = t0
  let valid_to = t0 + 60_000
  let next_due = valid_to + cycle_duration
  let oracle_ref = mock_utxo_ref(1, 0)

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          oracle_ref.transaction_id,
          oracle_ref.output_index,
          oracle_val(),
          oracle_addr,
        )
      |> tx_in_inline_datum(True, OracleDatum { next_member_id: 1 })
      |> tx_out(True, oracle_addr, oracle_val())
      |> tx_out_inline_datum(True, OracleDatum { next_member_id: 2 })
      |> mint(True, 1, vault_policy, ref_asset_name(1))
      |> mint(True, 1, vault_policy, user_asset_name(1))
      |> tx_out(True, vault_addr, vault_val(1, 30_000_000))
      // Forged paid_cycles = 6 (Gold) instead of 1 (Bronze)
      |> tx_out_inline_datum(True, expected_vault_datum(1, 6, next_due))
      |> tx_out(True, subscriber_addr, user_nft_val(1, 2_000_000))
      |> tx_out(True, provider_addr, from_lovelace(base_fee))
      |> complete()

  !subscription_vault.subscription_vault.mint(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    MintMember,
    vault_policy,
    tx,
  )
}

test subscribe_fails_when_skipping_cycle1_payment() {
  let valid_from = t0
  let valid_to = t0 + 60_000
  let next_due = valid_to + cycle_duration
  let oracle_ref = mock_utxo_ref(1, 0)

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          oracle_ref.transaction_id,
          oracle_ref.output_index,
          oracle_val(),
          oracle_addr,
        )
      |> tx_in_inline_datum(True, OracleDatum { next_member_id: 1 })
      |> tx_out(True, oracle_addr, oracle_val())
      |> tx_out_inline_datum(True, OracleDatum { next_member_id: 2 })
      |> mint(True, 1, vault_policy, ref_asset_name(1))
      |> mint(True, 1, vault_policy, user_asset_name(1))
      |> tx_out(True, vault_addr, vault_val(1, 30_000_000))
      |> tx_out_inline_datum(True, expected_vault_datum(1, 1, next_due))
      |> tx_out(True, subscriber_addr, user_nft_val(1, 2_000_000))
      // Paid only 9 ADA instead of 10 ADA
      |> tx_out(True, provider_addr, from_lovelace(9_000_000))
      |> complete()

  !subscription_vault.subscription_vault.mint(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    MintMember,
    vault_policy,
    tx,
  )
}

test subscribe_fails_with_wrong_member_id() {
  let valid_from = t0
  let valid_to = t0 + 60_000
  let next_due = valid_to + cycle_duration
  let oracle_ref = mock_utxo_ref(1, 0)

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          oracle_ref.transaction_id,
          oracle_ref.output_index,
          oracle_val(),
          oracle_addr,
        )
      |> tx_in_inline_datum(True, OracleDatum { next_member_id: 1 })
      |> mint(True, 1, vault_policy, ref_asset_name(99))
      |> mint(True, 1, vault_policy, user_asset_name(99))
      |> tx_out(True, vault_addr, vault_val(99, 30_000_000))
      |> tx_out_inline_datum(True, expected_vault_datum(99, 1, next_due))
      |> tx_out(True, provider_addr, from_lovelace(base_fee))
      |> complete()

  !subscription_vault.subscription_vault.mint(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    MintMember,
    vault_policy,
    tx,
  )
}

// ─── TOP UP (Anyone can deposit, Datum 100% immutable) ──────────────────────

test topup_succeeds_by_third_party() {
  let vault_ref = mock_utxo_ref(3, 0)
  let datum = expected_vault_datum(1, 2, t0 + cycle_duration)
  let datum_data: Data = datum

  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(1, 15_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, datum)
      |> tx_out(True, vault_addr, vault_val(1, 35_000_000))
      |> tx_out_inline_datum(True, datum)
      |> tx_out(True, helper_addr, from_lovelace(5_000_000))
      |> complete()

  subscription_vault.subscription_vault.spend(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Some(datum_data),
    TopUp,
    vault_ref,
    tx,
  )
}

test topup_fails_if_ada_not_increased() {
  let vault_ref = mock_utxo_ref(3, 0)
  let datum = expected_vault_datum(1, 2, t0 + cycle_duration)
  let datum_data: Data = datum

  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(1, 15_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, datum)
      // Same ADA (or draining ADA) must fail
      |> tx_out(True, vault_addr, vault_val(1, 15_000_000))
      |> tx_out_inline_datum(True, datum)
      |> complete()

  !subscription_vault.subscription_vault.spend(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Some(datum_data),
    TopUp,
    vault_ref,
    tx,
  )
}

test topup_fails_if_datum_tampered() {
  let vault_ref = mock_utxo_ref(3, 0)
  let old_datum = expected_vault_datum(1, 2, t0 + cycle_duration)
  let tampered_datum = expected_vault_datum(1, 6, t0 + cycle_duration)
  let datum_data: Data = old_datum

  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(1, 15_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, old_datum)
      |> tx_out(True, vault_addr, vault_val(1, 25_000_000))
      |> tx_out_inline_datum(True, tampered_datum)
      |> complete()

  !subscription_vault.subscription_vault.spend(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Some(datum_data),
    TopUp,
    vault_ref,
    tx,
  )
}

// ─── SINGLE CHARGE (On-time, Tier Upgrades, Late Charge, Security Attacks) ──

test single_charge_bronze_to_silver_upgrade_succeeds() {
  // Cycle 2 -> Cycle 3: Tier upgrades Bronze -> Silver, discounted fee = 9 ADA
  let vault_ref = mock_utxo_ref(4, 0)
  let old_due = t0 + cycle_duration
  let valid_from = old_due
  let valid_to = old_due + 60_000
  let new_due = valid_to + cycle_duration

  let old_datum = expected_vault_datum(1, 2, old_due)
  let new_datum = expected_vault_datum(1, 3, new_due)
  let datum_data: Data = old_datum

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(1, 25_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, old_datum)
      |> tx_out(True, vault_addr, vault_val(1, 16_000_000))
      |> tx_out_inline_datum(True, new_datum)
      |> tx_out(True, provider_addr, from_lovelace(9_000_000))
      |> required_signer_hash(True, provider_pkh)
      |> complete()

  subscription_vault.subscription_vault.spend(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Some(datum_data),
    SingleCharge,
    vault_ref,
    tx,
  )
}

test single_charge_silver_to_gold_upgrade_succeeds() {
  // Cycle 5 -> Cycle 6: Tier upgrades Silver -> Gold, discounted fee = 8 ADA
  let vault_ref = mock_utxo_ref(4, 1)
  let old_due = t0 + cycle_duration
  let valid_from = old_due + 10_000
  let valid_to = valid_from + 60_000
  let new_due = valid_to + cycle_duration

  let old_datum = expected_vault_datum(2, 5, old_due)
  let new_datum = expected_vault_datum(2, 6, new_due)
  let datum_data: Data = old_datum

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(2, 20_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, old_datum)
      |> tx_out(True, vault_addr, vault_val(2, 12_000_000))
      |> tx_out_inline_datum(True, new_datum)
      |> tx_out(True, provider_addr, from_lovelace(8_000_000))
      |> required_signer_hash(True, provider_pkh)
      |> complete()

  subscription_vault.subscription_vault.spend(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Some(datum_data),
    SingleCharge,
    vault_ref,
    tx,
  )
}

test single_charge_late_slides_next_due_without_backcharging() {
  // Provider charges 25 minutes late (2.5 cycles skipped):
  // Charges ONLY 1 cycle (Bronze Cycle 2 = 10 ADA) and slides next_due = valid_to + 10 min
  let vault_ref = mock_utxo_ref(4, 2)
  let old_due = t0 + cycle_duration
  let valid_from = old_due + 1_500_000
  let valid_to = valid_from + 60_000
  let new_due = valid_to + cycle_duration

  let old_datum = expected_vault_datum(1, 1, old_due)
  let new_datum = expected_vault_datum(1, 2, new_due)
  let datum_data: Data = old_datum

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(1, 30_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, old_datum)
      |> tx_out(True, vault_addr, vault_val(1, 20_000_000))
      |> tx_out_inline_datum(True, new_datum)
      |> tx_out(True, provider_addr, from_lovelace(10_000_000))
      |> required_signer_hash(True, provider_pkh)
      |> complete()

  subscription_vault.subscription_vault.spend(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Some(datum_data),
    SingleCharge,
    vault_ref,
    tx,
  )
}

test single_charge_fails_when_early_by_1ms() fail {
  let vault_ref = mock_utxo_ref(4, 3)
  let old_due = t0 + cycle_duration
  let valid_from = old_due - 1
  let valid_to = valid_from + 60_000
  let new_due = valid_to + cycle_duration

  let old_datum = expected_vault_datum(1, 1, old_due)
  let new_datum = expected_vault_datum(1, 2, new_due)
  let datum_data: Data = old_datum

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(1, 30_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, old_datum)
      |> tx_out(True, vault_addr, vault_val(1, 20_000_000))
      |> tx_out_inline_datum(True, new_datum)
      |> tx_out(True, provider_addr, from_lovelace(10_000_000))
      |> required_signer_hash(True, provider_pkh)
      |> complete()

  subscription_vault.subscription_vault.spend(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Some(datum_data),
    SingleCharge,
    vault_ref,
    tx,
  )
}

test single_charge_fails_when_overcharging_silver_discount() fail {
  // Attack: Cycle 3 is Silver (9 ADA), Provider tries to take 10 ADA from Vault
  let vault_ref = mock_utxo_ref(4, 4)
  let old_due = t0 + cycle_duration
  let valid_from = old_due
  let valid_to = old_due + 60_000
  let new_due = valid_to + cycle_duration

  let old_datum = expected_vault_datum(1, 2, old_due)
  let new_datum = expected_vault_datum(1, 3, new_due)
  let datum_data: Data = old_datum

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(1, 25_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, old_datum)
      // Stole 10 ADA instead of 9 ADA (only left 15 ADA instead of 16 ADA)
      |> tx_out(True, vault_addr, vault_val(1, 15_000_000))
      |> tx_out_inline_datum(True, new_datum)
      |> tx_out(True, provider_addr, from_lovelace(10_000_000))
      |> required_signer_hash(True, provider_pkh)
      |> complete()

  subscription_vault.subscription_vault.spend(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Some(datum_data),
    SingleCharge,
    vault_ref,
    tx,
  )
}

test single_charge_fails_when_metadata_stale_on_upgrade() fail {
  // Attack: Updates extra.paid_cycles = 3, but leaves CIP-68 metadata stale at Bronze
  let vault_ref = mock_utxo_ref(4, 5)
  let old_due = t0 + cycle_duration
  let valid_from = old_due
  let valid_to = old_due + 60_000
  let new_due = valid_to + cycle_duration

  let old_datum = expected_vault_datum(1, 2, old_due)
  let stale_datum =
    CIP68VaultDatum {
      metadata: old_datum.metadata,
      version: 1,
      extra: VaultState { member_id: 1, paid_cycles: 3, next_due: new_due },
    }
  let datum_data: Data = old_datum

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(1, 25_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, old_datum)
      |> tx_out(True, vault_addr, vault_val(1, 16_000_000))
      |> tx_out_inline_datum(True, stale_datum)
      |> tx_out(True, provider_addr, from_lovelace(9_000_000))
      |> required_signer_hash(True, provider_pkh)
      |> complete()

  subscription_vault.subscription_vault.spend(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Some(datum_data),
    SingleCharge,
    vault_ref,
    tx,
  )
}

test single_charge_fails_when_vault_below_min_utxo_after_fee() fail {
  // Vault has 11 ADA, fee is 10 ADA -> only 1 ADA would remain (< 2 ADA min_vault_lovelace)
  let vault_ref = mock_utxo_ref(4, 6)
  let old_due = t0 + cycle_duration
  let valid_from = old_due
  let valid_to = old_due + 60_000
  let new_due = valid_to + cycle_duration

  let old_datum = expected_vault_datum(1, 1, old_due)
  let new_datum = expected_vault_datum(1, 2, new_due)
  let datum_data: Data = old_datum

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(1, 11_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, old_datum)
      |> tx_out(True, vault_addr, vault_val(1, 2_000_000))
      |> tx_out_inline_datum(True, new_datum)
      |> tx_out(True, provider_addr, from_lovelace(10_000_000))
      |> required_signer_hash(True, provider_pkh)
      |> complete()

  subscription_vault.subscription_vault.spend(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Some(datum_data),
    SingleCharge,
    vault_ref,
    tx,
  )
}

test single_charge_fails_without_provider_signature() {
  let vault_ref = mock_utxo_ref(4, 7)
  let old_due = t0 + cycle_duration
  let valid_from = old_due
  let valid_to = old_due + 60_000
  let new_due = valid_to + cycle_duration

  let old_datum = expected_vault_datum(1, 1, old_due)
  let new_datum = expected_vault_datum(1, 2, new_due)
  let datum_data: Data = old_datum

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(1, 30_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, old_datum)
      |> tx_out(True, vault_addr, vault_val(1, 20_000_000))
      |> tx_out_inline_datum(True, new_datum)
      |> tx_out(True, provider_addr, from_lovelace(10_000_000))
      |> required_signer_hash(True, mock_pub_key_hash(9))
      |> complete()

  !subscription_vault.subscription_vault.spend(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Some(datum_data),
    SingleCharge,
    vault_ref,
    tx,
  )
}

// ─── CANCEL (Burn CIP-68 Pair & Refund Vault ADA) ───────────────────────────

test cancel_succeeds_burning_pair() {
  let vault_ref = mock_utxo_ref(5, 0)
  let user_ref = mock_utxo_ref(5, 1)
  let old_datum = expected_vault_datum(1, 3, t0 + cycle_duration)
  let datum_data: Data = old_datum

  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(1, 22_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, old_datum)
      |> tx_in(
          True,
          user_ref.transaction_id,
          user_ref.output_index,
          user_nft_val(1, 2_000_000),
          subscriber_addr,
        )
      |> mint(True, -1, vault_policy, ref_asset_name(1))
      |> mint(True, -1, vault_policy, user_asset_name(1))
      |> tx_out(True, subscriber_addr, from_lovelace(23_500_000))
      |> complete()

  and {
    subscription_vault.subscription_vault.spend(
      oracle_policy,
      provider_addr,
      cycle_duration,
      base_fee,
      Some(datum_data),
      Cancel,
      vault_ref,
      tx,
    ),
    subscription_vault.subscription_vault.mint(
      oracle_policy,
      provider_addr,
      cycle_duration,
      base_fee,
      BurnMember,
      vault_policy,
      tx,
    ),
  }
}

test cancel_fails_with_mismatched_user_nft() {
  // Attack: Holder of Member #2 User NFT tries to cancel Member #1's Vault
  let vault_ref = mock_utxo_ref(5, 2)
  let user_ref = mock_utxo_ref(5, 3)
  let old_datum = expected_vault_datum(1, 3, t0 + cycle_duration)
  let datum_data: Data = old_datum

  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(1, 22_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, old_datum)
      |> tx_in(
          True,
          user_ref.transaction_id,
          user_ref.output_index,
          user_nft_val(2, 2_000_000),
          subscriber_addr,
        )
      |> mint(True, -1, vault_policy, ref_asset_name(1))
      |> mint(True, -1, vault_policy, user_asset_name(2))
      |> tx_out(True, subscriber_addr, from_lovelace(23_500_000))
      |> complete()

  and {
    !subscription_vault.subscription_vault.spend(
      oracle_policy,
      provider_addr,
      cycle_duration,
      base_fee,
      Some(datum_data),
      Cancel,
      vault_ref,
      tx,
    ),
    !subscription_vault.subscription_vault.mint(
      oracle_policy,
      provider_addr,
      cycle_duration,
      base_fee,
      BurnMember,
      vault_policy,
      tx,
    ),
  }
}

test cancel_fails_when_not_burning_user_nft() {
  // Attack: Trying to burn only Ref NFT (100) while keeping User NFT (222)
  let vault_ref = mock_utxo_ref(5, 4)
  let old_datum = expected_vault_datum(1, 3, t0 + cycle_duration)
  let datum_data: Data = old_datum

  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(1, 22_000_000),
          vault_addr,
        )
      |> tx_in_inline_datum(True, old_datum)
      |> mint(True, -1, vault_policy, ref_asset_name(1))
      |> tx_out(True, subscriber_addr, from_lovelace(21_500_000))
      |> complete()

  !subscription_vault.subscription_vault.spend(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Some(datum_data),
    Cancel,
    vault_ref,
    tx,
  )
}
