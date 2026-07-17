# Resolution formula

How a settled pool prices every call. This is the specification behind
`packages/payout/src/index.ts` (TypeScript) and
`program/programs/exact-match/src/payout.rs` (Rust) — one algorithm, two
implementations, pinned to `docs/payout-vectors.json` so they cannot drift.

Adapted from Trepa's documented median-error rule; see README §5.3.

---

## 1. Notation

For one pool with $n$ entries:

| Symbol | Meaning | Type |
|---|---|---|
| $a$ | the **actual** outcome, from the settled feed | ℤ |
| $g_i$ | entry $i$'s call | ℤ |
| $s_i$ | entry $i$'s stake, in token base units | ℕ |
| $e_i$ | entry $i$'s error | ℕ |
| $\tilde{e}$ | the pool's median error | ℕ |
| $W$ | the winning set | ⊆ {1..n} |
| $L$ | the losers' pot | ℕ |
| $w_i$ | entry $i$'s accuracy weight | ℕ |
| $\pi_i$ | entry $i$'s payout | ℕ |
| $V$ | the vault, $\sum_i s_i$ | ℕ |
| $S$ | weight scale, $10^6$ | const |

The unit of $a$ and $g_i$ is whatever the pool counts — a 5-minute bucket index
for WHEN pools, minutes for the draw-duration market, goals for a COUNT pool. The
formula never learns which; it only subtracts.

---

## 2. The formula

**Error** — absolute deviation from the outcome:

$$e_i = \lvert g_i - a \rvert$$

**Median error** — the pool's own centre, not a fixed threshold:

$$\tilde{e} = \operatorname{med}(e_1, \dots, e_n)$$

with, for even $n$, the **lower** of the two middle values of the ascending sort:

$$\tilde{e} = e_{(\lfloor (n-1)/2 \rfloor)} \quad \text{(0-indexed on the sorted list)}$$

**Winners** — at least half the pool, by construction:

$$W = \{\, i : e_i \le \tilde{e} \,\}$$

**Accuracy kernel** — a discrete Cauchy (Lorentzian) kernel, integer-floored:

$$\mathrm{ACC}(e) = \left\lfloor \frac{S}{1 + e^2} \right\rfloor, \qquad S = 10^6$$

**Weight** — accuracy × conviction. Losers carry no weight:

$$w_i = \begin{cases} s_i \cdot \mathrm{ACC}(e_i) & i \in W \\ 0 & i \notin W \end{cases}$$

**Losers' pot** — the money that changes hands:

$$L = \sum_{j \notin W} s_j$$

**Payout** — stake back, plus a weighted share of the losers' pot:

$$\boxed{\;\pi_i = \begin{cases} s_i + \left\lfloor \dfrac{L \cdot w_i}{\sum_{k \in W} w_k} \right\rfloor & i \in W \\[2ex] 0 & i \notin W \end{cases}\;}$$

**Dust** — what floor division leaves behind:

$$D = V - \sum_i \pi_i \;\ge\; 0$$

Dust stays in the vault. There is no protocol fee and no fee switch: $D$ is a
rounding artefact of integer division, typically a handful of base units, not a rake.

---

## 3. Why this shape

**Why the median, not the mean.** The threshold is the pool's own median error, so
$\lvert W \rvert \ge n/2$ always: roughly half the room is paid whatever the
outcome. It is also robust — one absurd call cannot drag the bar, where a mean
would let a single wild guess move who wins. And it needs no parameter: the pool
sets its own bar every time, so a tight pool is hard to win and a scattered pool
is forgiving, automatically.

**Why $1/(1+e^2)$.** It is steep near zero and has fat tails:

$$\mathrm{ACC}(0) = 1{,}000{,}000 \qquad \mathrm{ACC}(1) = 500{,}000 \qquad \mathrm{ACC}(2) = 200{,}000 \qquad \mathrm{ACC}(3) = 100{,}000$$

Being exactly right is worth **2×** being one out and **10×** being three out. A
linear kernel would not separate them; an exponential one would zero out anything
past a couple of units and make the tail pointless to play. The Cauchy shape keeps
near-misses in the money while still paying precision a real premium — which is the
product's whole claim.

**Why weight by stake.** $w_i = s_i \cdot \mathrm{ACC}(e_i)$ makes the share
proportional to conviction *and* accuracy. Two entries with the same error split
that bucket in proportion to what they risked.

**Why the crowd matters.** $\sum_{k \in W} w_k$ is the denominator, so your share
falls as others crowd your answer. Twenty wallets on the same exact call share
$L$ twenty ways; one lonely exact call takes it nearly all. **Exact and lonely pays
most** — that is this term, and nothing else.

---

## 4. Properties

Each is asserted in the test suites, not merely claimed.

**Conservation.** $\sum_i \pi_i \le V$. Winners receive their own stake plus a
partition of $L$, and $\sum_{i \in W} \lfloor L w_i / \sum w \rfloor \le L$ because
floor only ever rounds down. The vault can never pay out more than was staked —
`never_pays_out_more_than_the_vault` in `payout.rs`, and the `totalPayout <= vault`
invariant on every vector.

**All-tie ⇒ full refund.** If every $e_i$ is equal then $\tilde{e} = e_i$ for all
$i$, so $W$ is everyone, $L = 0$, and $\pi_i = s_i$. Nobody was more right than
anyone else, so no money moves. (Vectors `all-tie-exact`, `all-tie-same-error`.)

**Single entry ⇒ refund.** $n = 1 \Rightarrow W = \{1\}, L = 0 \Rightarrow \pi_1 = s_1$.
You cannot win money from an empty room. This is why the UI's "if exact" figure
shows your stake back when you are the only entrant, rather than a multiplier.

**Ties at the median are included.** $\le$, not $<$. Entries sharing the median
error share their weight bucket automatically.

**No admin term.** There is no coefficient anywhere in $\pi_i$ that anyone can set.

---

## 5. Worked example — ARG 1st goal

Real numbers, verified against `computePayouts`. Argentina's first goal landed at
09:35, i.e. bucket $a = 1$. Seven entries:

| $i$ | call $g_i$ | stake $s_i$ | $e_i$ | $\mathrm{ACC}(e_i)$ | $w_i = s_i \cdot \mathrm{ACC}$ | $\pi_i$ |
|---|---|---|---|---|---|---|
| 1 | 3 | 25 | 2 | 200,000 | 0 — outside median | 0 |
| 2 | 5 | 15 | 4 | 58,823 | 0 — outside median | 0 |
| 3 | 1 | 20 | 0 | 1,000,000 | 2.0e13 | **36.92** |
| 4 | 2 | 30 | 1 | 500,000 | 1.5e13 | **42.69** |
| 5 | 0 | 10 | 1 | 500,000 | 5.0e12 | **14.23** |
| 6 | 4 | 15 | 3 | 100,000 | 0 — outside median | 0 |
| 7 | 1 | 25 | 0 | 1,000,000 | 2.5e13 | **46.15** |

Errors sorted: $[0, 0, 1, 1, 2, 3, 4]$, $n = 7$ odd, so $\tilde{e} = e_{(3)} = 1$.

$W = \{3, 4, 5, 7\}$ (errors 0, 1, 1, 0). Entry 1 has $e = 2 > \tilde{e}$, so despite a
non-zero kernel value it carries **no weight** — the median gate comes first, and
$\mathrm{ACC}$ never applies to a loser.

$$L = 25 + 15 + 15 = 55 \text{ USDC} \qquad \sum_{k \in W} w_k = 6.5 \times 10^{13}$$

Entry 7 (exact, 25 staked):

$$\pi_7 = 25 + \left\lfloor \frac{55 \times 2.5\times10^{13}}{6.5\times10^{13}} \right\rfloor = 25 + 21.15 = 46.15\ \text{USDC}$$

Two readings worth pulling out, because they are the product in miniature:

**Same accuracy, different conviction.** Entries 3 and 7 both called exactly; both
hold $\mathrm{ACC} = 10^6$. Entry 7 takes 46.15 and entry 3 takes 36.92, purely
because it staked 25 against 20.

**Conviction can beat accuracy.** Entry 4 was a bucket *wrong* and still out-earns
entry 3, which was exactly right — 42.69 against 36.92 — because it staked 30 against
20. The kernel halves entry 4's weight for the miss, but 1.5× the stake more than
covers it. Precision is rewarded, not worshipped.

$$V = 140,\quad \sum_i \pi_i = 139.999998,\quad D = 2 \text{ base units}$$

Every figure above is asserted against `computePayouts` — the table is generated
output, not arithmetic done by hand in a doc.

---

## 6. Overflow

With USDC at 6 decimals, $s_i \le 100\text{e}6$ and $\mathrm{ACC} \le 10^6$, so
$w_i \le 10^{14}$. The intermediate product is the dangerous one:

$$L \cdot w_i \;\lesssim\; 6.4\times10^{9} \times 10^{14} = 6.4\times10^{23}$$

That overflows `u64` (max $1.8\times10^{19}$) **and** JavaScript's safe integer range
($9.0\times10^{15}$). TypeScript uses `BigInt`; Rust **must** use `u128` for this
product. Final payouts are bounded by $V$ and fit `u64` comfortably.

This is the single most dangerous line in the system — a silent wrap here would
mis-pay a real pool — which is why both implementations are pinned to the same
vector file, and why `normal` in that file is chosen to exercise a ~2e20 product.
