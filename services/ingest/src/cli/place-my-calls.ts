/**
 * Place calls from the wallet in `.env` PRIV_KEY — the one you demo with.
 *
 *   npm run demo:mycalls
 *
 * Leaves two pools untouched (ARG 4th, SUI 2nd) so there is still something to
 * place live on stage: the program allows one entry per wallet per pool, so a
 * wallet that has already bet every pool has nothing left to demonstrate.
 */
import { readFileSync } from "node:fs";
import bs58 from "bs58";
import { Connection, Keypair, Transaction } from "@solana/web3.js";
import {
  buildEnterTx,
  fetchPools,
  getProgram,
  toUsdc,
  usdcToBase,
  userAta,
  type AnchorWallet,
} from "@/lib/chain";
import { GOAL_POOLS, bucketLabel } from "@/lib/pools";

const RPC = process.env.SOLANA_DEVNET_RPC ?? "https://api.devnet.solana.com";
const ROOT = new URL("../../../../", import.meta.url).pathname;

/**
 * `[poolIndex, bucket, stakeUsdc]`.
 *
 * Real outcomes: ARG 1st → 1 (09:35) · ARG 2nd → 18 (111:42) · ARG 3rd → 18
 * (120:44) · SUI 1st → 13 (66:50). Three exact calls and one deliberately a
 * bucket out, so the settled view shows a win, a near-miss and the weighting
 * between them rather than a clean sweep.
 */
const MY_CALLS: [number, number, number][] = [
  [0, 1, 25], // ARG 1st goal — exact
  [1, 18, 25], // ARG 2nd goal — exact
  [2, 17, 25], // ARG 3rd goal — one bucket early
  [4, 13, 25], // SUI 1st goal — exact
];

function loadWallet(): Keypair {
  const env = readFileSync(`${ROOT}.env`, "utf8");
  const m = /^\s*PRIV_KEY\s*=\s*["']?([^"'\r\n]+)["']?\s*$/m.exec(env);
  if (!m) throw new Error("PRIV_KEY not found in .env");
  const raw = m[1]!.trim();
  return raw.startsWith("[")
    ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)))
    : Keypair.fromSecretKey(bs58.decode(raw));
}

async function main() {
  const connection = new Connection(RPC, "confirmed");
  const kp = loadWallet();
  const me = kp.publicKey.toBase58();

  const wallet: AnchorWallet = {
    publicKey: kp.publicKey,
    signTransaction: async (tx) => {
      (tx as Transaction).partialSign(kp);
      return tx;
    },
    signAllTransactions: async (txs) => {
      txs.forEach((t) => (t as Transaction).partialSign(kp));
      return txs;
    },
  };

  const usdc = await connection
    .getTokenAccountBalance(userAta(kp.publicKey))
    .then((b) => b.value.uiAmountString)
    .catch(() => "0");
  console.log("wallet:", me);
  console.log("USDC  :", usdc, "\n");

  const program = getProgram(wallet);
  const indexes = GOAL_POOLS.map((p) => p.poolIndex);
  const pools = await fetchPools(program, indexes);

  const todo = MY_CALLS.filter(([poolIndex]) => {
    const p = pools[indexes.indexOf(poolIndex)];
    if (!p) return false;
    if (Date.now() / 1000 >= p.lockTs) return false;
    return !p.entries.some((e) => e.wallet === me);
  });

  if (todo.length === 0) {
    console.log("nothing to place — already entered, or pools locked");
  } else {
    const tx = await buildEnterTx(
      program,
      kp.publicKey,
      todo.map(([poolIndex, bucket, stake]) => ({
        poolIndex,
        bucket,
        stakeBase: usdcToBase(stake),
      })),
    );
    tx.feePayer = kp.publicKey;
    tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
    tx.sign(kp);
    const sig = await connection.sendRawTransaction(tx.serialize());
    await connection.confirmTransaction(sig, "confirmed");

    for (const [poolIndex, bucket, stake] of todo) {
      const gp = GOAL_POOLS.find((g) => g.poolIndex === poolIndex)!;
      console.log(`✓ ${gp.label.padEnd(14)} ${bucketLabel(bucket).padEnd(14)} ${stake} USDC`);
    }
    console.log(`\n  https://explorer.solana.com/tx/${sig}?cluster=devnet`);
  }

  const after = await fetchPools(program, indexes);
  console.log("\nyour calls on-chain:");
  for (let i = 0; i < GOAL_POOLS.length; i++) {
    const gp = GOAL_POOLS[i]!;
    const mine = after[i]?.entries.find((e) => e.wallet === me);
    console.log(
      mine
        ? `  ✓ ${gp.label.padEnd(14)} ${bucketLabel(mine.guess).padEnd(14)} ${toUsdc(mine.stake).toFixed(0)} USDC`
        : `  · ${gp.label.padEnd(14)} (free — place this one live)`,
    );
  }
}

main().catch((e) => {
  console.error(String(e).split("\n")[0]);
  process.exit(1);
});
