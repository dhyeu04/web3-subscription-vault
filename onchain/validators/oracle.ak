use aiken/collection/dict
use aiken/collection/list
use cardano/address.{Address, Script, from_script}
use cardano/assets.{PolicyId, lovelace_of, tokens}
use cardano/transaction.{
  InlineDatum, OutputReference, Transaction, find_input,
}
use subscription/constants.{oracle_token_name}
use subscription/types.{
  BurnOracle, InitOracle, NextId, OracleDatum, OracleMintRedeemer,
  OracleSpendRedeemer, StopOracle,
}
use subscription/utils.{
  is_clean_single_token_value, is_provider_authorized, total_lovelace_to,
}

/// Combined One-Shot Counter Oracle Validator (`mint` + `spend`).
///
/// Guarantees globally unique, strictly sequential Member IDs (#1, #2, #3...)
/// anchored by a unique State Thread Token minted via `utxo_ref`.
validator oracle(
  utxo_ref: OutputReference,
  provider: Address,
  base_fee: Int,
) {
  mint(redeemer: OracleMintRedeemer, policy_id: PolicyId, tx: Transaction) {
    let Transaction { inputs, outputs, mint, extra_signatories, withdrawals, .. } =
      tx
    expect [Pair(token_name, quantity)] =
      mint |> tokens(policy_id) |> dict.to_pairs()
    expect token_name == oracle_token_name

    when redeemer is {
      InitOracle -> {
        let oracle_address = from_script(policy_id)
        let is_utxo_consumed =
          list.any(inputs, fn(i) { i.output_reference == utxo_ref })

        // Oracle NFT must be locked immediately at the canonical Oracle script address
        // with initial state `next_member_id = 1` and clean Value
        expect [oracle_out] =
          list.filter(
            outputs,
            fn(o) { o.address.payment_credential == Script(policy_id) },
          )
        let out_lovelace = lovelace_of(oracle_out.value)
        let is_value_clean =
          is_clean_single_token_value(
            oracle_out.value,
            out_lovelace,
            policy_id,
            oracle_token_name,
          )
        let is_initial_datum =
          oracle_out.datum == InlineDatum(OracleDatum { next_member_id: 1 })
        let no_ref_script = oracle_out.reference_script == None

        and {
          (quantity == 1)?,
          is_utxo_consumed?,
          (oracle_out.address == oracle_address)?,
          is_value_clean?,
          is_initial_datum?,
          no_ref_script?,
        }
      }

      BurnOracle ->
        and {
          (quantity == -1)?,
          is_provider_authorized(provider, extra_signatories, withdrawals)?,
        }
    }
  }

  spend(
    datum_opt: Option<OracleDatum>,
    redeemer: OracleSpendRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    let Transaction { inputs, outputs, mint, extra_signatories, withdrawals, .. } =
      tx
    expect Some(OracleDatum { next_member_id }) = datum_opt
    expect Some(own_input) = find_input(inputs, own_ref)
    let own_address = own_input.output.address
    expect Script(policy_id) = own_address.payment_credential

    // Input must carry the authentic Oracle State Thread Token
    expect [Pair(token_name, 1)] =
      own_input.output.value |> tokens(policy_id) |> dict.to_pairs()
    expect token_name == oracle_token_name

    when redeemer is {
      NextId -> {
        let canonical_address = from_script(policy_id)
        expect own_address == canonical_address
        // Must have exactly 1 continuing Oracle output at the canonical Oracle address
        expect [oracle_out] =
          list.filter(
            outputs,
            fn(o) { o.address.payment_credential == Script(policy_id) },
          )

        let in_lovelace = lovelace_of(own_input.output.value)
        let out_lovelace = lovelace_of(oracle_out.value)

        let is_value_clean =
          is_clean_single_token_value(
            oracle_out.value,
            out_lovelace,
            policy_id,
            oracle_token_name,
          )
        let is_ada_preserved = out_lovelace >= in_lovelace
        let is_datum_incremented =
          oracle_out.datum == InlineDatum(
            OracleDatum { next_member_id: next_member_id + 1 },
          )
        let no_ref_script = oracle_out.reference_script == None
        // Prevents griefing/skipping member IDs without paying Cycle 1 base_fee
        let is_fee_paid = total_lovelace_to(outputs, provider) >= base_fee

        and {
          (oracle_out.address == canonical_address)?,
          is_value_clean?,
          is_ada_preserved?,
          is_datum_incremented?,
          no_ref_script?,
          is_fee_paid?,
        }
      }

      StopOracle -> {
        expect [Pair(burned_name, -1)] =
          mint |> tokens(policy_id) |> dict.to_pairs()
        and {
          (burned_name == oracle_token_name)?,
          is_provider_authorized(provider, extra_signatories, withdrawals)?,
        }
      }
    }
  }

  else(_) {
    fail
  }
}
