/**
 * Create the goal-window pools for the demo fixture on devnet.
 *
 * Pools are permissionless to create, so this is just a convenience: it makes the
 * six (team, ordinal) goal pools the UI expects, all sharing one `lock_ts`.
 *
 *   npm run pools:bootstrap --workspace=@exact-match/ingest -- --lock-in 30m
 *
 * `--lock-in` sets how long entries stay open. Kickoff for a real fixture would be
 * `fixture.StartTime`; for a replay demo the lock is whenever you want the room to
 * stop betting, so it is a flag rather than a constant.
 */
import { readFileSync } from "node:fs";
import { AnchorProvider, BN, Program, Wallet, type Idl } from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";

const RPC = process.env.SOLANA_DEVNET_RPC ?? "https://api.devnet.solana.com";
const ROOT = new URL("../../../../", import.meta.url).pathname;
const IDL_PATH = `${ROOT}program/target/idl/exact_match.json`;
const KEYPAIR_PATH = `${ROOT}keypairs/devnet.json`;

/** Mirrors lib/pools.ts GOAL_POOLS — the poolIndex → (team, ordinal) mapping. */
const GOAL_POOLS = [
  { poolIndex: 0, statKey: 1, label: "ARG 1st goal" },
  { poolIndex: 1, statKey: 1, label: "ARG 2nd goal" },
  { poolIndex: 2, statKey: 1, label: "ARG 3rd goal" },
  { poolIndex: 3, statKey: 1, label: "ARG 4th goal" },
  { poolIndex: 4, statKey: 2, label: "SUI 1st goal" },
  { poolIndex: 5, statKey: 2, label: "SUI 2nd goal" },
];

const NEVER_BUCKET = 20;

/** The escrow mint — our demo USDC (npm run usdc:create). */
const USDC_MINT = new PublicKey(process.env.USDC_MINT ?? "H39LvFdH7Ra1ZbnW9hNxxqfFgZiRfTw2ATff4iGcVHS5");

function parseLockIn(argv: string[]): number {
  const i = argv.indexOf("--lock-in");
  const raw = i >= 0 ? argv[i + 1] : "30m";
  const m = /^(\d+)([smh])$/.exec(raw ?? "");
  if (!m) throw new Error(`bad --lock-in "${raw}" (use 90s, 30m, 2h)`);
  const n = Number(m[1]);
  return n * ({ s: 1, m: 60, h: 3600 }[m[2] as "s" | "m" | "h"] ?? 60);
}

async function main() {
  const fixtureIdArg = process.env.FIXTURE_ID ?? "18222446";
  const fixtureId = new BN(fixtureIdArg);
  const lockIn = parseLockIn(process.argv);
  const lockTs = Math.floor(Date.now() / 1000) + lockIn;

  const connection = new Connection(RPC, "confirmed");
  const payer = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(KEYPAIR_PATH, "utf8"))),
  );
  const idl = JSON.parse(readFileSync(IDL_PATH, "utf8")) as Idl;
  const provider = new AnchorProvider(connection, new Wallet(payer), { commitment: "confirmed" });
  const program = new Program(idl, provider);

  console.log("program  :", program.programId.toBase58());
  console.log("payer    :", payer.publicKey.toBase58());
  console.log("balance  :", (await connection.getBalance(payer.publicKey)) / LAMPORTS_PER_SOL, "SOL");
  console.log("fixture  :", fixtureIdArg);
  console.log("lock     :", new Date(lockTs * 1000).toISOString(), `(in ${lockIn}s)`);
  console.log("resolver :", payer.publicKey.toBase58());
  console.log("mint     :", USDC_MINT.toBase58(), "(demo USDC)\n");

  for (const p of GOAL_POOLS) {
    const [pool] = PublicKey.findProgramAddressSync(
      [Buffer.from("pool"), fixtureId.toArrayLike(Buffer, "le", 8), Buffer.from([p.poolIndex])],
      program.programId,
    );
    // The vault is an ATA owned by the pool PDA (allowOwnerOffCurve = true).
    const vault = getAssociatedTokenAddressSync(USDC_MINT, pool, true, TOKEN_PROGRAM_ID);

    const existing = await connection.getAccountInfo(pool);
    if (existing) {
      console.log(`· ${p.label.padEnd(14)} exists   ${pool.toBase58()}`);
      continue;
    }

    await program.methods
      .createPool(
        fixtureId,
        p.poolIndex,
        p.statKey,
        0, // stat_key_b unused: a team-lane pool reads one key
        0, // op: none
        new BN(lockTs),
        5, // settle_phase: F (full time)
        0, // slider_min: bucket 0
        NEVER_BUCKET, // slider_max: NEVER
        payer.publicKey, // resolver — see the trust-model note in lib.rs
      )
      .accounts({
        payer: payer.publicKey,
        pool,
        mint: USDC_MINT,
        vault,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    console.log(`✓ ${p.label.padEnd(14)} created  ${pool.toBase58()}`);
  }

  console.log("\nAll pools ready. Entries close at", new Date(lockTs * 1000).toLocaleTimeString());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
