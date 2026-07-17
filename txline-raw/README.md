# World Cup match data — raw TxLINE only

Live capture from the TxLINE (TxODDS) devnet feed for the demo fixture.
**This bundle contains ONLY data TxLINE sent** — everything we generated has been removed
(materialized timelines, reconnect cursors, session metadata, receive-timestamps, heartbeats).

Trimmed to the demo fixture: the five other captures (FRA-MAR, NOR-ENG, ESP-BEL, FRA-ESP,
ENG-ARG) were deleted and were never committed, so they are gone.

## Fixture

`18222446` — **Argentina 3–1 Switzerland (AET)**, the only capture with a red card.
Participant1 = 1489 Argentina (home), Participant2 = 3099 Switzerland.
This is the match `lib/demo.ts` replays; `MATCH_EVENTS` there is derived from this folder.

## Files

- `scores.ndjson` — live score feed, 1,294 lines. One JSON per line: `{ "id": <TxLINE SSE event id>,
  "data": <TxLINE score frame> }`. `data` is TxLINE's payload verbatim: FixtureId, Action, Seq,
  StatusId (phase), Clock{Seconds,Running}, Stats{ statCode: cumulativeCount }, Score, PlayerStats, etc.
- `odds.ndjson` — live odds feed, same `{id,data}` shape. One bookmaker (`TXLineStablePriceDemargined`),
  three market types (`OVERUNDER_PARTICIPANT_GOALS`, `ASIANHANDICAP_PARTICIPANT_GOALS`,
  `1X2_PARTICIPANT_RESULT`). Prices are integers ×1000 (`2088` = 2.088); line in `MarketParameters`.
- `historical.raw.json` — TxLINE's `/api/scores/historical` full-match response, verbatim.
  **Despite the name this is not JSON** — it is a raw SSE stream of `id:` / `data:` line pairs.
  Parse with `grep '^data: ' | sed 's/^data: //'`. It is the only source of team and player
  **names**, via a `lineups` action the live feed never sends.

## Reading a frame

Prefer the decoded `Score` object over `Stats`. It is already period-split and uses named fields:

    Score.Participant1.{H1,HT,H2,ET1,ET2,ETTotal,Total}.{Goals,YellowCards,RedCards,Corners}

If you do read `Stats`: base 1/2 = team1/team2 goals, 3/4 = yellows, 5/6 = reds, 7/8 = corners.
Period-prefixed codes are `period*1000 + base`:

    1000 = 1st half   2000 = HALF-TIME   3000 = 2nd half
    4000 = ET1        5000 = ET2         7000 = ET total

(An earlier version of this file said 2000 = 2nd half. It does not — 2000 is the half-time
snapshot and 3000 is the second half. Verified against the `Score` object on this fixture and on
a regulation-time one. Using the old mapping silently reads halftime as the second half.)

StatusId (phase): 1 = pre-match, 2 = 1st half, 3 = halftime, 4 = 2nd half, 5 = full time,
6–10 = extra-time phases, 100 = `game_finalised`.

## Gotchas

- **Do not count `Action == "goal"` frames.** TxLINE repeats a goal across several Seqs and never
  un-fires it; VAR-disallowed goals are retracted by a following `action_discarded`. Derive events
  from `Score`/`Stats` transitions instead — a decrease is a retraction.
- **The clock runs through stoppage.** It does not reset per period: the 2nd half resumes at 2700,
  extra time at 5400, and this fixture ran to 7428 (123:48). The winning goal lands at 120:44,
  past the nominal 120'.
- **Player attribution** lives in `PlayerStats`, keyed by the player's `normativeId`, which resolves
  to a name through the `lineups` frame in `historical.raw.json`.
