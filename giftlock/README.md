# GiftLock

**Send XLM that cannot be opened early.** A GiftLock is a Stellar *claimable balance* whose
claimant predicate is `NOT(before absolute time T)` — the Stellar network itself refuses any
claim before T, with no smart contract, no custodian and no backend.

- Live app: **https://leesuho0330-creator.github.io/moeigami/giftlock/**
- Hackathon: **Stellar Hacks: Full Orbit** (DoraHacks, submissions 14–29 Dec 2026, $10,000 in XLM)
- Network: Stellar **testnet** (Protocol 30). Testnet XLM has no value.

## Who it is for

A gift that is supposed to wait: New Year money for a younger cousin, a birthday present that
must not arrive before the day, or a monthly allowance that should unlock on exam day. Anyone
with a Stellar address can send one in three fields; the recipient opens the same page and
claims it the moment the clock passes the unlock time.

## On-chain proof (demo run, 2026-12-20 05:02–05:04 KST)

| Step | Transaction / id | What happened |
| --- | --- | --- |
| Lock | [`11df437e…2508b`](https://stellar.expert/explorer/testnet/tx/11df437eaa9b05aae6cdd99779d40dc86d9505b67be37c37ec8abc8ed562508b) | `create_claimable_balance` 25 XLM, claimant `GA2UBQ…WDYPGE`, predicate `not(abs_before 2026-12-19T20:04:00Z)`, ledger 6337383 |
| Early claim (T−59 s) | rejected | Horizon returned `op_cannot_claim` — *"The network refused the claim: this gift is still locked"* |
| Claim (after T) | [`9547647b…121c9`](https://stellar.expert/explorer/testnet/tx/9547647b1f3483cc9e0b49d7c9ed99182e8516e5c4fbb476658c59a4139121c9) | `claim_claimable_balance`, ledger 6337401; recipient balance went 10,000 → 10,025 XLM |
| Balance id | `00000000d1990008c02381cb1fc6e1f47dd4972e7e0977bd70a5966d854c9eaa20adfbce` | consumed by the claim; Horizon now answers 404 for it |

Demo wallets (testnet only, disposable): sender `GD5Z7TLFLUIKAOBEZ4D2B27OPLTWM7SDK6IGXFGAXSF4IXGIBRXIHPVS`,
recipient `GA2UBQ54JXVILWIQQYME46QO4YUOD7KO3R6UPPMNUECI5OPFAXWDYPGE`.

## How to run

Nothing to install — it is one static `index.html` using the official
`@stellar/stellar-sdk@17.5.0` browser bundle from jsDelivr and Stellar's public testnet
Horizon (`https://horizon-testnet.stellar.org`) and Friendbot.

1. Open the live link (or serve this folder: `python3 -m http.server` then open `index.html`).
2. **Create & fund a testnet wallet** — a keypair is generated in your browser, stored in
   `localStorage`, and funded with 10,000 testnet XLM by Friendbot. Create a second wallet to
   act as the recipient, or import any testnet secret key (`S…`).
3. As the sender, enter the recipient's `G…` address, an amount, and an unlock time
   (the "unlock in 2 min (demo)" button sets a convenient near-future time), then
   **Lock the gift**. The page shows the transaction hash and the claimable balance id.
4. Switch to the recipient wallet and **Look up my gifts**. Locked gifts show
   *locked until …*; pressing **Claim** early fails with `op_cannot_claim`. Once the unlock
   time passes, **Claim** succeeds and the balance is credited.

## How it works

- **Lock** — `Operation.createClaimableBalance` with native asset, amount and one claimant whose
  predicate is `Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(unlockUnix))`.
  The sender is the sponsor, so the network holds the 0.5 XLM base reserve until the balance is
  claimed.
- **List** — `server.claimableBalances().claimant(pubkey)`; the unlock time is read back from the
  claimant predicate (`not.abs_before_epoch`).
- **Claim** — `Operation.claimClaimableBalance({ balanceId })`, signed by the recipient key.
- All signing happens client-side in the browser; there is no server, database or API key.

## Design decisions

- **Native protocol feature over a contract.** Stellar has enforced time predicates on claimable
  balances at the protocol level, so a gift needs no Soroban contract to deploy or audit. The
  guarantee is as strong as the network's own ledger rules.
- **Single static file.** A judge can open the live URL and test the whole flow in two wallets
  without cloning, installing or configuring RPC endpoints.
- **Errors translated.** Horizon result codes (`op_cannot_claim`, `op_underfunded`, …) become
  plain-language messages so a locked gift reads as a rule working, not as a bug.
- **Testnet-only by design.** The page hard-codes the testnet passphrase and Horizon URL.

## Known limits

- If the recipient never claims, the balance stays claimable by them forever; the sender cannot
  claw it back. A production version would add a second `OR` branch (sponsor reclaim after a
  grace period) at creation time, because a claimable balance's predicate cannot be edited later.
- Keys live in browser `localStorage` — fine for a testnet demo, not for real funds (a wallet
  extension with passkey/seed-phrase signing would be next).
- One claimant per gift in the UI (the protocol supports many).
- No fiat on/off-ramp; sends XLM only.

## How AI tools were used

Built during the hackathon submission period (20 December 2026) with an AI coding assistant
(Claude, through Pickle) writing the page alongside Suho Lee; the on-chain demo transactions
above were executed and verified by the author in the browser and against Horizon.
