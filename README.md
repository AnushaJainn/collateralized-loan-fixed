# Collateralized Loan Smart Contract

An ETH-collateralized peer-to-peer lending contract, built and tested with [Hardhat](https://hardhat.org/).

## 🚀 Deployed Contract (Sepolia Testnet)

| | |
|---|---|
| **Network** | Sepolia |
| **Contract Address** | `0x3c0456f7E9ECcCb4cFF79f3cba961c1d51A4f568` |
| **Etherscan (verified)** | [View contract & source](https://sepolia.etherscan.io/address/0x3c0456f7E9ECcCb4cFF79f3cba961c1d51A4f568#code) |

The contract is deployed and its source code is publicly verified on Sepolia Etherscan — you can read the full ABI, source, and any on-chain transactions directly from the link above.

## What it does

- **Borrowers** deposit ETH as collateral and request a loan (1:1 — the loan amount equals the collateral posted).
- **Lenders** fund the loan by sending the loan amount to the contract, which forwards it straight to the borrower.
- **Borrowers** repay the loan (principal + interest) before the due date to get their collateral back.
- **Lenders** can claim the collateral if the borrower misses the due date. (If a loan was never funded, the borrower can also reclaim their own collateral once it expires.)

## Project Structure

```
contracts/CollateralizedLoan.sol   # the contract
scripts/deploy.js                  # deployment script (local or Sepolia)
test/CollateralizedLoan.js         # Hardhat/Mocha/Chai test suite (19 tests)
hardhat.config.js                  # network + compiler configuration
.env.example                       # template for required environment variables
```

`node_modules`, `artifacts`, and `cache` are intentionally **not** included in
this repo (see `.gitignore`) — they're generated locally by the commands
below, exactly like any standard npm/Hardhat project.

## Reproducing the deployment

**1. Install dependencies**
```bash
npm install
```
No extra flags needed — dependency versions are pinned to resolve cleanly.

**2. Configure environment variables**
```bash
cp .env.example .env
```
Fill in:
- `SEPOLIA_RPC_URL` — an RPC endpoint (e.g. [Alchemy](https://www.alchemy.com/) or [Infura](https://www.infura.io/))
- `PRIVATE_KEY` — a wallet funded with Sepolia test ETH (get some from a [faucet](https://sepoliafaucet.com/))
- `ETHERSCAN_API_KEY` — from [Etherscan](https://etherscan.io/apis), used for verification

**3. Compile**
```bash
npx hardhat compile
```

**4. Run the tests**
```bash
npx hardhat test
```
19 tests covering deployment, loan requests, funding, repayment, collateral claims (both default and unfunded-expiry cases), and error handling.

**5. Deploy**
```bash
npx hardhat run scripts/deploy.js --network sepolia
```

**6. Verify on Etherscan**
```bash
npx hardhat verify --network sepolia <deployed_address>
```

## Design notes

- **1:1 loan-to-value.** `loanAmount == collateralAmount`, set automatically from `msg.value`. Keeps the contract self-contained — no price oracle or ERC-20 token needed — while still exercising the full collateral → fund → repay/default lifecycle.
- **Interest** is expressed in basis points (`interestRateBps`; e.g. `500` = 5.00%), computed as `loanAmount * interestRateBps / 10_000`.
- **Reentrancy protection.** `fundLoan`, `repayLoan`, and `claimCollateral` all use OpenZeppelin's `ReentrancyGuard`.
- **Unfunded-loan recovery.** If nobody funds a loan before its due date, the borrower can reclaim their own collateral instead of it being stuck in the contract.
- **Events** (`LoanRequested`, `LoanFunded`, `LoanRepaid`, `CollateralClaimed`) are emitted at every state transition.

## Possible extensions

- Partial repayments
- Early-repayment interest rebates
- A price oracle + ERC-20 support so loan amount can differ from ETH collateral value
- A simple frontend (e.g. Next.js + ethers.js) for interacting with the contract through a UI
