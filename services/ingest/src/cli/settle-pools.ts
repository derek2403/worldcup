/**
 * Settle the demo fixture's goal pools from the recorded TxLINE feed.
 *
 *   npm run pools:settle --workspace=@exact-match/ingest
 *
 * The outcome is DERIVED, never typed in: this reads `txline-raw/18222446/
 * scores.ndjson` and walks `Score.Participant{1,2}.Total.Goals` transitions to
 * find the second each goal actually landed, then converts to a 5-minute bucket.
 * A goal the feed retracted (VAR) decrements the count and is dropped with it —
 * which is why this cannot be done by counting `Action == "goal"` frames.
 *
 * This is the piece the `validate_stat` CPI eventually replaces: same numbers,
 * but proven on-chain instead of asserted by the resolver's signature.
 */
import { readFileSync } from "node:fs";
import { AnchorProvider, BN, Program, Wallet, type Idl } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";

const RPC = process.env.SOLANA_DEVNET_RPC ?? "https://api.devnet.solana.com";
const ROOT = new URL("../../../../", import.meta.url).pathname;
const IDL_PATH = `${ROOT}program/target/idl/exact_match.json`;
const KEYPAIR_PATH = `${ROOT}keypairs/devnet.json`;
const FEED = `${ROOT}txline-raw/18222446/scores.ndjson`;

const BUCKET_SECONDS = 5 * 60;
const MAX_REAL_BUCKET = 18;
const NEVER_BUCKET = 20;

const GOAL_POOLS = [
  { poolIndex: 0, side: "home", ordinal: 1, label: "ARG 1st goal" },
  { poolIndex: 1, side: "home", ordinal: 2, label: "ARG 2nd goal" },
  { poolIndex: 2, side: "home", ordinal: 3, label: "ARG 3rd goal" },
  { poolIndex: 3, side: "home", ordinal: 4, label: "ARG 4th goal" },
  { poolIndex: 4, side: "away", ordinal: 1, label: "SUI 1st goal" },
  { poolIndex: 5, side: "away", ordinal: 2, label: "SUI 2nd goal" },
] as const;

const bucketOf = (second: number) =>
  Math.min(MAX_REAL_BUCKET, Math.floor(second / BUCKET_SECONDS));

const mmss = (s: number) =>
  `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

/** Goal seconds per side, from Score.Total transitions (retractions included). */
function goalsFromFeed(): { home: number[]; away: number[] } {
  const frames = readFileSync(FEED, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l).data);

  const out: { home: number[]; away: number[] } = { home: [], away: [] };
  const seen = { home: 0, away: 0 };
  let lastClock = 0;

  for (const f of frames) {
    if (f.Clock?.Seconds != null) lastClock = f.Clock.Seconds;
    if (!f.Score) continue;

    for (const [side, key] of [
      ["home", "Participant1"],
      ["away", "Participant2"],
    ] as const) {
      const total = f.Score[key]?.Total?.Goals ?? 0;
      const prev = seen[side];
      if (total > prev) {
        for (let i = prev; i < total; i++) out[side].push(f.Clock?.Seconds ?? lastClock);
      } else if (total < prev) {
        // VAR retraction: the most recent goal for that side never happened.
        for (let i = total; i < prev; i++) out[side].pop();
      }
      seen[side] = total;
    }
  }
  return out;
}

async function main() {
  const goals = goalsFromFeed();
  console.log("derived from txline-raw/18222446/scores.ndjson:");
  console.log("  ARG goals:", goals.home.map(mmss).join(", ") || "none");
  console.log("  SUI goals:", goals.away.map(mmss).join(", ") || "none", "\n");

  const connection = new Connection(RPC, "confirmed");
  const payer = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(KEYPAIR_PATH, "utf8"))),
  );
  const idl = JSON.parse(readFileSync(IDL_PATH, "utf8")) as Idl;
  const provider = new AnchorProvider(connection, new Wallet(payer), { commitment: "confirmed" });
  const program = new Program(idl, provider);
  const fixtureId = new BN(process.env.FIXTURE_ID ?? "18222446");

  for (const p of GOAL_POOLS) {
    const [poolPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("pool"), fixtureId.toArrayLike(Buffer, "le", 8), Buffer.from([p.poolIndex])],
      program.programId,
    );

    const info = await connection.getAccountInfo(poolPda);
    if (!info) {
      console.log(`· ${p.label.padEnd(14)} no pool on-chain — skipped`);
      continue;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pool: any = await (program.account as any).pool.fetch(poolPda);
    if (pool.state !== 0) {
      console.log(`· ${p.label.padEnd(14)} already settled (actual=${pool.actual})`);
      continue;
    }

    const second = goals[p.side][p.ordinal - 1];
    // The goal never happened → NEVER. This is a real outcome, not a missing one:
    // ARG's 4th goal and SUI's 2nd never came, and calls on them settle at 20.
    const actual = second === undefined ? NEVER_BUCKET : bucketOf(second);

    try {
      await program.methods
        .settle(actual)
        .accounts({ resolver: payer.publicKey, pool: poolPda })
        .rpc();
      const how = second === undefined ? "NEVER" : `${mmss(second)} → bucket ${actual}`;
      console.log(`✓ ${p.label.padEnd(14)} settled  ${how}`);
    } catch (e) {
      console.log(`✗ ${p.label.padEnd(14)} ${String(e).split("\n")[0]}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
