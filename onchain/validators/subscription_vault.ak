use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/primitive/bytearray
use cardano/address.{Address, Credential, Script, from_script}
use cardano/assets.{AssetName, PolicyId, lovelace_of, quantity_of, tokens, zero}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
}
use subscription/constants.{
  min_vault_lovelace, oracle_token_name, prefix_100, prefix_222,
}
use subscription/types.{
  BatchCharge, BurnMember, CIP68VaultDatum, Cancel, MintMember, OracleDatum,
  SingleCharge, TopUp, VaultMintRedeemer, VaultSpendRedeemer, VaultState,
}
use subscription/utils.{
  calculate_cycle_fee, expected_vault_datum, extract_valid_time_bounds,
  is_clean_single_token_value, is_provider_authorized, ref_asset_name,
  total_lovelace_to, user_asset_name, user_name_from_ref,
}

/// Sort a 2-element CIP-68 mint/burn token list so (100) Ref NFT is first and (222) User NFT is second.
fn order_cip68_pair(
  a: Pair<AssetName, Int>,
  b: Pair<AssetName, Int>,
) -> (Pair<AssetName, Int>, Pair<AssetName, Int>) {
  if bytearray.starts_with(a.1st, prefix_100) {
    (a, b)
  } else {
    (b, a)
  }
}

/// Count how many inputs in the transaction belong to `own_hash` script credential.
fn count_script_inputs(inputs: List<Input>, own_hash: PolicyId) -> Int {
  list.foldl(
    inputs,
    0,
    fn(i, acc) {
      if i.output.address.payment_credential == Script(own_hash) {
        acc + 1
      } else {
        acc
      }
    },
  )
}

/// Extract the unique CIP-68 (100) Reference NFT name held in a Vault UTxO.
fn extract_ref_name(output: Output, own_hash: PolicyId) -> AssetName {
  expect [Pair(ref_name, 1)] =
    output.value |> tokens(own_hash) |> dict.to_pairs()
  expect bytearray.starts_with(ref_name, prefix_100)
  ref_name
}

/// Validate a single Vault transition for `Charge` (used by both SingleCharge and BatchCharge).
/// Returns the discounted cycle fee deducted from this Vault.
fn validate_single_charge_transition(
  inp: Input,
  out: Output,
  own_hash: PolicyId,
  vault_address: Address,
  valid_from: Int,
  new_next_due: Int,
  base_fee: Int,
) -> Int {
  // Both input and continuing output must reside at the canonical Vault script address
  expect inp.output.address == vault_address
  expect out.address == vault_address
  expect out.reference_script == None

  let ref_name = extract_ref_name(inp.output, own_hash)

  // Parse current Vault state from inline CIP-68 datum
  expect InlineDatum(raw_in_datum) = inp.output.datum
  expect CIP68VaultDatum {
    extra: VaultState { member_id, paid_cycles, next_due },
    ..
  } = raw_in_datum

  // Ensure Ref NFT name matches the member_id stored in datum
  expect ref_name == ref_asset_name(member_id)

  // Strict time check: NEVER allow charging before `next_due`
  expect valid_from >= next_due

  // Advance exactly 1 cycle (even if charged late, no back-charging missed cycles)
  let new_cycles = paid_cycles + 1
  let fee = calculate_cycle_fee(base_fee, new_cycles)

  // Ensure Vault has sufficient balance (fee + min-UTxO) and loses AT MOST `fee`
  let in_lovelace = lovelace_of(inp.output.value)
  let out_lovelace = lovelace_of(out.value)
  expect in_lovelace >= fee + min_vault_lovelace
  expect out_lovelace >= in_lovelace - fee
  expect is_clean_single_token_value(out.value, out_lovelace, own_hash, ref_name)

  // Enforce atomic on-chain update of BOTH CIP-68 dynamic metadata (tier, discount, image, ...) and `extra`
  expect
    out.datum == InlineDatum(
      expected_vault_datum(member_id, new_cycles, new_next_due),
    )

  fee
}

/// O(N) single-pass lockstep validator for Batch Collect (`withdraw` handler).
/// Vault inputs and continuing Vault outputs are traversed 1-to-1 in identical order,
/// eliminating O(N^2) scans and making Double Satisfaction mathematically impossible.
fn validate_batch_lockstep(
  vault_inputs: List<Input>,
  vault_outputs: List<Output>,
  own_hash: PolicyId,
  vault_address: Address,
  valid_from: Int,
  new_next_due: Int,
  base_fee: Int,
  acc_fee: Int,
) -> Int {
  when (vault_inputs, vault_outputs) is {
    ([], []) -> acc_fee
    ([inp, ..rest_in], [out, ..rest_out]) -> {
      let fee =
        validate_single_charge_transition(
          inp,
          out,
          own_hash,
          vault_address,
          valid_from,
          new_next_due,
          base_fee,
        )
      validate_batch_lockstep(
        rest_in,
        rest_out,
        own_hash,
        vault_address,
        valid_from,
        new_next_due,
        base_fee,
        acc_fee + fee,
      )
    }
    _ -> fail
  }
}

/// Multi-purpose Plutus V3 Web3 Subscription Vault Validator.
///
/// Purposes:
/// - `mint`:     `MintMember` (Subscribe with Oracle sequential ID + CIP-68 pair) & `BurnMember` (Cancel)
/// - `spend`:    `TopUp`, `SingleCharge`, `BatchCharge` (delegates to Withdraw-Zero!), `Cancel`
/// - `withdraw`: Centralized O(N) `Batch Collect` engine using the Withdraw-Zero Trick
/// - `publish`:  Allows registering the script stake credential for Withdraw-Zero
validator subscription_vault(
  oracle_policy: PolicyId,
  provider: Address,
  cycle_duration: Int,
  base_fee: Int,
) {
  mint(redeemer: VaultMintRedeemer, own_policy: PolicyId, tx: Transaction) {
    let Transaction { inputs, outputs, mint, validity_range, .. } = tx
    let own_tokens = mint |> tokens(own_policy) |> dict.to_pairs()
    expect [first, second] = own_tokens
    let (Pair(ref_name, ref_qty), Pair(user_name, user_qty)) =
      order_cip68_pair(first, second)

    let vault_address = from_script(own_policy)

    when redeemer is {
      MintMember -> {
        // 1. Read unique sequential Member ID from the spent Oracle UTxO
        let oracle_address = from_script(oracle_policy)
        expect [oracle_input] =
          list.filter(
            inputs,
            fn(i) {
              i.output.address == oracle_address && quantity_of(
                i.output.value,
                oracle_policy,
                oracle_token_name,
              ) == 1
            },
          )
        expect InlineDatum(raw_oracle_datum) = oracle_input.output.datum
        expect OracleDatum { next_member_id } = raw_oracle_datum

        // 2. Enforce exact deterministic CIP-68 pair names & quantities (+1 each)
        let expected_ref = ref_asset_name(next_member_id)
        let expected_user = user_asset_name(next_member_id)
        let is_mint_valid =
          and {
            ref_name == expected_ref,
            user_name == expected_user,
            ref_qty == 1,
            user_qty == 1,
          }

        // 3. Enforce bounded validity window so `next_due` cannot be pushed into the far future
        let (_, valid_to) = extract_valid_time_bounds(validity_range)
        let next_due = valid_to + cycle_duration

        // 4. Require exactly 1 Vault output carrying Reference NFT (100), prepaid ADA, and valid CIP-68 datum
        expect [vault_out] =
          list.filter(
            outputs,
            fn(o) { o.address.payment_credential == Script(own_policy) },
          )
        let out_lovelace = lovelace_of(vault_out.value)
        let is_vault_valid =
          and {
            vault_out.address == vault_address,
            vault_out.reference_script == None,
            out_lovelace >= min_vault_lovelace,
            is_clean_single_token_value(
              vault_out.value,
              out_lovelace,
              own_policy,
              expected_ref,
            ),
            vault_out.datum == InlineDatum(
              expected_vault_datum(next_member_id, 1, next_due),
            ),
          }

        // 5. Cycle 1 fee (base_fee = 10 ADA) must be paid immediately to Provider
        let is_cycle1_paid = total_lovelace_to(outputs, provider) >= base_fee

        // 6. Disallow spending existing Vault UTxOs during Subscribe
        let no_vault_inputs = count_script_inputs(inputs, own_policy) == 0

        and {
          is_mint_valid?,
          is_vault_valid?,
          is_cycle1_paid?,
          no_vault_inputs?,
        }
      }

      BurnMember -> {
        let names_valid =
          and {
            bytearray.starts_with(ref_name, prefix_100),
            bytearray.starts_with(user_name, prefix_222),
            user_name == user_name_from_ref(ref_name),
          }
        // Must spend the matching Vault UTxO carrying the Reference NFT (100)
        let has_matching_vault_input =
          list.any(
            inputs,
            fn(i) {
              i.output.address == vault_address && quantity_of(
                i.output.value,
                own_policy,
                ref_name,
              ) == 1
            },
          )

        and {
          names_valid?,
          (ref_qty == -1)?,
          (user_qty == -1)?,
          has_matching_vault_input?,
        }
      }
    }
  }

  spend(
    _datum_opt: Option<Data>,
    redeemer: VaultSpendRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(own_input) = find_input(tx.inputs, own_ref)
    expect Script(own_hash) = own_input.output.address.payment_credential

    when redeemer is {
      // Withdraw-Zero Trick: Ultra-low-ExUnits O(1) delegation check!
      // Datum is intentionally typed as `Option<Data>` to avoid N redundant CBOR decodes;
      // all accounting, time-bounds, datum transitions, and Double Satisfaction protection
      // run ONCE centrally inside the `withdraw` handler.
      BatchCharge -> pairs.has_key(tx.withdrawals, Script(own_hash))?

      TopUp -> {
        let Transaction { inputs, outputs, mint, .. } = tx
        let vault_address = from_script(own_hash)
        expect own_input.output.address == vault_address
        let ref_name = extract_ref_name(own_input.output, own_hash)

        // Single script input & single continuing output prevents Double Satisfaction
        let single_input = count_script_inputs(inputs, own_hash) == 1
        expect [cont_out] =
          list.filter(
            outputs,
            fn(o) { o.address.payment_credential == Script(own_hash) },
          )

        let in_lovelace = lovelace_of(own_input.output.value)
        let out_lovelace = lovelace_of(cont_out.value)

        and {
          single_input?,
          (mint == zero)?,
          (cont_out.address == vault_address)?,
          (cont_out.reference_script == None)?,
          (out_lovelace > in_lovelace)?,
          is_clean_single_token_value(
            cont_out.value,
            out_lovelace,
            own_hash,
            ref_name,
          )?,
          // Byte-for-byte preservation of CIP-68 metadata, version, and VaultState
          (cont_out.datum == own_input.output.datum)?,
        }
      }

      SingleCharge -> {
        let Transaction {
          inputs,
          outputs,
          mint,
          withdrawals,
          extra_signatories,
          validity_range,
          ..
        } = tx
        let vault_address = from_script(own_hash)
        let single_input = count_script_inputs(inputs, own_hash) == 1
        let (valid_from, valid_to) = extract_valid_time_bounds(validity_range)
        let new_next_due = valid_to + cycle_duration

        expect [cont_out] =
          list.filter(
            outputs,
            fn(o) { o.address.payment_credential == Script(own_hash) },
          )

        let fee =
          validate_single_charge_transition(
            own_input,
            cont_out,
            own_hash,
            vault_address,
            valid_from,
            new_next_due,
            base_fee,
          )

        and {
          single_input?,
          (mint == zero)?,
          is_provider_authorized(provider, extra_signatories, withdrawals)?,
          (total_lovelace_to(outputs, provider) >= fee)?,
        }
      }

      Cancel -> {
        let Transaction { inputs, outputs, mint, .. } = tx
        let vault_address = from_script(own_hash)
        expect own_input.output.address == vault_address
        let ref_name = extract_ref_name(own_input.output, own_hash)
        let user_name = user_name_from_ref(ref_name)

        // Single Vault cancel per tx; ledger guarantees the User NFT (222) holder signed
        // because burning `user_name` (-1) requires spending the holder's wallet UTxO.
        let single_input = count_script_inputs(inputs, own_hash) == 1
        let no_vault_outputs =
          !list.any(
            outputs,
            fn(o) { o.address.payment_credential == Script(own_hash) },
          )

        and {
          single_input?,
          no_vault_outputs?,
          (quantity_of(mint, own_hash, ref_name) == -1)?,
          (quantity_of(mint, own_hash, user_name) == -1)?,
        }
      }
    }
  }

  withdraw(_redeemer: Data, account: Credential, tx: Transaction) {
    let Transaction {
      inputs,
      outputs,
      mint,
      withdrawals,
      extra_signatories,
      validity_range,
      ..
    } = tx

    expect Script(own_hash) = account
    let vault_address = from_script(own_hash)

    // 1. Provider must authorize the batch collection once
    expect is_provider_authorized(provider, extra_signatories, withdrawals)

    // 2. No minting/burning allowed during Batch Collect
    expect mint == zero

    // 3. Validate bounded transaction time range once
    let (valid_from, valid_to) = extract_valid_time_bounds(validity_range)
    let new_next_due = valid_to + cycle_duration

    // 4. Filter all Vault inputs & Vault outputs once
    let vault_inputs =
      list.filter(
        inputs,
        fn(i) { i.output.address.payment_credential == Script(own_hash) },
      )
    let vault_outputs =
      list.filter(
        outputs,
        fn(o) { o.address.payment_credential == Script(own_hash) },
      )

    // Must process at least 1 Vault
    expect vault_inputs != []

    // 5. O(N) lockstep validation across all Vaults, accumulating exact total fees
    let total_fee =
      validate_batch_lockstep(
        vault_inputs,
        vault_outputs,
        own_hash,
        vault_address,
        valid_from,
        new_next_due,
        base_fee,
        0,
      )

    // 6. Provider must receive at least the exact sum of all discounted fees
    (total_lovelace_to(outputs, provider) >= total_fee)?
  }

  publish(_redeemer: Data, certificate: Certificate, tx: Transaction) {
    when certificate is {
      RegisterCredential { .. } -> True
      UnregisterCredential { .. } ->
        is_provider_authorized(provider, tx.extra_signatories, tx.withdrawals)
      _ -> False
    }
  }

  else(_) {
    fail
  }
}
