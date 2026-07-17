/**
 * Drive the exact code path the browser uses — lib/chain.ts + lib/pools.ts — with
 * a real funded wallet, so the UI's wiring is verified rather than assumed.
 *
 * The browser signs with Phantom; here a Keypair stands in for it. Everything else
 * (PDA derivation, buildEnterTx, pool decoding, payout projection) is the same
 * module the page imports.
 *
 *   npm run ui:check --workspace=@exact-match/ingest
 */
import { readFileSync } from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, Transaction } from "@solana/web3.js";
import { computePayouts } from "@exact-match/payout";
import {
  buildEnterTx,
  fetchPools,
  getProgram,
  poolPda,
  toUsdc,
  usdcToBase,
  userAta,
  type AnchorWallet,
} from "@/lib/chain";
import { GOAL_POOLS, bucketLabel, bucketOf } from "@/lib/pools";

const ROOT = new URL("../../../../", import.meta.url).pathname;

async function main() {
  const payer = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(`${ROOT}keypairs/devnet.json`, "utf8"))),
  );

  // Stand in for Phantom: same interface lib/chain.ts asks wallet-adapter for.
  const wallet: AnchorWallet = {
    publicKey: payer.publicKey,
    signTransaction: async (tx) => {
      (tx as Transaction).partialSign(payer);
      return tx;
    },
    signAllTransactions: async (txs) => {
      txs.forEach((t) => (t as Transaction).partialSign(payer));
      return txs;
    },
  };

  const connection = new Connection("https://api.devnet.solana.com", "confirmed");
  const program = getProgram(wallet);

  console.log("wallet :", payer.publicKey.toBase58());
  const usdc = await connection
    .getTokenAccountBalance(userAta(payer.publicKey))
    .then((b) => b.value.uiAmountString)
    .catch(() => "0");
  console.log("SOL    :", (await connection.getBalance(payer.publicKey)) / LAMPORTS_PER_SOL);
  console.log("USDC   :", usdc, "\n");

  // ── read pools exactly as usePools() does ────────────────────────────────
  const pools = await fetchPools(program, GOAL_POOLS.map((p) => p.poolIndex));
  console.log("pools on-chain:");
  for (let i = 0; i < GOAL_POOLS.length; i++) {
    const gp = GOAL_POOLS[i]!;
    const p = pools[i];
    if (!p) {
      console.log(`  ✗ ${gp.label.padEnd(14)} MISSING — run pools:bootstrap`);
      continue;
    }
    const state = ["Open", "Settled", "Refunding"][p.state];
    console.log(
      `  ✓ ${gp.label.padEnd(14)} ${state?.padEnd(9)} entries=${p.entries.length} ` +
        `pot=${toUsdc(p.totalStaked).toFixed(0)} USDC  lock=${new Date(p.lockTs * 1000).toLocaleTimeString()}`,
    );
  }

  const open = pools.filter((p) => p && p.state === 0 && Date.now() / 1000 < p.lockTs);
  if (open.length === 0) {
    console.log("\nNo open pools — nothing to place. (Locked or already settled.)");
    return;
  }

  // ── place a call through buildEnterTx, exactly like BetPanel ─────────────
  // ARG's 1st goal really landed at 09:35 → bucket 1. Call bucket 1 to be exact.
  const target = GOAL_POOLS[0]!;
  const second = 9 * 60 + 35;
  const bucket = bucketOf(second);
  const stakeUsdc = 25;

  const already = pools[0]?.entries.some((e) => e.wallet === payer.publicKey.toBase58());
  if (already) {
    console.log(`\n· already entered ${target.label} — one entry per wallet per pool`);
  } else {
    const tx = await buildEnterTx(program, payer.publicKey, [
      { poolIndex: target.poolIndex, bucket, stakeBase: usdcToBase(stakeUsdc) },
    ]);
    tx.feePayer = payer.publicKey;
    tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
    const signed = await wallet.signTransaction(tx);
    const sig = await connection.sendRawTransaction(signed.serialize());
    await connection.confirmTransaction(sig, "confirmed");
    console.log(
      `\n✓ placed call  ${target.label} @ ${bucketLabel(bucket)} for ${stakeUsdc} USDC`,
    );
    console.log(`  https://explorer.solana.com/tx/${sig}?cluster=devnet`);
  }

  // ── re-read and show the crowd, as the panel does ────────────────────────
  const [after] = await fetchPools(program, [target.poolIndex]);
  if (!after) throw new Error("pool vanished");
  console.log(`\n${target.label} now:`);
  console.log(`  entries : ${after.entries.length}`);
  console.log(`  pot     : ${toUsdc(after.totalStaked).toFixed(0)} USDC`);
  for (const e of after.entries) {
    console.log(
      `    ${e.wallet.slice(0, 4)}…${e.wallet.slice(-4)}  ${bucketLabel(e.guess).padEnd(14)} ${toUsdc(e.stake).toFixed(0)} USDC`,
    );
  }

  // The projection the panel shows, if this call lands exactly.
  const res = computePayouts(
    after.entries.map((e) => ({ guess: e.guess, stake: BigInt(e.stake) })),
    bucket,
  );
  console.log(
    `\n  if ARG's 1st goal lands in ${bucketLabel(bucket)}: median err=${res.medianError}, ` +
      `pot=${toUsdc(res.vault).toFixed(0)} USDC`,
  );
  console.log(`  vault PDA: ${poolPda(target.poolIndex).toBase58()}`);
  console.log("\n✓ UI code path works end-to-end against devnet");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
