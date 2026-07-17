/**
 * Seed the demo pools with a realistic crowd.
 *
 *   npm run demo:seed
 *
 * Mints test USDC to a few deterministic throwaway wallets and has each place
 * calls, so the lanes show a real distribution instead of a single lonely bar.
 *
 * Three deliberate choices:
 *
 * 1. The funder wallet places NOTHING. The program allows one entry per wallet per
 *    pool, so betting from the wallet you will demo with would lock you out of
 *    placing that call live on stage.
 *
 * 2. Wallets are derived from a fixed seed, so re-running tops the crowd up instead
 *    of stranding funds in fresh throwaway keys.
 *
 * 3. The spread is shaped, not random. Each pool gets a cluster of plausible calls,
 *    and the real outcome sits inside the spread but is NOT the most crowded
 *    bucket — which is the whole thesis (README §5.3): being right where the crowd
 *    is wrong is what pays.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import bs58 from "bs58";
import {
  createAssociatedTokenAccountIdempotent,
  mintTo,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import {
  buildEnterTx,
  fetchPools,
  getProgram,
  toUsdc,
  usdcToBase,
  userAta,
  USDC_MINT,
  type AnchorWallet,
} from "@/lib/chain";
import { GOAL_POOLS, bucketLabel } from "@/lib/pools";

const RPC = process.env.SOLANA_DEVNET_RPC ?? "https://api.devnet.solana.com";
const ROOT = new URL("../../../../", import.meta.url).pathname;
const SOL = (n: number) => Math.round(n * LAMPORTS_PER_SOL);

/** Enough SOL per demo wallet to pay signature fees. ATA rent is on the minter. */
const FEE_FLOOR = SOL(0.02);

/**
 * Per pool: one call per demo wallet, `[bucket, stakeUsdc]`.
 *
 * Real outcomes (derived from txline-raw, see pools:settle):
 *   ARG 1st → bucket 1 (09:35) · ARG 2nd → 18 (111:42) · ARG 3rd → 18 (120:44)
 *   ARG 4th → NEVER   · SUI 1st → 13 (66:50) · SUI 2nd → NEVER
 */
const PLAN: Record<number, [number, number][]> = {
  // ARG 1st goal — actual bucket 1. Crowd leans late; one caller nails it.
  0: [[3, 25], [5, 15], [1, 20], [2, 30], [0, 10], [4, 15]],
  // ARG 2nd goal — actual 18 (extra time). Crowd expects normal time.
  1: [[11, 20], [14, 25], [18, 15], [9, 10], [16, 30], [12, 15]],
  // ARG 3rd goal — actual 18. Thin pool, long odds.
  2: [[17, 15], [18, 25], [20, 10], [15, 20]],
  // ARG 4th goal — actual NEVER (20). Some believers, some realists.
  3: [[20, 20], [16, 15], [20, 10], [18, 25]],
  // SUI 1st goal — actual 13 (66:50). Crowd spread across the second half.
  4: [[8, 25], [13, 20], [11, 15], [15, 30], [13, 10], [17, 15]],
  // SUI 2nd goal — actual NEVER (20).
  5: [[14, 15], [20, 20], [18, 10]],
};

const WALLET_COUNT = Math.max(...Object.values(PLAN).map((p) => p.length));

function loadKeypairFromEnv(): Keypair {
  const env = readFileSync(`${ROOT}.env`, "utf8");
  const m = /^\s*PRIV_KEY\s*=\s*["']?([^"'\r\n]+)["']?\s*$/m.exec(env);
  if (!m) throw new Error("PRIV_KEY not found in .env");
  const raw = m[1]!.trim();
  return raw.startsWith("[")
    ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)))
    : Keypair.fromSecretKey(bs58.decode(raw));
}

/** The mint authority — only this key can hand out test USDC. */
function loadMinter(): Keypair {
  return Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(`${ROOT}keypairs/devnet.json`, "utf8"))),
  );
}

const walletOf = (kp: Keypair): AnchorWallet => ({
  publicKey: kp.publicKey,
  signTransaction: async (tx) => {
    (tx as Transaction).partialSign(kp);
    return tx;
  },
  signAllTransactions: async (txs) => {
    txs.forEach((t) => (t as Transaction).partialSign(kp));
    return txs;
  },
});

async function main() {
  const connection = new Connection(RPC, "confirmed");
  const funder = loadKeypairFromEnv();
  const minter = loadMinter();

  console.log("funder :", funder.publicKey.toBase58(), "(pays SOL fees)");
  console.log("minter :", minter.publicKey.toBase58(), "(demo USDC authority)");
  console.log("mint   :", USDC_MINT.toBase58());
  console.log("note   : the funder places no calls — it stays free to bet in the UI\n");

  // ── check the pools are enterable before spending anything ───────────────
  const indexes = GOAL_POOLS.map((p) => p.poolIndex);
  const pools = await fetchPools(getProgram(walletOf(funder)), indexes);
  if (pools.some((p) => !p)) throw new Error("pool(s) missing — run pools:bootstrap first");
  const now = Date.now() / 1000;
  if (pools.some((p) => p && now >= p.lockTs)) {
    throw new Error(
      `pools locked at ${new Date(pools[0]!.lockTs * 1000).toLocaleTimeString()} — bootstrap a fresh FIXTURE_ID.`,
    );
  }
  console.log(`pools open until ${new Date(pools[0]!.lockTs * 1000).toLocaleTimeString()}\n`);

  const wallets = Array.from({ length: WALLET_COUNT }, (_, i) =>
    Keypair.fromSeed(createHash("sha256").update(`exact-match-demo-wallet-${i}`).digest()),
  );

  /** What wallet `w` actually stakes: its own calls, not the fleet average. */
  const needOf = (w: number) =>
    GOAL_POOLS.reduce((s, gp) => s + (PLAN[gp.poolIndex]?.[w]?.[1] ?? 0), 0);

  // ── SOL for fees ─────────────────────────────────────────────────────────
  const feeTx = new Transaction();
  for (const w of wallets) {
    const have = await connection.getBalance(w.publicKey);
    if (have >= FEE_FLOOR) continue;
    feeTx.add(
      SystemProgram.transfer({
        fromPubkey: funder.publicKey,
        toPubkey: w.publicKey,
        lamports: FEE_FLOOR - have,
      }),
    );
  }
  if (feeTx.instructions.length > 0) {
    feeTx.feePayer = funder.publicKey;
    feeTx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
    feeTx.sign(funder);
    await connection.confirmTransaction(
      await connection.sendRawTransaction(feeTx.serialize()),
      "confirmed",
    );
    console.log(`✓ topped up SOL fees for ${feeTx.instructions.length} wallet(s)`);
  }

  // ── test USDC for stakes ─────────────────────────────────────────────────
  for (let w = 0; w < wallets.length; w++) {
    const kp = wallets[w]!;
    const want = needOf(w);
    const ata = await createAssociatedTokenAccountIdempotent(
      connection,
      minter, // the minter pays ATA rent, so demo wallets need no extra SOL
      USDC_MINT,
      kp.publicKey,
      { commitment: "confirmed" },
      TOKEN_PROGRAM_ID,
    );
    const have = Number((await connection.getTokenAccountBalance(ata)).value.amount);
    const short = usdcToBase(want) - have;
    if (short > 0) {
      await mintTo(
        connection,
        minter,
        USDC_MINT,
        ata,
        minter,
        BigInt(short),
        [],
        { commitment: "confirmed" },
        TOKEN_PROGRAM_ID,
      );
    }
  }
  console.log(`✓ minted test USDC to ${wallets.length} demo wallets`);

  // ── each wallet places all of its calls in one transaction ───────────────
  let placed = 0;
  for (let w = 0; w < wallets.length; w++) {
    const kp = wallets[w]!;
    const me = kp.publicKey.toBase58();
    const calls = GOAL_POOLS.flatMap((gp, i) => {
      const row = PLAN[gp.poolIndex]?.[w];
      if (!row) return [];
      // One entry per wallet per pool — skip what this wallet already has, so a
      // re-run tops the crowd up instead of failing the whole transaction.
      if (pools[i]?.entries.some((e) => e.wallet === me)) return [];
      return [{ poolIndex: gp.poolIndex, bucket: row[0], stakeBase: usdcToBase(row[1]) }];
    });
    if (calls.length === 0) continue;

    const tx = await buildEnterTx(getProgram(walletOf(kp)), kp.publicKey, calls);
    tx.feePayer = kp.publicKey;
    tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
    tx.sign(kp);
    await connection.confirmTransaction(
      await connection.sendRawTransaction(tx.serialize()),
      "confirmed",
    );
    placed += calls.length;
    console.log(`✓ ${me.slice(0, 4)}…${me.slice(-4)} placed ${calls.length} call(s)`);
  }

  // ── show what the lanes will now render ──────────────────────────────────
  const after = await fetchPools(getProgram(walletOf(funder)), indexes);
  console.log(`\n${placed} calls placed. Pools now:\n`);
  for (let i = 0; i < GOAL_POOLS.length; i++) {
    const gp = GOAL_POOLS[i]!;
    const p = after[i];
    if (!p) continue;
    const hist = new Map<number, number>();
    for (const e of p.entries) hist.set(e.guess, (hist.get(e.guess) ?? 0) + e.stake);
    const spread = [...hist.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([b, s]) => `${bucketLabel(b)}=${toUsdc(s).toFixed(0)}`)
      .join("  ");
    console.log(
      `  ${gp.label.padEnd(14)} ${String(p.entries.length).padStart(2)} entries  pot ${toUsdc(p.totalStaked).toFixed(0)} USDC`,
    );
    console.log(`    ${spread}`);
  }

  const usdcLeft = await connection
    .getTokenAccountBalance(userAta(funder.publicKey))
    .then((b) => b.value.uiAmountString)
    .catch(() => "0");
  console.log(`\nfunder: ${usdcLeft} USDC, no entries — free to bet in the UI`);
}

main().catch((e) => {
  console.error(String(e).split("\n")[0]);
  process.exit(1);
});
