use aiken/fuzz
use cardano/address.{Address, Script, from_script}
use cardano/assets.{add, from_lovelace}
use mocktail.{
  complete, invalid_before, invalid_hereafter, mock_policy_id,
  mock_pub_key_address, mock_pub_key_hash, mock_utxo_ref, mocktail_tx,
  required_signer_hash, script_withdrawal, tx_in, tx_in_inline_datum, tx_out,
  tx_out_inline_datum,
}
use subscription/constants.{min_vault_lovelace}
use subscription/types.{SingleCharge, TopUp}
use subscription/utils.{
  calculate_cycle_fee, expected_vault_datum, ref_asset_name,
}
use subscription_vault

const oracle_policy = mock_policy_id(1)

const vault_policy = mock_policy_id(2)

const vault_addr: Address = from_script(vault_policy)

const provider_addr: Address = mock_pub_key_address(0, None)

const provider_pkh = mock_pub_key_hash(0)

const cycle_duration: Int = 600_000

const base_fee: Int = 10_000_000

const base_time: Int = 1_700_000_000_000

fn vault_val(member_id: Int, lovelace: Int) {
  from_lovelace(lovelace) |> add(vault_policy, ref_asset_name(member_id), 1)
}

fn fuzzer_single_charge() -> Fuzzer<(Int, Int, Int, Int)> {
  fuzz.map4(
    fuzz.int_between(1, 1000),
    fuzz.int_between(1, 20),
    fuzz.int_between(0, 100_000_000),
    fuzz.int_between(0, 3_600_000),
    fn(member_id, paid_cycles, extra_ada, late_delay) {
      (member_id, paid_cycles, extra_ada, late_delay)
    },
  )
}

fn fuzzer_topup() -> Fuzzer<(Int, Int, Int)> {
  fuzz.map3(
    fuzz.int_between(1, 1000),
    fuzz.int_between(1, 30),
    fuzz.int_between(1, 50_000_000),
    fn(member_id, paid_cycles, added_lovelace) {
      (member_id, paid_cycles, added_lovelace)
    },
  )
}

fn fuzzer_three_tiers() -> Fuzzer<(Int, Int, Int)> {
  fuzz.map3(
    fuzz.int_between(1, 15),
    fuzz.int_between(1, 15),
    fuzz.int_between(1, 15),
    fn(c1, c2, c3) { (c1, c2, c3) },
  )
}

test prop_cycle_fee_tiers_and_monotonicity(
  cycle via fuzz.int_between(1, 500),
) {
  let fee = calculate_cycle_fee(base_fee, cycle)
  let next_fee = calculate_cycle_fee(base_fee, cycle + 1)

  let matches_tier =
    if cycle <= 2 {
      fee == 10_000_000
    } else if cycle <= 5 {
      fee == 9_000_000
    } else {
      fee == 8_000_000
    }

  and {
    matches_tier,
    next_fee <= fee,
    fee > 0,
  }
}

test prop_single_charge_valid_across_tiers_and_delays(
  input via fuzzer_single_charge(),
) {
  let (member_id, paid_cycles, extra_ada, late_delay) = input
  let new_cycles = paid_cycles + 1
  let fee = calculate_cycle_fee(base_fee, new_cycles)
  let in_lovelace = fee + min_vault_lovelace + extra_ada
  let out_lovelace = in_lovelace - fee

  let old_due = base_time + cycle_duration
  let valid_from = old_due + late_delay
  let valid_to = valid_from + 60_000
  let new_due = valid_to + cycle_duration

  let old_datum = expected_vault_datum(member_id, paid_cycles, old_due)
  let new_datum = expected_vault_datum(member_id, new_cycles, new_due)
  let datum_data: Data = old_datum
  let vault_ref = mock_utxo_ref(1, 0)

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(member_id, in_lovelace),
          vault_addr,
        )
      |> tx_in_inline_datum(True, old_datum)
      |> tx_out(True, vault_addr, vault_val(member_id, out_lovelace))
      |> tx_out_inline_datum(True, new_datum)
      |> tx_out(True, provider_addr, from_lovelace(fee))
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

test prop_early_charge_always_rejected(
  early_ms via fuzz.int_between(1, 600_000),
) fail {
  let old_due = base_time + cycle_duration
  let valid_from = old_due - early_ms
  let valid_to = valid_from + 60_000
  let new_due = valid_to + cycle_duration

  let old_datum = expected_vault_datum(1, 1, old_due)
  let new_datum = expected_vault_datum(1, 2, new_due)
  let datum_data: Data = old_datum
  let vault_ref = mock_utxo_ref(1, 0)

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

test prop_topup_always_preserves_datum(input via fuzzer_topup()) {
  let (member_id, paid_cycles, added_lovelace) = input
  let initial_ada = 5_000_000
  let datum =
    expected_vault_datum(member_id, paid_cycles, base_time + cycle_duration)
  let datum_data: Data = datum
  let vault_ref = mock_utxo_ref(2, 0)

  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          vault_ref.transaction_id,
          vault_ref.output_index,
          vault_val(member_id, initial_ada),
          vault_addr,
        )
      |> tx_in_inline_datum(True, datum)
      |> tx_out(
          True,
          vault_addr,
          vault_val(member_id, initial_ada + added_lovelace),
        )
      |> tx_out_inline_datum(True, datum)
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

test prop_batch_collect_3_random_tiers(cycles via fuzzer_three_tiers()) {
  let (c1, c2, c3) = cycles
  let f1 = calculate_cycle_fee(base_fee, c1 + 1)
  let f2 = calculate_cycle_fee(base_fee, c2 + 1)
  let f3 = calculate_cycle_fee(base_fee, c3 + 1)

  let valid_from = base_time + cycle_duration
  let valid_to = valid_from + 60_000
  let new_due = valid_to + cycle_duration

  let r1 = mock_utxo_ref(1, 0)
  let r2 = mock_utxo_ref(2, 0)
  let r3 = mock_utxo_ref(3, 0)

  let b1 = f1 + min_vault_lovelace + 5_000_000
  let b2 = f2 + min_vault_lovelace + 5_000_000
  let b3 = f3 + min_vault_lovelace + 5_000_000

  let tx =
    mocktail_tx()
      |> invalid_before(True, valid_from)
      |> invalid_hereafter(True, valid_to)
      |> script_withdrawal(True, vault_policy, 0)
      |> tx_in(True, r1.transaction_id, r1.output_index, vault_val(1, b1), vault_addr)
      |> tx_in_inline_datum(True, expected_vault_datum(1, c1, valid_from - 10_000))
      |> tx_in(True, r2.transaction_id, r2.output_index, vault_val(2, b2), vault_addr)
      |> tx_in_inline_datum(True, expected_vault_datum(2, c2, valid_from))
      |> tx_in(True, r3.transaction_id, r3.output_index, vault_val(3, b3), vault_addr)
      |> tx_in_inline_datum(True, expected_vault_datum(3, c3, valid_from - 500_000))
      |> tx_out(True, vault_addr, vault_val(1, b1 - f1))
      |> tx_out_inline_datum(True, expected_vault_datum(1, c1 + 1, new_due))
      |> tx_out(True, vault_addr, vault_val(2, b2 - f2))
      |> tx_out_inline_datum(True, expected_vault_datum(2, c2 + 1, new_due))
      |> tx_out(True, vault_addr, vault_val(3, b3 - f3))
      |> tx_out_inline_datum(True, expected_vault_datum(3, c3 + 1, new_due))
      |> tx_out(True, provider_addr, from_lovelace(f1 + f2 + f3))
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
