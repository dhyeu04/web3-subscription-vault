use cardano/address.{Address, Script, from_script}
use cardano/assets.{add, from_lovelace}
use cardano/certificate.{RegisterCredential, UnregisterCredential}
use mocktail.{
  complete, invalid_before, invalid_hereafter, mint, mock_policy_id,
  mock_pub_key_address, mock_pub_key_hash, mock_utxo_ref, mocktail_tx,
  required_signer_hash, script_withdrawal, tx_in, tx_in_inline_datum, tx_out,
  tx_out_inline_datum,
}
use subscription/types.{BatchCharge}
use subscription/utils.{expected_vault_datum, ref_asset_name}
use subscription_vault

const oracle_policy = mock_policy_id(1)

const vault_policy = mock_policy_id(2)

const vault_addr: Address = from_script(vault_policy)

const provider_addr: Address = mock_pub_key_address(0, None)

const provider_pkh = mock_pub_key_hash(0)

const cycle_duration: Int = 600_000

const base_fee: Int = 10_000_000

const t0: Int = 1_700_000_000_000

fn vault_val(member_id: Int, lovelace: Int) {
  from_lovelace(lovelace) |> add(vault_policy, ref_asset_name(member_id), 1)
}

// ─── PUBLISH (Stake Credential Registration for Withdraw-Zero) ──────────────

test publish_register_credential_succeeds() {
  let tx = mocktail_tx() |> complete()
  let cert =
    RegisterCredential { credential: Script(vault_policy), deposit: Never }
  subscription_vault.subscription_vault.publish(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Void,
    cert,
    tx,
  )
}

test publish_unregister_requires_provider_sig() {
  let cert =
    UnregisterCredential { credential: Script(vault_policy), refund: Never }
  let tx_signed =
    mocktail_tx() |> required_signer_hash(True, provider_pkh) |> complete()
  let tx_unsigned = mocktail_tx() |> complete()

  and {
    subscription_vault.subscription_vault.publish(
      oracle_policy,
      provider_addr,
      cycle_duration,
      base_fee,
      Void,
      cert,
      tx_signed,
    ),
    !subscription_vault.subscription_vault.publish(
      oracle_policy,
      provider_addr,
      cycle_duration,
      base_fee,
      Void,
      cert,
      tx_unsigned,
    ),
  }
}

// ─── BATCH COLLECT (3 Mixed-Tier Vaults: Bronze 10 + Silver 9 + Gold 8 = 27 ADA)

test batch_collect_3_mixed_tiers_succeeds() {
  let ref1 = mock_utxo_ref(1, 0)
  let ref2 = mock_utxo_ref(2, 0)
  let ref3 = mock_utxo_ref(3, 0)

  let valid_from = t0 + cycle_duration
  let valid_to = valid_from + 60_000
  let new_due = valid_to + cycle_duration

  // Member #1: Cycle 1 -> 2 (Bronze, 10 ADA)
  // Member #2: Cycle 2 -> 3 (Bronze -> Silver upgrade, 9 ADA)
  // Member #3: Cycle 5 -> 6 (Silver -> Gold upgrade, 8 ADA)
  let d1_in = expected_vault_datum(1, 1, valid_from - 5_000)
  let d2_in = expected_vault_datum(2, 2, valid_from)
  let d3_in = expected_vault_datum(3, 5, valid_from - 1_200_000)

  let d1_out = expected_vault_datum(1, 2, new_due)
  let d2_out = expected_vault_datum(2, 3, new_due)
  let d3_out = expected_vault_datum(3, 6, new_due)

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> script_withdrawal(True, vault_policy, 0)
      |> tx_in(True, ref1.transaction_id, ref1.output_index, vault_val(1, 25_000_000), vault_addr)
      |> tx_in_inline_datum(True, d1_in)
      |> tx_in(True, ref2.transaction_id, ref2.output_index, vault_val(2, 20_000_000), vault_addr)
      |> tx_in_inline_datum(True, d2_in)
      |> tx_in(True, ref3.transaction_id, ref3.output_index, vault_val(3, 15_000_000), vault_addr)
      |> tx_in_inline_datum(True, d3_in)
      |> tx_out(True, vault_addr, vault_val(1, 15_000_000))
      |> tx_out_inline_datum(True, d1_out)
      |> tx_out(True, vault_addr, vault_val(2, 11_000_000))
      |> tx_out_inline_datum(True, d2_out)
      |> tx_out(True, vault_addr, vault_val(3, 7_000_000))
      |> tx_out_inline_datum(True, d3_out)
      // Total collected revenue = 10 + 9 + 8 = 27 ADA
      |> tx_out(True, provider_addr, from_lovelace(27_000_000))
      |> required_signer_hash(True, provider_pkh)
      |> complete()

  let d_void: Data = Void

  and {
    // All 3 spend handlers execute O(1) withdraw-zero check
    subscription_vault.subscription_vault.spend(
      oracle_policy,
      provider_addr,
      cycle_duration,
      base_fee,
      Some(d_void),
      BatchCharge,
      ref1,
      tx,
    ),
    subscription_vault.subscription_vault.spend(
      oracle_policy,
      provider_addr,
      cycle_duration,
      base_fee,
      Some(d_void),
      BatchCharge,
      ref2,
      tx,
    ),
    subscription_vault.subscription_vault.spend(
      oracle_policy,
      provider_addr,
      cycle_duration,
      base_fee,
      Some(d_void),
      BatchCharge,
      ref3,
      tx,
    ),
    // Central withdraw handler runs ONCE in O(N)
    subscription_vault.subscription_vault.withdraw(
      oracle_policy,
      provider_addr,
      cycle_duration,
      base_fee,
      Void,
      Script(vault_policy),
      tx,
    ),
  }
}

test batch_collect_fails_double_satisfaction_underpaid_provider() {
  // Attack: 3 vaults charged (10 + 9 + 8 = 27 ADA), but only 10 ADA sent to Provider
  let ref1 = mock_utxo_ref(1, 0)
  let ref2 = mock_utxo_ref(2, 0)
  let ref3 = mock_utxo_ref(3, 0)
  let valid_from = t0 + cycle_duration
  let valid_to = valid_from + 60_000
  let new_due = valid_to + cycle_duration

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> script_withdrawal(True, vault_policy, 0)
      |> tx_in(True, ref1.transaction_id, ref1.output_index, vault_val(1, 25_000_000), vault_addr)
      |> tx_in_inline_datum(True, expected_vault_datum(1, 1, valid_from))
      |> tx_in(True, ref2.transaction_id, ref2.output_index, vault_val(2, 20_000_000), vault_addr)
      |> tx_in_inline_datum(True, expected_vault_datum(2, 2, valid_from))
      |> tx_in(True, ref3.transaction_id, ref3.output_index, vault_val(3, 15_000_000), vault_addr)
      |> tx_in_inline_datum(True, expected_vault_datum(3, 5, valid_from))
      |> tx_out(True, vault_addr, vault_val(1, 15_000_000))
      |> tx_out_inline_datum(True, expected_vault_datum(1, 2, new_due))
      |> tx_out(True, vault_addr, vault_val(2, 11_000_000))
      |> tx_out_inline_datum(True, expected_vault_datum(2, 3, new_due))
      |> tx_out(True, vault_addr, vault_val(3, 7_000_000))
      |> tx_out_inline_datum(True, expected_vault_datum(3, 6, new_due))
      // Double satisfaction attempt: only 10 ADA paid instead of 27 ADA
      |> tx_out(True, provider_addr, from_lovelace(10_000_000))
      |> required_signer_hash(True, provider_pkh)
      |> complete()

  !subscription_vault.subscription_vault.withdraw(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Void,
    Script(vault_policy),
    tx,
  )
}

test batch_collect_fails_when_one_vault_is_early() fail {
  // Attack: Vault #1 & #2 are due, Vault #3 is 1ms early
  let ref1 = mock_utxo_ref(1, 0)
  let ref2 = mock_utxo_ref(2, 0)
  let ref3 = mock_utxo_ref(3, 0)
  let valid_from = t0 + cycle_duration
  let valid_to = valid_from + 60_000
  let new_due = valid_to + cycle_duration

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> script_withdrawal(True, vault_policy, 0)
      |> tx_in(True, ref1.transaction_id, ref1.output_index, vault_val(1, 25_000_000), vault_addr)
      |> tx_in_inline_datum(True, expected_vault_datum(1, 1, valid_from))
      |> tx_in(True, ref2.transaction_id, ref2.output_index, vault_val(2, 20_000_000), vault_addr)
      |> tx_in_inline_datum(True, expected_vault_datum(2, 2, valid_from))
      |> tx_in(True, ref3.transaction_id, ref3.output_index, vault_val(3, 15_000_000), vault_addr)
      |> tx_in_inline_datum(True, expected_vault_datum(3, 5, valid_from + 1))
      |> tx_out(True, vault_addr, vault_val(1, 15_000_000))
      |> tx_out_inline_datum(True, expected_vault_datum(1, 2, new_due))
      |> tx_out(True, vault_addr, vault_val(2, 11_000_000))
      |> tx_out_inline_datum(True, expected_vault_datum(2, 3, new_due))
      |> tx_out(True, vault_addr, vault_val(3, 7_000_000))
      |> tx_out_inline_datum(True, expected_vault_datum(3, 6, new_due))
      |> tx_out(True, provider_addr, from_lovelace(27_000_000))
      |> required_signer_hash(True, provider_pkh)
      |> complete()

  subscription_vault.subscription_vault.withdraw(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Void,
    Script(vault_policy),
    tx,
  )
}

test batch_collect_fails_on_cross_vault_ada_theft() fail {
  // Attack: Drains 15 ADA from Vault #1 (should be 10) and puts +5 ADA into Vault #2
  let ref1 = mock_utxo_ref(1, 0)
  let ref2 = mock_utxo_ref(2, 0)
  let valid_from = t0 + cycle_duration
  let valid_to = valid_from + 60_000
  let new_due = valid_to + cycle_duration

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> script_withdrawal(True, vault_policy, 0)
      |> tx_in(True, ref1.transaction_id, ref1.output_index, vault_val(1, 25_000_000), vault_addr)
      |> tx_in_inline_datum(True, expected_vault_datum(1, 1, valid_from))
      |> tx_in(True, ref2.transaction_id, ref2.output_index, vault_val(2, 20_000_000), vault_addr)
      |> tx_in_inline_datum(True, expected_vault_datum(2, 2, valid_from))
      // Stolen 5 ADA from Vault #1
      |> tx_out(True, vault_addr, vault_val(1, 10_000_000))
      |> tx_out_inline_datum(True, expected_vault_datum(1, 2, new_due))
      |> tx_out(True, vault_addr, vault_val(2, 16_000_000))
      |> tx_out_inline_datum(True, expected_vault_datum(2, 3, new_due))
      |> tx_out(True, provider_addr, from_lovelace(19_000_000))
      |> required_signer_hash(True, provider_pkh)
      |> complete()

  subscription_vault.subscription_vault.withdraw(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Void,
    Script(vault_policy),
    tx,
  )
}

test batch_charge_spend_fails_without_withdrawal() {
  let ref1 = mock_utxo_ref(1, 0)
  let tx =
    mocktail_tx()
      |> tx_in(True, ref1.transaction_id, ref1.output_index, vault_val(1, 25_000_000), vault_addr)
      |> tx_in_inline_datum(True, expected_vault_datum(1, 1, t0))
      |> complete()

  let d_void: Data = Void
  !subscription_vault.subscription_vault.spend(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Some(d_void),
    BatchCharge,
    ref1,
    tx,
  )
}

test batch_collect_fails_with_mint_in_same_tx() fail {
  let ref1 = mock_utxo_ref(1, 0)
  let valid_from = t0 + cycle_duration
  let valid_to = valid_from + 60_000
  let new_due = valid_to + cycle_duration

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> script_withdrawal(True, vault_policy, 0)
      |> tx_in(True, ref1.transaction_id, ref1.output_index, vault_val(1, 25_000_000), vault_addr)
      |> tx_in_inline_datum(True, expected_vault_datum(1, 1, valid_from))
      |> tx_out(True, vault_addr, vault_val(1, 15_000_000))
      |> tx_out_inline_datum(True, expected_vault_datum(1, 2, new_due))
      |> tx_out(True, provider_addr, from_lovelace(10_000_000))
      |> mint(True, -1, vault_policy, ref_asset_name(1))
      |> required_signer_hash(True, provider_pkh)
      |> complete()

  subscription_vault.subscription_vault.withdraw(
    oracle_policy,
    provider_addr,
    cycle_duration,
    base_fee,
    Void,
    Script(vault_policy),
    tx,
  )
}
