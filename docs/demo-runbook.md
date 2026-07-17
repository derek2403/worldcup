# Demo runbook — Exact Match on devnet

Everything below is live on Solana devnet. No mocked balances, pools, entries,
payouts, or proofs.

| | |
|---|---|
| Program | `9KKWfU1EB51EmBoiTusZ3J7h7b6JmHNa2aQujtJdZBen` ([explorer](https://explorer.solana.com/address/9KKWfU1EB51EmBoiTusZ3J7h7b6JmHNa2aQujtJdZBen?cluster=devnet)) |
| Cluster | devnet |
| Stake asset | demo USDC `H39LvFdH7Ra1ZbnW9hNxxqfFgZiRfTw2ATff4iGcVHS5` (1–100 per call) |
| Fixture | `18222446` — Argentina 3–1 Switzerland (AET) |
| Pool namespace | runtime state — `/api/demo/state`, rebuilt on every Pre-match |
| Resolver / payer | `57MPqv1F2cFw8zUEw4JeYJassnGnCR6XoHCwWkoAWTAp` (`keypairs/devnet.json`, from `.env` `PRIV_KEY`) |

## The money path

**Goals only.** A marker on a lane is a call on *which 5-minute window that team's
Nth goal lands in*. The lane's markers are ranked by time, so the first marker you
draw on the ARG lane is your entry in the "ARG 1st goal" pool. Corners and cards
render on the timeline as real events from the feed but are **display only** —
there is no pool to stake them into.

Six pools per fixture: ARG 1st–4th goal (`pool_index` 0–3), SUI 1st–2nd (4–5).
Pools run one past each team's real count on purpose: betting on a goal that never
comes is a live outcome (NEVER = bucket 20), not an impossible one.

## Run it

```bash
# 0. one-time setup
npm run usdc:create                           # the demo USDC mint (writes .usdc-mint.json)
npm run pools:bootstrap -- --lock-in 45m      # entries close in 45 minutes
npm run demo:seed                             # seed a realistic crowd across all six pools
npm run usdc:mint -- <your-address> 500       # or use the /mint page

# 1. serve the app
npm run dev                                   # http://localhost:3000/match/18222446
```

Then, in the browser:

1. **Connect** — Phantom, set to devnet. The header shows your real address + SOL balance.
2. **Get test USDC** at `/mint` — paste an address (prefilled from your wallet) and mint. The faucet also creates the token account, so a brand-new wallet with zero SOL still works.
3. **Place calls** — click the ARG or SUI lane to drop a goal marker; drag to retime,
   `←`/`→` to nudge by a second. Each call shows the pool it settles in, that pool's
   real pot, and how many wallets are already in.
4. **Set stake** (1–100 USDC) and hit **Place N calls**. One transaction, one signature,
   one `enter` per pool. The tx link goes to Explorer.
5. **Watch** — the histogram behind each lane is the real staked USDC per window, so
   you can see whether your call is crowded or lonely.
6. **After lock**, settle from the recorded feed:
   ```bash
   npm run pools:settle
   ```
   Outcomes are *derived*, never typed: the script walks `Score.Total.Goals`
   transitions in `txline-raw/18222446/scores.ndjson`. ARG's goals land at 09:35,
   111:42, 120:44; SUI's at 66:50. ARG's 4th and SUI's 2nd settle NEVER.
7. **Claim** — the Settled view shows every entry, its error, win/lose, and payout,
   recomputed by the same README §5.3 function the program runs. Claim pays from the
   vault to your wallet.

## The demo loop

The DEMO switcher drives the chain, so the whole thing runs from the browser and
repeats as many times as you like:

| Click | What happens on-chain |
|---|---|
| **Pre-match** | If the room is settled, locked, or empty: mints a **fresh fixture**, creates six pools (lock in 120s), seeds the crowd from six wallets, and re-places your four calls. ~40s — the switcher disables and shows *"rebuilding pools on devnet…"*. If the room is already fresh and open, it does nothing. |
| **Live** | Pure playback. The replay clock sweeps the timeline; the 120s lock quietly passes while it runs. **At full time it settles and flips to Settled by itself** — no click. At 60× the replay takes ~124s, which is just past the lock, so the timing lines up on its own. |
| **Settled** | Posts the real outcomes derived from `txline-raw`, then the panel shows every entry's error, win/lose and payout. Claim pays from the vault. |

So a full run is: **Pre-match → place a call → Live → Settled → Claim → Pre-match** (rebuilds, and you go again).

Why a reset mints a *new* fixture rather than reopening the old one: a settled pool
is settled forever, and a pool PDA is seeded by `(fixture_id, pool_index)` so it can
only be created once. The timeline data never changes — only where the pools live.
The fixture id is therefore **runtime state** (`.demo-state.json`, served by
`/api/demo/state`), not a build-time env var.

Two pools (ARG 4th, SUI 2nd) are deliberately left free of your calls on every reset,
so there is always something to place live on stage — one entry per wallet per pool
means a wallet that has already bet everything has nothing left to demonstrate.

The same operations are on the CLI if you'd rather drive it from a terminal:

```bash
curl -X POST localhost:3000/api/demo/reset    # rebuild the room
curl -X POST localhost:3000/api/demo/settle   # post the outcomes
```

## Verification

```bash
npm run pool:e2e     # full lifecycle on devnet, asserts on-chain payouts == packages/payout
npm run ui:check     # drives lib/chain.ts (the exact modules the browser uses) with a real wallet
cd program && cargo test -p exact-match --lib   # Rust payout math vs docs/payout-vectors.json
npm test --workspace=@exact-match/payout        # TS payout math vs the same file
```

The last two read the **same** vector file, which is what stops the Rust program and
the UI's payout preview from ever drifting apart.

## What is real, and what isn't

**Real:** the program, the vault, entries, the payout split, claims, refunds, the
wallet connection and balance, the crowd histogram, the match events (derived from
the TxLINE capture), and the settled outcomes.

**Test money, said out loud:** stakes are escrowed in a 6-decimal SPL token we mint
(`npm run usdc:create`), not Circle's USDC. Circle's devnet USDC is real but its mint
authority is Circle's, so a demo could only ever hold ~10 faucet dollars and every pot
would look like rounding error. Ours behaves identically on-chain — the program reads
the mint off each pool, so pointing it at Circle's mint needs no code change — and the
/mint page says plainly that it is not real USDC.

**Not yet real — the one trust delta:** `settle` is gated by a `resolver` signature,
not by a TxLINE Merkle proof. The end state (README §0) is a CPI into
`txoracle::validate_stat`, where a forged value fails on-chain; that CPI is
unverified (README §8 spike #3) and its encoding is still PROVISIONAL
(`docs/settlement-spec.md`).

The resolver's power is deliberately tiny and worth stating out loud in the demo:
it can set the outcome **once**, **after lock**, **within the pool's declared
range**, and nothing else. It cannot touch the vault, take a fee, block a refund,
re-settle, or claim on anyone's behalf. If it disappears entirely, `refund` opens to
everyone at `lock + 12h` and every entrant gets their stake back without it.
Swapping that one check for the CPI changes no account layout, no math, and no
client code.

The settlement **proof viewer** (README §5.4) is absent rather than faked for the
same reason — there is no Merkle proof to show yet, and rendering a fake one would
misrepresent the exact claim the product rests on.

## The replay video

`public/game.mov` (gitignored — it is 11 GB) is driven by the match clock: the demo
speed sets the video speed, and nothing else touches it. There are no playback
controls on purpose — a scrub bar would be a second source of truth arguing with the
timeline.

Three real constraints shape how this behaves:

- **The footage is longer than the match.** It runs 150 minutes; the match clock runs
  to 124'. The two are mapped **proportionally**, so 60' on the timeline is 60/124 of
  the way through the file. A 1:1 mapping would drift further apart every minute.
- **Browsers cap `playbackRate` at 16×.** Chrome and Safari both refuse higher. With
  the footage/clock ratio, demo 8× already asks for ~9.7× (fine), but **60× asks for
  ~73× — which no browser will play.** The rate is clamped and the drift correction
  seeks the picture back onto the clock each tick, so 60× stays *in sync* but is
  effectively scrubbed rather than played. That is the honest ceiling of the API,
  not a bug to fix.
- **`moov` is at the end of the file.** The browser range-requests the tail (~9 MB)
  before it can start, which adds a beat to first play. `-movflags +faststart` fixes it.

### If the picture does not appear (Chrome)

The file is **HEVC in a QuickTime container**. Safari plays it; Chrome usually will
not, and the player falls back to a message saying so rather than a black rectangle.
Transcode once to H.264 MP4 and it will play everywhere — and start faster, seek
faster, and stop being 11 GB:

```bash
brew install ffmpeg
ffmpeg -i public/game.mov \
  -c:v libx264 -preset veryfast -crf 26 -vf scale=1280:-2 \
  -c:a aac -b:a 96k \
  -movflags +faststart \
  public/game.mp4
```

Then point the `<video src>` in `components/MatchScreen.tsx` at `/game.mp4`.
Dense keyframes help the 60× scrub a lot — add `-g 48` if it still stutters.

## Build notes

The Solana platform-tools bundled with CLI 2.1.22 (rustc 1.79) cannot compile the
current dependency tree — several transitive crates now require edition 2024:

```bash
cd program
anchor build -- --tools-version v1.52          # v1.43 default is too old
anchor idl build -o target/idl/exact_match.json # must run separately: anchor forwards
                                                # --tools-version into cargo test and it fails
```

After changing the program, re-copy the IDL the app reads:
`cp program/target/idl/exact_match.json lib/idl/exact_match.json`.
