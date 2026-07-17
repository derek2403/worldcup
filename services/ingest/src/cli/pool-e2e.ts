/**
 * End-to-end devnet exercise of the exact_match program:
 * create_pool → enter (×3 from real funded wallets) → settle → claim.
 *
 * Asserts the on-chain payouts equal what `@exact-match/payout` predicts off-chain
 * — the same README §5.3 math the Rust program recomputes in `claim`. If the two
 * ever disagree, this exits non-zero.
 *
 * Usage: npm run pool:e2e --workspace=@exact-match/ingest
 */
import { readFileSync } from "node:fs";
import {
  AnchorProvider,
  BN,
  Program,
  Wallet,
  setProvider,
  type Idl,
} from "@coral-xyz/anchor";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { computePayouts } from "@exact-match/payout";

const RPC = process.env.SOLANA_DEVNET_RPC ?? "https://api.devnet.solana.com";
const ROOT = new URL("../../../../", import.meta.url).pathname;
const IDL_PATH = `${ROOT}program/target/idl/exact_match.json`;
const KEYPAIR_PATH = `${ROOT}keypairs/devnet.json`;

const SOL = (n: number) => Math.round(n * LAMPORTS_PER_SOL);

function loadKeypair(path: string): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const connection = new Connection(RPC, "confirmed");
  const payer = loadKeypair(KEYPAIR_PATH);
  const idl = JSON.parse(readFileSync(IDL_PATH, "utf8")) as Idl;

  const provider = new AnchorProvider(connection, new Wallet(payer), {
    commitment: "confirmed",
  });
  setProvider(provider);
  const program = new Program(idl, provider);

  console.log("program :", program.programId.toBase58());
  console.log("payer   :", payer.publicKey.toBase58());
  console.log("balance :", (await connection.getBalance(payer.publicKey)) / LAMPORTS_PER_SOL, "SOL");

  // A unique fixture id per run keeps re-runs from colliding on the pool PDA.
  const fixtureId = new BN(Date.now());
  const poolIndex = 0;

  const [poolPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("pool"), fixtureId.toArrayLike(Buffer, "le", 8), Buffer.from([poolIndex])],
    program.programId,
  );
  const [vaultPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), poolPda.toBuffer()],
    program.programId,
  );
  console.log("pool    :", poolPda.toBase58());
  console.log("vault   :", vaultPda.toBase58());

  // ── fund the test wallets FIRST ──────────────────────────────────────────
  // Never `requestAirdrop` here: the public devnet faucet 429s hard, and waiting
  // on its backoff burns the lock window before a single entry lands. One batched
  // transfer from the payer is instant and deterministic.
  const users = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const guesses = [4, 3, 8];
  const stakes = [SOL(0.05), SOL(0.05), SOL(0.05)];
  const late = Keypair.generate();

  const fundTx = new Transaction();
  for (const u of [...users, late]) {
    fundTx.add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: u.publicKey,
        lamports: SOL(0.12),
      }),
    );
  }
  await provider.sendAndConfirm(fundTx, [payer]);
  console.log("\n✓ funded        4 test wallets from payer (0.12 SOL each)");

  // ── create_pool ──────────────────────────────────────────────────────────
  // Lock 30s out — wallets are already funded, so this only has to cover 3 entries.
  const lockTs = Math.floor(Date.now() / 1000) + 30;
  await program.methods
    .createPool(
      fixtureId,
      poolIndex,
      1, // stat_key_a: participant-1 goals
      2, // stat_key_b: participant-2 goals
      1, // op: Add  → total match goals
      new BN(lockTs),
      5, // settle_phase: F (full time)
      0,
      10,
      payer.publicKey, // resolver
    )
    .accounts({ payer: payer.publicKey, pool: poolPda, vault: vaultPda, systemProgram: SystemProgram.programId })
    .rpc();
  console.log("\n✓ create_pool  (lock in 30s, range 0-10, total match goals)");

  // ── enter ────────────────────────────────────────────────────────────────
  // Three entries so the median rule has something to chew on: two inside the
  // median error (winners), one far out (the losers' pot).
  for (let i = 0; i < users.length; i++) {
    const u = users[i]!;
    await program.methods
      .enter(guesses[i]!, new BN(stakes[i]!))
      .accounts({ user: u.publicKey, pool: poolPda, vault: vaultPda, systemProgram: SystemProgram.programId })
      .signers([u])
      .rpc();
    console.log(`✓ enter        wallet ${i} guess=${guesses[i]} stake=${stakes[i]! / LAMPORTS_PER_SOL} SOL`);
  }

  let pool = await program.account.pool.fetch(poolPda);
  console.log("  total_staked :", Number(pool.totalStaked) / LAMPORTS_PER_SOL, "SOL");
  console.log("  vault balance:", (await connection.getBalance(vaultPda)) / LAMPORTS_PER_SOL, "SOL");

  // ── entries must close at lock ───────────────────────────────────────────
  const waitMs = (lockTs + 2) * 1000 - Date.now();
  if (waitMs > 0) {
    console.log(`\n… waiting ${Math.ceil(waitMs / 1000)}s for lock`);
    await sleep(waitMs);
  }

  try {
    await program.methods
      .enter(5, new BN(SOL(0.05)))
      .accounts({ user: late.publicKey, pool: poolPda, vault: vaultPda, systemProgram: SystemProgram.programId })
      .signers([late])
      .rpc();
    throw new Error("FAIL: entry after lock was accepted");
  } catch (e) {
    const msg = String(e);
    if (msg.includes("FAIL:")) throw e;
    console.log("✓ enter after lock rejected (anti-sniping holds)");
  }

  // ── settle ───────────────────────────────────────────────────────────────
  const actual = 4;
  await program.methods
    .settle(actual)
    .accounts({ resolver: payer.publicKey, pool: poolPda })
    .rpc();
  console.log(`\n✓ settle       actual = ${actual} goals`);

  // Double-settle must be impossible.
  try {
    await program.methods
      .settle(9)
      .accounts({ resolver: payer.publicKey, pool: poolPda })
      .rpc();
    throw new Error("FAIL: double settle accepted");
  } catch (e) {
    if (String(e).includes("FAIL:")) throw e;
    console.log("✓ double settle rejected");
  }

  // ── claim, checked against the off-chain math ────────────────────────────
  const expected = computePayouts(
    guesses.map((g, i) => ({ guess: g, stake: BigInt(stakes[i]!) })),
    actual,
  );
  console.log("\noff-chain prediction (packages/payout, README §5.3):");
  console.log("  median error :", expected.medianError);
  console.log("  losers pot   :", Number(expected.losersPot) / LAMPORTS_PER_SOL, "SOL");

  let mismatches = 0;
  for (let i = 0; i < users.length; i++) {
    const u = users[i]!;
    const before = await connection.getBalance(u.publicKey);
    await program.methods
      .claim()
      .accounts({ user: u.publicKey, pool: poolPda, vault: vaultPda })
      .signers([u])
      .rpc();

    // The provider wallet is the fee payer, so the entrant pays nothing: their
    // whole balance delta is the payout. (Adding the fee back here is what made
    // even the loser look like they received 10_000 lamports.)
    const after = await connection.getBalance(u.publicKey);
    const onChain = BigInt(after - before);
    const want = expected.entries[i]!.payout;

    const ok = onChain === want;
    if (!ok) mismatches++;
    console.log(
      `${ok ? "✓" : "✗"} claim        wallet ${i} guess=${guesses[i]} err=${expected.entries[i]!.error} ` +
        `${expected.entries[i]!.isWinner ? "WIN " : "LOSE"} on-chain=${Number(onChain) / LAMPORTS_PER_SOL} ` +
        `expected=${Number(want) / LAMPORTS_PER_SOL} SOL`,
    );
  }

  // Double-claim must be impossible.
  try {
    await program.methods
      .claim()
      .accounts({ user: users[0]!.publicKey, pool: poolPda, vault: vaultPda })
      .signers([users[0]!])
      .rpc();
    throw new Error("FAIL: double claim accepted");
  } catch (e) {
    if (String(e).includes("FAIL:")) throw e;
    console.log("✓ double claim rejected");
  }

  pool = await program.account.pool.fetch(poolPda);
  const vaultLeft = await connection.getBalance(vaultPda);
  console.log("\nafter settlement:");
  console.log("  total_staked left:", Number(pool.totalStaked), "lamports (dust — stays in vault, no fee)");
  console.log("  vault balance    :", vaultLeft / LAMPORTS_PER_SOL, "SOL (rent reserve + dust)");

  if (mismatches > 0) {
    console.error(`\n✗ ${mismatches} payout mismatch(es): Rust and TS disagree`);
    process.exit(1);
  }
  console.log("\n✓ ALL GOOD — on-chain payouts match packages/payout exactly");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
