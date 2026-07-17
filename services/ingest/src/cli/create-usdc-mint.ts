/**
 * Create the demo USDC mint and hand out test balances.
 *
 *   npm run usdc:create                     # create the mint (writes .usdc-mint.json)
 *   npm run usdc:mint -- <address> [amount] # mint test USDC to a wallet (default 500)
 *
 * This is OUR mint, not Circle's. Circle's devnet USDC
 * (4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU) is the real article but its mint
 * authority is Circle's, so a demo can only ever hold what a faucet hands out —
 * ~10 USDC, which makes every pot look like rounding error. This mint is 6-decimal
 * SPL Token like the real thing, so wallets and the program treat it identically,
 * and we can fund any wallet on demand.
 *
 * It is test money and the UI says so.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  createAssociatedTokenAccountIdempotent,
  createMint,
  mintTo,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";

const RPC = process.env.SOLANA_DEVNET_RPC ?? "https://api.devnet.solana.com";
const ROOT = new URL("../../../../", import.meta.url).pathname;
const KEYPAIR_PATH = `${ROOT}keypairs/devnet.json`;
const MINT_FILE = `${ROOT}.usdc-mint.json`;

export const USDC_DECIMALS = 6;

function authority(): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEYPAIR_PATH, "utf8"))));
}

export function savedMint(): PublicKey | null {
  if (!existsSync(MINT_FILE)) return null;
  return new PublicKey(JSON.parse(readFileSync(MINT_FILE, "utf8")).mint);
}

async function create() {
  const connection = new Connection(RPC, "confirmed");
  const auth = authority();

  const existing = savedMint();
  if (existing) {
    console.log("mint already exists:", existing.toBase58());
    console.log("(delete .usdc-mint.json to make a new one)");
    return existing;
  }

  console.log("authority:", auth.publicKey.toBase58());
  console.log("balance  :", (await connection.getBalance(auth.publicKey)) / LAMPORTS_PER_SOL, "SOL");

  const mint = await createMint(
    connection,
    auth,
    auth.publicKey, // mint authority — lets us fund demo wallets on demand
    null, // no freeze authority: nothing in this demo should be freezable
    USDC_DECIMALS,
    undefined,
    { commitment: "confirmed" },
    TOKEN_PROGRAM_ID,
  );

  writeFileSync(MINT_FILE, JSON.stringify({ mint: mint.toBase58(), decimals: USDC_DECIMALS }, null, 2));
  console.log("\n✓ created demo USDC mint:", mint.toBase58());
  console.log("  decimals:", USDC_DECIMALS, "· program: SPL Token · freeze authority: none");
  console.log("  written to .usdc-mint.json");
  console.log(`\n  https://explorer.solana.com/address/${mint.toBase58()}?cluster=devnet`);
  return mint;
}

async function mintToWallet(target: string, amount: number) {
  const connection = new Connection(RPC, "confirmed");
  const auth = authority();
  const mint = savedMint();
  if (!mint) throw new Error("no mint yet — run `npm run usdc:create` first");

  const owner = new PublicKey(target);
  const ata = await createAssociatedTokenAccountIdempotent(
    connection,
    auth, // authority pays the ATA rent, so a fresh wallet needs no SOL to receive
    mint,
    owner,
    { commitment: "confirmed" },
    TOKEN_PROGRAM_ID,
  );

  await mintTo(
    connection,
    auth,
    mint,
    ata,
    auth,
    BigInt(Math.round(amount * 10 ** USDC_DECIMALS)),
    [],
    { commitment: "confirmed" },
    TOKEN_PROGRAM_ID,
  );

  const bal = await connection.getTokenAccountBalance(ata);
  console.log(`✓ minted ${amount} USDC to ${target}`);
  console.log(`  balance now: ${bal.value.uiAmountString} USDC  (ata ${ata.toBase58()})`);
}

async function main() {
  const args = process.argv.slice(2);
  const target = args.find((a) => !a.startsWith("-") && a.length > 30);

  if (!target) {
    await create();
    return;
  }
  const amount = Number(args.find((a) => /^\d+(\.\d+)?$/.test(a)) ?? 500);
  await mintToWallet(target, amount);
}

main().catch((e) => {
  console.error(String(e).split("\n")[0]);
  process.exit(1);
});
