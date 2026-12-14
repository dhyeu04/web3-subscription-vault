/// On-chain sequential counter state for assigning unique Member IDs (#1, #2, #3...)
pub type OracleDatum {
  next_member_id: Int,
}

/// Oracle minting actions (one-shot initialization & admin shutdown)
pub type OracleMintRedeemer {
  InitOracle
  BurnOracle
}

/// Oracle spending actions
pub type OracleSpendRedeemer {
  NextId
  StopOracle
}

/// Core subscription accounting state embedded inside CIP-68 `extra` field
pub type VaultState {
  member_id: Int,
  paid_cycles: Int,
  next_due: Int,
}

/// Standard CIP-68 Reference NFT Datum: Constr 0 [metadata, version, extra]
pub type CIP68VaultDatum {
  metadata: Pairs<ByteArray, Data>,
  version: Int,
  extra: VaultState,
}

/// Minting / Burning redeemer for CIP-68 Membership NFT pairs
pub type VaultMintRedeemer {
  MintMember
  BurnMember
}

/// Spending redeemer for Subscription Vault UTxOs
pub type VaultSpendRedeemer {
  TopUp
  SingleCharge
  BatchCharge
  Cancel
}
