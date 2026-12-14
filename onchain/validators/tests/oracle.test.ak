use cardano/address.{Address, from_script}
use cardano/assets.{add, from_lovelace}
use cardano/transaction.{OutputReference}
use mocktail.{
  complete, mint, mock_policy_id, mock_pub_key_address, mock_pub_key_hash,
  mock_tx_hash, mock_utxo_ref, mocktail_tx, required_signer_hash, tx_in,
  tx_in_inline_datum, tx_out, tx_out_inline_datum,
}
use oracle
use subscription/constants.{oracle_token_name}
use subscription/types.{
  BurnOracle, InitOracle, NextId, OracleDatum, StopOracle,
}

const seed_ref: OutputReference = mock_utxo_ref(0, 0)

const oracle_policy = mock_policy_id(1)

const oracle_addr: Address = from_script(oracle_policy)

const provider_addr: Address = mock_pub_key_address(0, None)

const provider_pkh = mock_pub_key_hash(0)

const user_addr: Address = mock_pub_key_address(1, None)

const base_fee: Int = 10_000_000

fn oracle_val(lovelace: Int) {
  from_lovelace(lovelace) |> add(oracle_policy, oracle_token_name, 1)
}

test init_oracle_succeeds() {
  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          seed_ref.transaction_id,
          seed_ref.output_index,
          from_lovelace(5_000_000),
          provider_addr,
        )
      |> mint(True, 1, oracle_policy, oracle_token_name)
      |> tx_out(True, oracle_addr, oracle_val(2_000_000))
      |> tx_out_inline_datum(True, OracleDatum { next_member_id: 1 })
      |> complete()

  oracle.oracle.mint(seed_ref, provider_addr, base_fee, InitOracle, oracle_policy, tx)
}

test init_oracle_fails_without_seed_utxo() {
  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          mock_tx_hash(9),
          0,
          from_lovelace(5_000_000),
          provider_addr,
        )
      |> mint(True, 1, oracle_policy, oracle_token_name)
      |> tx_out(True, oracle_addr, oracle_val(2_000_000))
      |> tx_out_inline_datum(True, OracleDatum { next_member_id: 1 })
      |> complete()

  !oracle.oracle.mint(seed_ref, provider_addr, base_fee, InitOracle, oracle_policy, tx)
}

test init_oracle_fails_with_wrong_start_id() {
  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          seed_ref.transaction_id,
          seed_ref.output_index,
          from_lovelace(5_000_000),
          provider_addr,
        )
      |> mint(True, 1, oracle_policy, oracle_token_name)
      |> tx_out(True, oracle_addr, oracle_val(2_000_000))
      |> tx_out_inline_datum(True, OracleDatum { next_member_id: 5 })
      |> complete()

  !oracle.oracle.mint(seed_ref, provider_addr, base_fee, InitOracle, oracle_policy, tx)
}

test oracle_next_id_succeeds() {
  let oracle_ref = mock_utxo_ref(2, 0)
  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          oracle_ref.transaction_id,
          oracle_ref.output_index,
          oracle_val(2_000_000),
          oracle_addr,
        )
      |> tx_in_inline_datum(True, OracleDatum { next_member_id: 1 })
      |> tx_out(True, oracle_addr, oracle_val(2_000_000))
      |> tx_out_inline_datum(True, OracleDatum { next_member_id: 2 })
      |> tx_out(True, provider_addr, from_lovelace(base_fee))
      |> complete()

  oracle.oracle.spend(
    seed_ref,
    provider_addr,
    base_fee,
    Some(OracleDatum { next_member_id: 1 }),
    NextId,
    oracle_ref,
    tx,
  )
}

test oracle_next_id_fails_if_skipped_id() {
  let oracle_ref = mock_utxo_ref(2, 0)
  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          oracle_ref.transaction_id,
          oracle_ref.output_index,
          oracle_val(2_000_000),
          oracle_addr,
        )
      |> tx_in_inline_datum(True, OracleDatum { next_member_id: 1 })
      |> tx_out(True, oracle_addr, oracle_val(2_000_000))
      |> tx_out_inline_datum(True, OracleDatum { next_member_id: 3 })
      |> tx_out(True, provider_addr, from_lovelace(base_fee))
      |> complete()

  !oracle.oracle.spend(
    seed_ref,
    provider_addr,
    base_fee,
    Some(OracleDatum { next_member_id: 1 }),
    NextId,
    oracle_ref,
    tx,
  )
}

test oracle_next_id_fails_without_provider_fee() {
  let oracle_ref = mock_utxo_ref(2, 0)
  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          oracle_ref.transaction_id,
          oracle_ref.output_index,
          oracle_val(2_000_000),
          oracle_addr,
        )
      |> tx_in_inline_datum(True, OracleDatum { next_member_id: 1 })
      |> tx_out(True, oracle_addr, oracle_val(2_000_000))
      |> tx_out_inline_datum(True, OracleDatum { next_member_id: 2 })
      |> tx_out(True, user_addr, from_lovelace(base_fee))
      |> complete()

  !oracle.oracle.spend(
    seed_ref,
    provider_addr,
    base_fee,
    Some(OracleDatum { next_member_id: 1 }),
    NextId,
    oracle_ref,
    tx,
  )
}

test oracle_next_id_fails_if_ada_drained() {
  let oracle_ref = mock_utxo_ref(2, 0)
  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          oracle_ref.transaction_id,
          oracle_ref.output_index,
          oracle_val(3_000_000),
          oracle_addr,
        )
      |> tx_in_inline_datum(True, OracleDatum { next_member_id: 1 })
      |> tx_out(True, oracle_addr, oracle_val(2_000_000))
      |> tx_out_inline_datum(True, OracleDatum { next_member_id: 2 })
      |> tx_out(True, provider_addr, from_lovelace(base_fee))
      |> complete()

  !oracle.oracle.spend(
    seed_ref,
    provider_addr,
    base_fee,
    Some(OracleDatum { next_member_id: 1 }),
    NextId,
    oracle_ref,
    tx,
  )
}

test stop_oracle_succeeds_by_provider() {
  let oracle_ref = mock_utxo_ref(2, 0)
  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          oracle_ref.transaction_id,
          oracle_ref.output_index,
          oracle_val(2_000_000),
          oracle_addr,
        )
      |> tx_in_inline_datum(True, OracleDatum { next_member_id: 4 })
      |> mint(True, -1, oracle_policy, oracle_token_name)
      |> required_signer_hash(True, provider_pkh)
      |> complete()

  and {
    oracle.oracle.spend(
      seed_ref,
      provider_addr,
      base_fee,
      Some(OracleDatum { next_member_id: 4 }),
      StopOracle,
      oracle_ref,
      tx,
    ),
    oracle.oracle.mint(
      seed_ref,
      provider_addr,
      base_fee,
      BurnOracle,
      oracle_policy,
      tx,
    ),
  }
}

test stop_oracle_fails_without_provider_sig() {
  let oracle_ref = mock_utxo_ref(2, 0)
  let tx =
    mocktail_tx()
      |> tx_in(
          True,
          oracle_ref.transaction_id,
          oracle_ref.output_index,
          oracle_val(2_000_000),
          oracle_addr,
        )
      |> tx_in_inline_datum(True, OracleDatum { next_member_id: 4 })
      |> mint(True, -1, oracle_policy, oracle_token_name)
      |> required_signer_hash(True, mock_pub_key_hash(9))
      |> complete()

  !oracle.oracle.spend(
    seed_ref,
    provider_addr,
    base_fee,
    Some(OracleDatum { next_member_id: 4 }),
    StopOracle,
    oracle_ref,
    tx,
  )
}
