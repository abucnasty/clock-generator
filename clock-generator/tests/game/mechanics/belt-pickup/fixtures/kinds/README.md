# Belt pickup by every inserter kind: game recordings

Factorio 2.1.24 (Space Age), recorder mod `clock-generator-recorder` 0.12.0, recorded headless on the harness save on
2026-12-09 and 2026-12-10. 2,292 traces of one inserter taking iron plates from a belt beside it into a chest that is
emptied every tick. The replay (`tests/core/replays/belt-pickup-kinds*.test.ts`) runs each one on the core's tick. It builds
every key with no belt pickup refused (the part option `any_belt_pickup`), so a key that the simulator does not run yet
is still held against its recording; the table of the keys that run is `inserter-spec.ts` (`BELT_PICKUP_PLACES` and
`BELT_PICKUP_NOT_ADMITTED`). [recorded-sets.json](recorded-sets.json) describes the sets to the replay and to the cutter.

| Set | Folder | Traces | Samples kept | What varies |
|---|---|---|---|---|
| matrix | `matrix/` | 1,760 | 0 to 600 | 5 kinds, 5 qualities, hands (stack inserter 16, 15, 4; bulk 12, 10; the others 4, 1), 4 belt tiers, belt stacks 1 to 4, moving and under backpressure; the item on both lanes; a straight belt |
| underground | `underground/` | 40 | 0 to 600 | the pickup tile is an underground belt's entrance or exit; turbo, belt stack 4, normal and legendary of each kind |
| one lane | `one-lane/` | 40 | 0 to 600 | the item on the near lane only, or on the far lane only; turbo, belt stack 4 |
| window | `window/` | 12 | 0 to 600 | a circuit condition open 2 or 3 ticks in every 6; turbo under backpressure, belt stacks 1 and 4; legendary and normal bulk inserter, legendary stack inserter |
| start phase | `start-phase/` | 320 | 0 to the first delivery plus 10 | the inserter let go at each of eight following ticks; moving belts of the four tiers, belt stack 4 |
| sparse | `sparse/` | 120 | 0 to 3,000 | one stack on each lane every 20 to 60 ticks (a lane that is not saturated); moving turbo belt, belt stacks 1 and 4 |

Each file is one game: `{game, recorder, traces}`. The fields of a trace are listed at the top of
[cut-fixture.py](cut-fixture.py).

## Conventions

- **Samples and updates.** Sample t shows the game after its update t - 1. The inserter is held by script until sample
  0, so update 0 is its first. The replay's read after update u is held against sample u + 1.
- **Positions.** In 1/256 tile from where the lane leaves the pickup tile, counted down to 0. The lines upstream of
  the pickup tile follow on: one tile of belt on a straight belt; at an underground belt's entrance or exit every line
  the recorder wrote (at an exit: the tunnel, the entrance's half tile and the belt before it).
- **Feeds.** A stack first seen in sample u + 1 is fed before update u at its position there plus the belt's step. No
  stack was taken in the update it came onto the watched line (the cutter stops on a gain with nothing lost).
- **Order in an update.** The control is set, the arrivals are fed, the chest is emptied, then the tick runs: the stacks
  that stay move first, then the hand grabs.
- **Departure.** The final grab of a delivered hand is found from the delivery backwards. The departure is the first
  sample after it from which the hand moves in every sample up to the delivery. A move of the hand that a later grab
  or a stand follows is no departure (in `matrix/transport-s4-moving-lboth`, cell 52, the hand holds 8 at sample 35,
  moves at 36, grabs again at 40 and 41 and departs at 42). In the matrix every departure is the sample after the
  final grab. The core's event is the tick its inserter enters the swing to the sink: the game's departure sample d is
  the core's swing entered in tick d + 0. This constant (`DEPARTURE_OFFSET`) is the same for every trace; it is taken
  from the legendary stack inserter's matrix traces.
- **A hand the trace ends in** is clipped: its held counts and lane stocks are asserted like any other sample, and no
  departure is asserted from its first grab on.
- **Windows.** The recorder wrote the combinator's switch, the signal the inserter reads and whether the inserter's
  status is other than "disabled by control" (open). The signal follows the switch by one sample and the open state by
  two. The trace keeps the open state: its value in sample u is the control of update u (every gain of update u has
  open 1 in sample u). The replay sets it before update u as a control that is on or off, of the game-clock kind,
  without look-ahead.

## Replay

Commands run from `clock-generator/`.

| Command | What it replays |
|---|---|
| `npm test` | The everyday part: every trace of a set whose `everyday` is null, else the files its `everyday` names |
| `npm run replay:belt-pickups` | Every trace. Run it when a place is admitted, and before a merge that changes the simulator or the pickup rules |
| `BELT_PICKUP_RECORDINGS=<folder> npm test -- tests/core/replays/belt-pickup-kinds-folder.test.ts` | Every `.json.zst` in a folder anywhere, before it is committed. `BELT_PICKUP_FOLDER_REPORT=<file>` writes a line for each trace |

Every run sends each key of the table through the generator and the core.

## Add a recorded place

1. Put the traces in a folder here and give the set an entry in `recorded-sets.json`: its `traces`, the last sample kept,
   the layouts and lane uses it records in full (`places`), and its `everyday` part. For a new place that part is turbo
   belts with stacks of 4: `{ "files": "turbo-s4-", "traces": <their number> }`. A layout the recorder names for the
   first time also goes into `layouts`.
2. Add the place to `BELT_PICKUP_PLACES` (`inserter-spec.ts`) and to `PLACES` (`belt_pickup_keys.rs` in the core), with the
   same values. A place with fewer qualities, belts or belt stacks than the first one also gets its words for a refusal
   (`limits`).
3. List a recorded key that does not match in both tables (`BELT_PICKUP_NOT_ADMITTED`, `NOT_ADMITTED`). For the
   legendary stack inserter list the trace in `BELT_PICKUP_KNOWN_MISMATCHES` instead.
4. `clears_not_tested_warning` on the place ends the "not tested" warning of the legendary stack inserter there, except
   for a hand that was not recorded and for a known mismatch.

A lane use other than both, near or far, a mapped bend and the end of a straight belt need code of their own.

## Record again

`node record-belt-pickups.js <built clock-generator folder> <new folder> --belt <tier> --stack <1..4> --supply
<moving|backed>` with, per set: `--cells full --ticks 3000` (matrix); `--at entrance|exit` (underground);
`--lanes 1|2` (one lane); `--window 2,6` or `--window 3,6` (window); `--warmup 400` to `407 --ticks 400` (start phase);
`--feed-every <N>` (sparse). The smaller sets take a cells file: the normal and the legendary inserter of each kind
at the hand that all the research gives. The recorder here is the one that made the recordings but for the place it
reads `.env` from; it was not run again after that change. Then `python3 -I cut-fixture.py <recordings> .` (`--check`
counts only; `--set <name>` cuts one set and needs only its recordings; `--self-test` runs the hand-made checks of the
departure marker). The cutter stops before it writes
anything when the files sum to more than 26,214,400 bytes (25 MiB); they sum to 600,848.
