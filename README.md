# 🏆 Web3 Subscription Vault — Giao Thức Thu Phí Thuê Bao Định Kỳ & Thẻ Hội Viên Động CIP-68

[![Cardano Network](https://img.shields.io/badge/Cardano-Preprod%20Testnet-0033AD.svg?style=flat-square)](https://preprod.cardanoscan.io/)
[![Aiken](https://img.shields.io/badge/Aiken-v1.1.24%20(Plutus%20V3)-6F42C1.svg?style=flat-square)](https://aiken-lang.org/)
[![MeshJS](https://img.shields.io/badge/Off--chain-MeshJS%20v1.9.1-10B981.svg?style=flat-square)](https://meshjs.dev/)
[![Frontend](https://img.shields.io/badge/Frontend-Next.js%2016%20(App%20Router)-black.svg?style=flat-square)](https://nextjs.org/)
[![Testing](https://img.shields.io/badge/Tests-Vodka%20%7C%20Aiken%20Fuzz%20%7C%20Scalus%20VM%20%7C%20Fast--Check-F59E0B.svg?style=flat-square)](https://github.com/sidan-lab/vodka)

> **Đồ án cuối khóa Building with Aiken (Cardano2VN 2026)** — Hoàn thiện đầy đủ cả **Phần Cơ bản** lẫn **Phần Nâng cao (`Batch Collect` sử dụng kỹ thuật Plutus V3 Withdraw-Zero Trick + CIP-33 Reference Scripts + O(N) Lockstep Verification)**.

---

## 1. Tổng Quan Kiến Trúc & Điểm Nổi Bật

### Thông Số Giao Thức (Chuẩn Đề Bài)
| Tham Số | Kiểu On-Chain | Giá Trị Chuẩn |
| :--- | :--- | :--- |
| **Nhà cung cấp (`provider`)** | `cardano/address.{Address}` | Địa chỉ ví nhận thanh toán của Provider |
| **Chu kỳ thanh toán (`cycle_duration`)** | `Int` (POSIXTime ms) | `600_000` ms (**10 phút**) |
| **Mức phí gốc (`base_fee`)** | `Int` (Lovelace) | `10_000_000` (**10 ADA / chu kỳ**) |
| **Ngưỡng tối thiểu Vault (`min_vault_lovelace`)** | `Int` (Lovelace) | `2_000_000` (**2 ADA**, bảo đảm min-UTxO continuing output) |
| **Khung thời gian tối đa (`max_tx_validity_window`)** | `Int` (POSIXTime ms) | `180_000` ms (**3 phút**, chống gian lận đẩy hạn hoặc truy thu) |

### Bảng Hạng Thẻ Động CIP-68 & Ưu Đãi Tự Động On-Chain
| Hạng Thẻ | Số Kỳ Đã Thanh Toán | Ưu Đãi Giảm Giá | Phí Thực Thu Kỳ Đó | Metadata CIP-68 Cập Nhật Động |
| :---: | :---: | :---: | :---: | :--- |
| **Bronze** *(Đồng)* | Kỳ **1 → 2** | **0%** | **10 ADA** | `tier: "Bronze"`, `discount: "0%"`, `image` Bronze |
| **Silver** *(Bạc)* | Kỳ **3 → 5** | **10%** | **9 ADA** | `tier: "Silver"`, `discount: "10%"`, `image` Silver |
| **Gold** *(Vàng)* | Từ Kỳ **6** trở đi | **20%** | **8 ADA** | `tier: "Gold"`, `discount: "20%"`, `image` Gold |

---

## 2. Kiến Trúc Smart Contracts (Aiken Plutus V3)

Hệ thống gồm đúng **2 Multi-Purpose Validators** tinh gọn (tổng cộng chỉ `1,990 B + 4,650 B` ở bản biên dịch `--trace-level silent`), kết hợp **CIP-33 Reference Scripts** để tối ưu phí giao dịch xuống mức thấp nhất:

```mermaid
flowchart LR
    subgraph Oracle["1. oracle.ak (1,990 B)"]
        OM["mint: InitOracle (One-Shot) / BurnOracle"]
        OS["spend: NextId (next_member_id + 1) / StopOracle"]
    end

    subgraph Vault["2. subscription_vault.ak (4,650 B)"]
        VM["mint: MintMember (100+222) / BurnMember (-1,-1)"]
        VS["spend: TopUp | SingleCharge | BatchCharge (O(1)) | Cancel"]
        VW["withdraw: Batch Collect Central Engine (O(N) Lockstep)"]
        VP["publish: RegisterCredential / UnregisterCredential"]
    end

    User["Subscriber Wallet"] -->|"Subscribe (10 ADA + Budget)"| OS
    OS -->|"Sequential ID #N"| VM
    VM -->|"Ref NFT (100) + Budget + CIP-68 Datum"| VS
    VM -->|"User NFT (222)"| User
    User -->|"TopUp (Anyone)"| VS
    User -->|"Cancel (Burn 100 + 222)"| VS
    Provider["Provider Wallet"] -->|"SingleCharge (1 Vault)"| VS
    Provider -->|"Batch Collect (N Vaults, Withdraw-Zero)"| VW
    VS -.->|"BatchCharge checks pairs.has_key(withdrawals)"| VW
```

### Tối Ưu Hóa Kỹ Thuật Đạt Chuẩn Giải Nhất
1. **Withdraw-Zero Trick + O(N) Lockstep Traversal (`subscription_vault.ak`)**:
   - Handler `spend(BatchCharge)` có kiểu `_datum_opt: Option<Data>` — **bỏ qua hoàn toàn việc decode CBOR CIP-68 Datum $N$ lần ở nhánh `spend`** và chỉ chạy 1 phép kiểm tra $O(1)$: `pairs.has_key(tx.withdrawals, Script(own_hash))`.
   - Handler `withdraw` chạy **duy nhất 1 lần**, lọc `vault_inputs` và `vault_outputs` theo thứ tự chuẩn hóa `(txHash, outputIndex)` (canonical sort phía off-chain) rồi duyệt **lockstep 1-đối-1 trong đúng 1 vòng đệ quy $O(N)$**, cộng dồn tổng phí giảm giá chính xác và kiểm tra `total_lovelace_to(outputs, provider) >= total_fee`.
   - **Chống tuyệt đối Double Satisfaction**: Mỗi Vault input được ghép chặt với đúng continuing output chứa đúng `Ref NFT (100)` của nó, kiểm tra `out_lovelace >= in_lovelace - fee` và `in_lovelace >= fee + min_vault_lovelace`.
2. **Đồng Bộ Tuyệt Đối CIP-68 Dynamic Metadata & VaultState**:
   - Datum tuân thủ chuẩn CIP-68 `Constr 0 [metadata: Map, version: 1, extra: VaultState]`.
   - Hàm thuần túy `expected_vault_datum(member_id, paid_cycles, next_due)` tạo ra toàn bộ 8 cặp metadata động (`name`, `image`, `description`, `tier`, `discount`, `member_id`, `paid_cycles`, `next_due`) và đối chiếu bằng **1 phép so sánh cấu trúc duy nhất `==`**, triệt tiêu hoàn toàn nguy cơ cập nhật `extra` nhưng bỏ quên metadata CIP-68.
3. **Kiểm Soát Thời Gian Chặt Chẽ (Chống Đẩy Hạn & Chống Truy Thu Dồn)**:
   - Mọi giao dịch `Subscribe` và `Charge` đều bắt buộc `tx.validity_range` hữu hạn 2 đầu `[valid_from, valid_to]` với `valid_to - valid_from <= 180_000 ms`.
   - `Charge` bắt buộc `valid_from >= old_next_due` (tuyệt đối không cho thu sớm dù chỉ 1ms) và ấn định `new_next_due == valid_to + 600_000` (khi thu trễ nhiều chu kỳ, chỉ thu **đúng 1 kỳ** và trượt hạn mới cách thời điểm thu thực tế 10 phút).
   - Phía off-chain tính toán chính xác bằng `slotToBeginUnixTime(unixTimeToEnclosingSlot(...))` nên khớp đến từng mili-giây với Plutus V3 VM trên Preprod.

---

## 3. Thống Kê Hiệu Năng Thực Đo Trên Plutus V3 VM (`OfflineEvaluatorScalus`)

Toàn bộ chỉ số dưới đây được đo trực tiếp từ bytecode `onchain/plutus.json` (biên dịch `--trace-level silent`, dùng CIP-33 Reference Scripts) bằng `npm run test` (`offchain/tests/batch-benchmark.test.ts`):

| Giao Dịch | Memory ExUnits | % Max Mem (16.5M) | CPU Steps | % Max CPU (10B) | Tx Size (Bytes) | Phí Dự Kiến (ADA) | Tiết Kiệm vs Đơn Lẻ |
| :--- | ---: | :---: | ---: | :---: | ---: | ---: | :---: |
| **Subscribe** | `494,613` | `3.00%` | `197,449,632` | `1.97%` | `1,061 B` | `0.353380` | — |
| **TopUp** | `176,783` | `1.07%` | `70,766,454` | `0.71%` | `659 B` | `0.276239` | — |
| **Cancel** | `249,128` | `1.51%` | `81,867,347` | `0.82%` | `445 B` | `0.271798` | — |
| **SingleCharge (1 gói)** | `340,002` | `2.06%` | `125,977,622` | `1.26%` | `772 B` | `0.294610` | Baseline |
| **BatchCollect (3 gói)** | **`895,951`** | **`5.43%`** | **`331,427,845`** | **`3.31%`** | **`1,513 B`** | **`0.374105`** | **-57.7% Fee** *(vs 0.884 ADA)* |
| **BatchCollect (5 gói)** | `1,422,986` | `8.62%` | `533,461,064` | `5.33%` | `2,212 B` | `0.449837` | **-69.5% Fee** |
| **BatchCollect (10 gói)** | `2,817,540` | `17.08%` | `1,086,722,372` | `10.87%` | `3,954 B` | `0.646841` | **-78.0% Fee** |
| **BatchCollect (15 gói)** | `4,361,559` | `26.43%` | `1,721,311,371` | `17.21%` | `5,705 B` | `0.858729` | **-80.6% Fee** |
| **BatchCollect (25 gói)** | `7,742,245` | `46.92%` | `3,183,716,607` | `31.84%` | `9,218 B` | `1.313806` | **-82.2% Fee** |
| **BatchCollect (30 gói)** | `9,578,314` | `58.05%` | `4,011,616,381` | `40.12%` | `10,984 B` | `1.557143` | **-82.4% Fee** |

> Khả năng mở rộng thực tế: Giao thức gộp mượt **30 gói thuê bao trong 1 giao dịch duy nhất** mà mới chỉ sử dụng **58.05% Mem**, **40.12% CPU**, và **67.0% kích thước Tx tối đa (16 KB)**.

---

## 4. Cấu Trúc Thư Mục Dự Án

```text
web3-subscription-vault/
├── onchain/                  # Aiken v1.1.24 (Plutus V3) Smart Contracts & Tests
│   ├── lib/subscription/     # constants.ak, types.ak, utils.ak
│   ├── validators/           # oracle.ak, subscription_vault.ak
│   ├── validators/tests/     # oracle.test.ak, vault.test.ak, batch_collect.test.ak, property.test.ak
│   └── plutus.json           # Compiled Plutus V3 blueprint (--trace-level silent)
├── offchain/                 # TypeScript SDK (@subvault/offchain — MeshJS v1.9.1)
│   ├── src/                  # config.ts, types.ts, utils.ts, queries.ts, transactions.ts
│   └── tests/                # unit.test.ts, batch-benchmark.test.ts, properties.test.ts (Scalus VM + fast-check)
├── scripts/                  # CLI triển khai & chạy luồng demo tự động trên Preprod
│   ├── setup-protocol.ts     # Init Oracle + Deploy CIP-33 Ref Scripts + Register Stake Credential
│   ├── demo-flow.ts          # Tự động chạy đủ 6 kịch bản Preprod & xuất bảng TxHash
│   └── stop-oracle.ts        # Đóng Oracle an toàn (Provider only)
└── frontend/                 # Next.js 16 (App Router) + Tailwind CSS v4 + CIP-30 Wallet UI
    └── src/
        ├── context/          # WalletContext.tsx (CIP-30 + Preprod network guard)
        ├── hooks/            # useSubscriptions.ts (1s live countdown + ref mutex chống bấm đúp)
        └── components/       # Navbar, MembershipCard (CIP-68), SubscriberPortal, ProviderDashboard
```

---

## 5. Hướng Dẫn Cài Đặt & Chạy Local

### Yêu Cầu Môi Trường
- **Node.js** `>= 20` và **npm** `>= 10`
- **Aiken CLI** `v1.1.24` (chỉ cần nếu biên dịch lại hợp đồng; `onchain/plutus.json` đã được biên dịch sẵn)
- Cổng API Preprod miễn phí trên **Demeter Console** ([console.demeter.run](https://console.demeter.run) → *Ports → Blockfrost → `cardano-preprod`*, miễn phí 430.000 req/ngày) hoặc Blockfrost Preprod Project ID; cùng ví CIP-30 (Lace / Eternl / Nami) có **Preprod tADA** + **Collateral (5 tADA)**

### Bước 1: Cài đặt thư viện & chạy toàn bộ kiểm thử
```bash
npm install

# 1. Kiểm thử On-chain Aiken (36 Unit Tests + 5 Fuzz Property Tests = 536 checks)
npm run contract:check

# 2. Kiểm thử Off-chain + Plutus V3 VM (OfflineEvaluatorScalus + Benchmark + fast-check)
npm run test
```

### Bước 2: Triển khai Giao thức lên Cardano Preprod
```bash
cp scripts/.env.example scripts/.env
# Điền BLOCKFROST_API_KEY và PROVIDER_MNEMONIC (ví Preprod đã nạp ~100 tADA) vào scripts/.env

npm run setup:protocol
```
Script `setup-protocol` sẽ tự động thực hiện cả 3 bước on-chain:
1. Khởi tạo **One-Shot Counter Oracle** (`next_member_id = 1`).
2. Triển khai **CIP-33 Reference Scripts** cho cả `oracle` và `subscription_vault`.
3. Đăng ký **Script Stake Credential** (`publish: RegisterCredential`) để kích hoạt **Withdraw-Zero Batch Collect**.

### Bước 3: Chạy Giao diện Web (Next.js 16)
```bash
cp frontend/.env.example frontend/.env.local
# Dán đoạn cấu hình NEXT_PUBLIC_* được in ra từ bước `npm run setup:protocol` vào frontend/.env.local

npm run dev
```
Truy cập `http://localhost:3000` để trải nghiệm **Cổng Khách hàng (Subscriber Portal)** và **Bảng điều khiển Nhà cung cấp (Provider Dashboard)**.

---

## 6. Báo Cáo Giao Dịch Chứng Minh Trên Cardano Preprod Testnet

### Thông Tin Triển Khai On-Chain (Preprod)
- **Provider Address:** `addr_test1qpmtgrn9hyt4qw47lyqr2pt2x0fj9n3pp7gxdjen7prf32utzrrcz39mwv6mf6fe7ynp39t6uc6ck8ns4yuz7835lruq0a888x`
- **Oracle Policy ID:** `8f9b5b3bf07943864674d2bf4bfbafd0642fdf6b3f90c09379777d41`
- **Oracle Script Address:** `addr_test1wz8ekkem7pu58pjxwnft7jlm4lgxgt7ldvlepsyn09mh6sggys8y2`
- **Subscription Vault Policy ID:** `0f2e46961b89d720f1d82e4072f0b3dddf8f55e6e0937871b82986ce`
- **Subscription Vault Address:** `addr_test1wq8ju35krwyawg83mqhyquhsk0walr64umsfx7r3hq5cdns30tmyn`
- **Vault Stake Reward Address (Withdraw-Zero):** `stake_test17q8ju35krwyawg83mqhyquhsk0walr64umsfx7r3hq5cdns384rne`
- **CIP-33 Reference Scripts:** Oracle `e6bbc111...a9c5#0` • Vault `e6bbc111...a9c5#1`

### Danh Sách Preprod TxHash & Chỉ Số Thực Đo On-Chain (`Fee`, `Tx Size`, `ExUnits`)

| STT | Kịch Bản Giao Dịch | Preprod TxHash (CardanoScan) | Fee Thực Tế (ADA) | Size | Mem ExUnits | CPU Steps | Ghi Chú Kiểm Chứng |
| :---: | :--- | :--- | :---: | :---: | ---: | ---: | :--- |
| 1 | **Setup — Init One-Shot Oracle** | [`db245eb6...1ee0735`](https://preprod.cardanoscan.io/transaction/db245eb6595d48b999fac233da0ab66c0e4d190561d689f0a81b508bf1ee0735) | `0.281313` | `2,667 B` | `100,080` | `38,348,110` | Đúc State Thread Token `SUB_ORACLE`, `next_member_id = 1` |
| 2 | **Setup — Deploy CIP-33 Ref Scripts** | [`e6bbc111...012a9c5`](https://preprod.cardanoscan.io/transaction/e6bbc111d2490d6a85128aace528a1986ded981d91b8d5898a565a6f6012a9c5) | `0.476405` | `7,295 B` | `—` | `—` | Triển khai CIP-33 Reference Scripts (`#0` Oracle, `#1` Vault) |
| 3 | **Setup — Register Stake Credential** | [`bfb1d64e...825ba238`](https://preprod.cardanoscan.io/transaction/bfb1d64efe586f300fe8d11412440439e4dd1e9989fb346e1383edf7825ba238) | `0.250328` | `475 B` | `28,351` | `6,543,298` | `publish: RegisterCredential` kích hoạt Withdraw-Zero |
| 4 | **Subscribe** (`Member #1` — CIP-68 `100`+`222`) | [`50e26606...a519824`](https://preprod.cardanoscan.io/transaction/50e2660642fb1ecfecdb6066d901a0ed9582598883c1a69132e90fea3a519824) | `0.358555` | `1,166 B` | `559,523` | `217,286,865` | Thanh toán Kỳ 1 (`10 ADA`) + nạp Vault + đúc cặp CIP-68 `#1` |
| 5 | **TopUp** (`Member #1` +15 ADA) | [`5745d175...fe4c2e1`](https://preprod.cardanoscan.io/transaction/5745d17586f22394ce2d2b59cb5a06d9ec96c181fa6747986be8a2149fe4c2e1) | `0.276239` | `764 B` | `176,783` | `70,766,454` | Nạp thêm 15 ADA, bảo toàn nguyên vẹn thẻ `100` & Datum |
| 6 | **Cancel** (`Member #4` — Burn `100`+`222`) | [`a48ce253...44b3b94`](https://preprod.cardanoscan.io/transaction/a48ce253281721d00ec4d3e37c764731c088e7be46d3f837b973cd44544b3b94) | `0.270809` | `550 B` | `239,411` | `75,935,114` | Đốt cặp CIP-68 `100`+`222`, hoàn toàn bộ ADA dư về ví |
| 7a | **Single Charge — Đúng hạn (+18s, Kỳ 2)** | [`26e6333a...21b31a`](https://preprod.cardanoscan.io/transaction/26e6333afaa61c5407d1bafc1607b6e8b9bec8480a456b8981bd9ebfb321b31a) | `0.294083` | `876 B` | `335,305` | `123,048,851` | `Member #1` thu đúng hạn (`+18s`), Kỳ 1 → 2 (`10 ADA`) |
| 7b | **Single Charge — Thăng hạng Silver (-10%)** | [`c4d7c3ad...d9389c6`](https://preprod.cardanoscan.io/transaction/c4d7c3ad3858a2a6d0dda8ccc9dfd29f0b8c2814263d00b0be8784855d9389c6) | `0.294610` | `874 B` | `340,002` | `125,977,622` | `Member #1` Kỳ 2 → Kỳ 3: giảm 10% (**9 ADA**), metadata CIP-68 đổi **Silver** |
| 7c | **Single Charge — Đúng hạn & Thăng hạng Gold (-20%)** | [`0e688690...00fa9d2`](https://preprod.cardanoscan.io/transaction/0e68869021518a10f2954afa97119ac0a7d93743b074aab221993dce200fa9d2) | `0.293851` | `873 B` | `333,904` | `122,781,094` | `Member #1` Kỳ 5 → Kỳ 6 đúng hạn: giảm 20% (**8 ADA**), metadata CIP-68 đổi **Gold** |
| 8 | **Single Charge — Quá hạn (Thu trễ >1 chu kỳ)** | [`0be79331...d5db59f4`](https://preprod.cardanoscan.io/transaction/0be7933162abee20c3aa1a8f2e10026f74e2ce158c65890ea6fc427ed5db59f4) | `0.294494` | `876 B` | `339,199` | `125,626,328` | `Member #2` quá hạn >1 chu kỳ: chỉ thu 1 kỳ (`10 ADA`) & trượt hạn +10p |
| 9 | **Batch Collect — Đúng hạn, Gộp 3 gói ĐỦ 3 HẠNG (Withdraw-Zero)** | [`d4fc62d7...4c36907`](https://preprod.cardanoscan.io/transaction/d4fc62d7d8ba627da4fc4f69c004f9185c82dd746ab8a72d3a934fd264c36907) | **`0.373284`** | **`1,618 B`** | **`888,163`** | **`326,272,891`** | Đúng hạn cả 3 gói & đủ 3 hạng: `#1` **Gold (8)** + `#2` **Silver (9)** + `#5` **Bronze (10)** = **27 ADA** |

#### So Sánh Thực Tế Trên Preprod: `Batch Collect (3 gói)` vs `3 × Single Charge`
- **3 × `Single Charge` riêng lẻ** *(3 × Tx `0e688690...`)*: `0.881553 ADA` Fee • `2,619 B` • `1,001,712` Mem • `368,343,282` CPU Steps.
- **1 × `Batch Collect (3 gói đủ 3 hạng)`** *(Tx `d4fc62d7...`)*: **`0.373284 ADA` Fee** • **`1,618 B`** • **`888,163` Mem (`5.38%` max)** • **`326,272,891` CPU Steps (`3.26%` max)**.
  - Chi tiết từng Plutus V3 Redeemer trên Preprod: `spend[0]` = `52,325 mem` • `spend[1]` = `56,219 mem` • `spend[2]` = `64,007 mem` *(chỉ ~0.3% max/Vault nhờ `_datum_opt: Option<Data>` + Withdraw-Zero)* • `reward[0]` (`withdraw` $O(N)$) = `715,612 mem`.
  - **Hiệu quả thực đo trên Preprod:** Tiết kiệm **57.7% phí giao dịch (Tx Fee)**, **38.2% dung lượng giao dịch**, **11.3% Memory**, và **11.4% CPU Steps**!

> *(Các giao dịch phụ trợ & Batch Collect trước đó: Subscribe `#2` [`4cf598e2...e6b5e8a`](https://preprod.cardanoscan.io/transaction/4cf598e26b5e5ff07e6a0c5f2ee69d2ed59137cab3f83adac93794349e6b5e8a), `#3` [`f1976388...2734f34a`](https://preprod.cardanoscan.io/transaction/f1976388f88eada10a2ff093f218d4bee3772f28b6102cab730729952734f34a), `#4` [`0c82ccd6...4445127`](https://preprod.cardanoscan.io/transaction/0c82ccd60bed1e46dbbba0d8e8f4743c64368c12e95f5a245e0c609ef4445127), `#5` [`dad9c8bd...7dd44bc`](https://preprod.cardanoscan.io/transaction/dad9c8bd475d1d54d9a3face6484f630110fdd2eb44be9c3c04517e587dd44bc); Batch Collect lần 1 [`d0b623d2...55f1e27`](https://preprod.cardanoscan.io/transaction/d0b623d246fce2621492a27faff57b10898d27691fac12fdccd1d677a55f1e27).)*

---

## 7. Bao Phủ Kiểm Thử (Test Coverage)

- **On-Chain Aiken (`aiken check`) — 46 tests (541 checks), 0 warnings**:
  - `oracle.test.ak` (9 tests): Init one-shot, chống thiếu seed UTxO, chống sai ID khởi tạo, `NextId`, chống nhảy cóc ID, chống né phí Provider, chống rút lậu ADA Oracle, `StopOracle` chỉ Provider ký.
  - `vault.test.ak` (24 tests): Subscribe, chống đẩy `next_due` xa tương lai, chống giả mạo hạng Gold, chống thiếu phí Kỳ 1, chống sai Member ID; TopUp bởi bên thứ 3, chống sửa lậu Datum, chống không tăng ADA, **chống Double Satisfaction TopUp (2 inputs)**; SingleCharge (Bronze → Silver → Gold, thu trễ trượt hạn), chống thu sớm 1ms, chống thu lố giá ưu đãi Silver & Gold, chống metadata CIP-68 lỗi thời, chống thiếu min-UTxO, chống thiếu chữ ký Provider, **chống Double Satisfaction SingleCharge (2 inputs)**, **chống truy thu dồn khi thu trễ (back-charge cheat)**; Cancel đốt cặp `100+222`, chống hủy bằng thẻ `222` sai Member ID, **chống hủy bằng thẻ `222` từ Policy giả**, chống không đốt thẻ `222`.
  - `batch_collect.test.ak` (8 tests): `publish` Register/Unregister, Batch Collect 3 gói đa hạng (10+9+8 = 27 ADA), chống **Double Satisfaction**, chống gộp 1 gói chưa đến hạn, chống trộm ADA chéo giữa các Vault, chống gọi `BatchCharge` không có Withdraw-Zero, chống chèn `mint` trong giao dịch Batch.
  - `property.test.ak` (5 Fuzz Property Tests × 100 runs = 500 cases): Bất biến bảng phí, SingleCharge ngẫu nhiên mọi hạng & độ trễ, Early Charge luôn thất bại, TopUp luôn bảo toàn Datum, Batch Collect 3 hạng ngẫu nhiên.
- **Off-Chain & Plutus V3 VM (`npm run test`) — 18 tests, 100% Pass**:
  - Thực thi trực tiếp bytecode `onchain/plutus.json` trên **OfflineEvaluatorScalus** cho toàn bộ 9 loại giao dịch (cả Reference Scripts lẫn inline fallback), xác minh từ chối tấn công Double Satisfaction & Early Charge trực tiếp ở tầng Plutus V3 VM, đo chuẩn ExUnits tới **30 Vaults/Tx**, và 5 Property-Based Tests bằng `fast-check`.
