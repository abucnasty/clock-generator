# Belt pickup by every inserter kind: game recordings

Factorio 2.1.24 (Space Age), recorder mod `clock-generator-recorder` 0.12.0, recorded headless on the harness save on
2026-12-09 and 2026-12-10; the sets straight one lane, underground both lanes and underground one lane, the start phases
beside an underground belt and with the item on one lane, and the recordings of two items with recorder 0.12.3 on 2026-12-24; the sets in line, the sets bends and straight end and the start phases in line and at a bend with
recorder 0.12.3 on 2026-12-25. 54,067 traces of one inserter that takes from a belt beside
it, in line with it or at a bend: iron plates into a chest, or [two items](#two-items-on-the-two-lanes) into a machine, emptied every tick. The replay (`tests/core/replays/belt-pickup-kinds*.test.ts`) runs each one on the core's tick. It builds
every key with no belt pickup refused (the part option `any_belt_pickup`), so a key that the simulator does not run yet
is still held against its recording; the table of the keys that run is `inserter-spec.ts` (`BELT_PICKUP_PLACES` and
`BELT_PICKUP_NOT_ADMITTED`). [recorded-sets.json](recorded-sets.json) describes the sets to the replay and to the cutter.

| Set | Folder | Traces | Samples kept | What varies |
|---|---|---|---|---|
| matrix | `matrix/` | 1,760 | 0 to 600 | 5 kinds, 5 qualities, hands (stack inserter 16, 15, 4; bulk 12, 10; the others 4, 1), 4 belt tiers, belt stacks 1 to 4, moving and under backpressure; the item on both lanes; a straight belt |
| underground | `underground/` | 40 | 0 to 600 | the pickup tile is an underground belt's entrance or exit; turbo, belt stack 4, normal and legendary of each kind |
| one lane | `one-lane/` | 40 | 0 to 600 | the item on the near lane only, or on the far lane only; turbo, belt stack 4 |
| straight one lane | `straight-one-lane/` | 3,520 | 0 to 600 | the item on the near lane only, or on the far lane only, of a straight belt; the kinds, qualities, hands, belt tiers, belt stacks and supplies of the matrix. It holds the keys of the set one lane too |
| underground both lanes | `underground-both-lanes/` | 3,520 | 0 to 600 | the pickup tile is an underground belt's entrance or exit, and the item is on both lanes; the kinds, qualities, hands, belt tiers, belt stacks and supplies of the matrix. It holds the keys of the set underground too |
| underground one lane | `underground-one-lane/` | 7,040 | 0 to 600 | the pickup tile is an underground belt's entrance or exit, and the item is on the near lane only, or on the far lane only; the kinds, qualities, hands, belt tiers, belt stacks and supplies of the matrix |
| two items | `two-items/` | 5,280 | 0 to 600 | an item of its own on each lane, and a machine that always takes both; a straight belt, and an underground belt's entrance and exit; the kinds, qualities, hands, belt tiers, belt stacks and supplies of the matrix |
| two items, one kept | `two-items-keep/` | 5,280 | 0 to 600 | the same, with a machine that takes no more of the near lane's item for 240 of every 480 ticks |
| in line, one item | `in-line-one-item/` | 13,200 | 0 to 600 | the inserter stands in front of an underground belt's entrance or exit, or behind an exit and reaches over its hood; the item is on both lanes, on the near lane only, or on the far lane only; the kinds, qualities, hands, belt tiers and belt stacks of the matrix; moving and under backpressure, in front of an exit under backpressure only |
| in line, two items | `in-line-two-items/` | 4,400 | 0 to 600 | the same places, with an item of its own on each lane and a machine that always takes both |
| in line, two items, one kept | `in-line-two-items-keep/` | 4,565 | 0 to 600 | the same, with a machine that takes no more of the near lane's item for 240 of every 480 ticks; with a mirrored game of each place |
| bends | `bends/` | 900 | 0 to 600 | the pickup tile is a right or a left bend, and the inserter stands opposite the way out (upstream), opposite the way in (open side) or in front of the last tile (terminal); the item is on both lanes, on line 1 only (near) or on line 2 only (far); the kinds and qualities with the hand of all the research; turbo, belt stack 4, moving and under backpressure, at a terminal bend under backpressure only; with a mirrored game of each bend |
| straight end | `straight-end/` | 150 | 0 to 600 | the inserter stands in front of the last tile of a straight belt; the item is on both lanes, on the near lane only, or on the far lane only, or each lane has an item of its own and the machine always takes both, or takes no more of the near lane's item for 240 of every 480 ticks; the kinds and qualities with the hand of all the research; turbo, belt stack 4, under backpressure; the last game also mirrored |
| window | `window/` | 12 | 0 to 600 | a circuit condition open 2 or 3 ticks in every 6; turbo under backpressure, belt stacks 1 and 4; legendary and normal bulk inserter, legendary stack inserter |
| start phase | `start-phase/` | 4,240 | 0 to the first delivery plus 10 | the inserter let go at each of eight following ticks; moving belts, belt stack 4: a straight belt of each of the four tiers with the item on both lanes, and a turbo belt with the item on one lane and with two items, straight, entrance and exit, and with the item on both lanes, entrance and exit; and in front of an entrance and over the hood of an exit, each with the item on both lanes, on one lane and with two items; and at an upstream and an open-side bend, with the item on both lanes and on one lane |
| sparse | `sparse/` | 120 | 0 to 3,000 | one stack on each lane every 20 to 60 ticks (a lane that is not saturated); moving turbo belt, belt stacks 1 and 4 |

20 keys of `BELT_PICKUP_NOT_ADMITTED` are of the set underground one lane: the basic inserter that takes from the
far lane. 19 are of the normal quality: 11 at the entrance, on transport and express belts, and 8 at the exit, on fast and
express belts. In each of these the first difference is a delivery: the game has made it on a tick on which the
simulator still holds the hand. The last one is of the epic quality, at the exit of a fast belt under backpressure with single items and
a hand of 4: at sample 10 the game's hand holds 3 and the simulator's 2. The everyday tests replay 440 traces of this set,
its turbo belts with stacks of 4.

10 keys of the list are of the set straight one lane: the basic inserter of normal quality that takes from the far lane.
On a moving transport belt they are the hand of 1 with every belt stack and the hand of 4 with stacks of 4; with the hand of 4 they are also
a moving fast belt with single items, a moving express belt with stacks of 1 to 3, and an express belt under
backpressure with single items. In each of them the simulator still holds the hand when the game has made the delivery.

One key is of the set underground both lanes: the basic inserter of normal quality with a hand of 4 at the exit of a moving
transport belt with single items. At sample 27 the game's hand holds 3 and the simulator's 2. The everyday tests replay 220 traces of each of these two sets, turbo belts with stacks of 4.

103 keys are of the sets in line: 7 in front of an entrance and 96 over the hood of an exit. None is in front of an exit. In front of
an entrance they have single items on both lanes: on a transport belt the epic basic inserter with a hand of 4 (moving), and the uncommon
bulk inserter and stack inserter with hands of 10, 12, 15 and 16 (backpressure); on a moving fast belt the normal fast inserter and the
epic long-handed one with a hand of 4. Over the hood every one is on a moving belt: 28 with the item on both lanes, 14 on
the near lane, 14 on the far lane and 40 of two items. Most are the rare and the epic basic and long-handed inserters with a hand of 4 on a fast
belt with stacks of 1 to 3. In most of them the simulator's hand takes a stack that the game's hand does not get.
The keys of two items that differ only in their recording with one item kept differ about sample 241, where the item is
no longer kept. The mirrored games differ in the same samples as the others. The everyday tests replay 825, 275 and 440 traces of
the three sets, turbo belts with stacks of 4.

42 keys are of the set bends. The outer lane is the longer one: line 1 of a right bend, line 2 of a left one. In each of these keys the held
count is the first that differs.

| Pickup | Lanes | Inserters |
|---|---|---|
| upstream, moving | outer, both | the uncommon basic, bulk and stack inserter |
| upstream, backpressure | outer, both | the rare basic inserter |
| open side, moving | outer, both | the normal basic, epic fast, and uncommon and rare stack inserter |
| open side, moving | inner | the normal basic, uncommon and epic long-handed, rare bulk and rare stack inserter |

10 of them differ only at some of the shifted starts. At a terminal bend every recording matches, and so does every one of the legendary stack
inserter. A left bend gives the same traces as a right one with the lanes swapped, and a mirrored inserter the same as one that is not
mirrored. The everyday tests replay the whole set.

No key is of the set straight end: every one of its 150 traces matches, and the everyday tests replay them all.

The legendary stack inserter is never refused. It has a mismatch in 2 traces, both of the matrix: hands of 15 and 16 on a
straight fast belt under backpressure, with stacks of 2 on both lanes. They stand in `BELT_PICKUP_KNOWN_MISMATCHES`.

The 50 games of the sets in line on a transport belt with stacks of 2 and on an express belt with stacks of 3 were recorded on another
machine than the other games, with the same recorder and game.

The other 41 keys of the list are of two items beside the belt. In the set two items no hand takes the far lane's item; in the set with
one item kept every inserter does. A key of two items is admitted only when both of its recordings match and the recording
of the same pickup with one item on the far lane matches too. 30 keys, all of the basic inserter, are refused because that
last one differs; 27 of them also differ in their own recording with one item kept. 11 differ only there: the basic
inserter of normal quality with a hand of 1 on a moving express belt with every belt stack; the one of uncommon quality with
a hand of 4 at the exit of a moving fast belt with stacks of 2 and 3; and at the exit of a moving belt the rare long-handed
inserter with a hand of 1 (transport belt, every belt stack) and the uncommon one with a hand of 4 (turbo belt, stacks
of 4). The everyday tests replay 330 traces of each of the two sets, turbo belts with stacks of 4.

**Complete traces.** A trace of 600 ticks holds at least five deliveries. It needs fewer where full lanes bring less than
five hands: one lane of single items on a transport belt brings 75 items, so a stack inserter with a hand of 16 or 15
needs four. 224 traces have four. 108 are of the sets in line. Beside the belt with one item, on a straight belt they are 20: hand 16 in every quality on either lane, moving
and under backpressure. At the entrance they are 22: hand 16 in every quality on either lane, and the normal quality with hand 15 on the far
lane, each moving and under backpressure. At the exit they are 23: the same, and the normal quality with hand 15 on the near lane, moving. With
two items they are 51: a hand takes one lane's. Six traces of the set bends have one delivery: the normal basic inserter that takes
from the outer lane of a moving bend at its open side catches one stack and no more.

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

A bend and the last tile of a straight belt also have limits outside the tables (`bendProblem` and `frontEndPickupProblem`, and in
the core `bend_refusal` and `assert_front_end_pickups`). For a place with the lane use `two-items` the
recordings of the same place with one item on the far lane decide too (`farLaneAloneDiffers`).

## Two items on the two lanes

`--lanes two-items` puts steel plates on lane 1 and iron gear wheels on lane 2. The inserter stands south of an eastbound
belt, so lane 2 is the near one. The sink is an assembling machine 1 set to engine units: it takes both items and never
crafts, because no pipes come. There are two kinds of recording:

| Kind | Options | What the script does |
|---|---|---|
| A sink that always takes both | `--lanes two-items` | It empties the machine every tick |
| A sink that stops taking one item for a time | `--lanes two-items --keep 2,240,480` | It leaves lane 2's item in the machine in the first 240 of every 480 ticks after the release. The machine takes that item up to its insertion limit (2), then no more until the 240 ticks are over |

The item to keep is the one the inserter takes first, otherwise the recording shows no change to the other lane. In six
trial games (turbo belts, stacks of 4, both lanes full, moving and under backpressure, the 55 inserters of the matrix each) that was
always the near lane's, lane 2. With `--keep 2,240,480` every inserter changed to the far lane and came back. With
`--keep 1,240,480`, or no kept item, every hand took the near lane's item. The two games with `--keep 1,240,480` are not
committed. A slow inserter needs a kept time of several swings.

A trace names the item of each lane once (`items`), and for every sample the lane whose item the hand holds (`in_hand`).
With them come the machine and its recipe (`sink`), what the machine holds before the script empties it (`in_sink`) and
whether an item was kept (`kept`). The key's lane use is `two-items`. A trace of one item has none of these fields. The
cutter checks that a hand's item came off its own lane and that the machine holds what the hands brought. The replay
builds the same machine, writes to it what the script wrote, and also compares the item in the hand and the machine's
contents. `belt-pickup-two-items.test.ts` tests this form with recordings made by hand from the simulator.

A game with one item gets the same script as before, byte for byte.

## Other places to record

The folder `new/`
holds one game for each kind of place, 7 games with 385 traces in 86,005 bytes: in front of an entrance (mirrored), in front of
an exit, over the hood (mirrored), in front of a straight belt's last tile (mirrored), and a bend with an upstream, an open-side
and a terminal pickup. The everyday tests replay them (`belt-pickup-kinds-new.test.ts`). 373 traces match. The test names the
other 12 and the first sample that differs in each: six of the upstream bend and six of the open-side bend.

`--at` takes the generator's name of the place:

| `--at` | Where the inserter stands | `--supply` |
|---|---|---|
| `front-entrance` | In front of an underground entrance, on the far side of its hood | `moving` or `backed` |
| `front-exit` | In front of an underground exit where the belt ends | `backed` |
| `over-hood-exit` | Behind an underground exit, and it reaches over the hood | `moving` or `backed` |
| `front-straight-end` | In front of the last tile of a straight belt | `backed` |
| `bend-right-upstream`, `bend-left-upstream` | Opposite the side where the bend's belt goes out | `moving` or `backed` |
| `bend-right-open-side`, `bend-left-open-side` | Opposite the side where the bend's belt comes in | `moving` or `backed` |
| `bend-right-terminal`, `bend-left-terminal` | In front of a bend where the belt ends | `backed` |

One game for each kind of place:

```
--at front-entrance --belt turbo --stack 4 --supply moving --lanes both
--at front-straight-end --belt turbo --stack 4 --supply backed --lanes both --mirror yes
--at bend-left-terminal --belt turbo --stack 4 --supply backed --lanes both
```

- **Mirrored inserters.** `--mirror yes` mirrors every inserter of the game. The cut trace then has `mirrored: true` in its
  settings.
- **Distance.** The long-handed inserter stands two tiles from the pickup tile, every other inserter one tile.
- **Preferred lane.** In line with the belt it is lane 1, for a mirrored inserter lane 2. At a bend the generator's
  configuration always names lane 1, so `near` is lane 1 there. The game does not always start with that lane: in trial
  games of ten inserters under backpressure every hand took the longer lane at an upstream or open-side pickup and the
  shorter one where the belt ends. Mirrored inserters gave the same traces at a bend, and so did a bend turned by a
  quarter. A left bend gave the traces of the right one with the lanes swapped.
- **Size.** A game of the matrix's 55 inserters (`--cells full --ticks 620`, turbo belt, stacks of 4) takes 10 to 16 kB when
  it is packed alone.
- **Over the hood.** The watched line stops at the tunnel, because the feed puts its stacks on the entrance itself.
- **Replay.** The replay of a folder builds each of these places for every inserter, also where the generator refuses it.
  It names the lines of a bend, and it sets the supply of a straight belt's last tile to kept fed.

## Record again

`node record-belt-pickups.js <built clock-generator folder> <new folder> --belt <tier> --stack <1..4> --supply
<moving|backed>` with, per set: `--cells full --ticks 3000` (matrix); `--at entrance|exit` (underground);
`--cells full --at entrance|exit --lanes 1|2 --ticks 620` (underground one lane);
`--cells full --at front-entrance|front-exit|over-hood-exit --lanes both|1|2|two-items --ticks 620`, and with `--keep 1,240,480` or, mirrored, `--mirror yes --keep 2,240,480` (in line);
`--at front-straight-end --lanes both|1|2|two-items --ticks 620`, and with `--lanes two-items --keep 1,240,480` or, mirrored, `--mirror yes --keep 2,240,480` (straight end);
`--at bend-right-upstream`, and the other bends, `--lanes both|1|2 --ticks 620`, and with `--mirror yes` (bends);
`--lanes 1|2` (one lane); `--cells full --lanes 1|2 --ticks 620` (straight one lane); `--cells full --at entrance|exit --ticks 620` (underground both lanes); `--window 2,6` or `--window 3,6` (window); `--warmup 400` to `407 --ticks 400` (start phase; with the item on one lane also `--lanes 1|2`, with two items `--lanes two-items`, beside an underground belt `--at entrance|exit`, in line with one `--at front-entrance|over-hood-exit`, at a bend `--at` with the bend);
`--cells full --lanes two-items --ticks 620`, beside an underground belt with `--at entrance|exit` (two items), and with
`--keep 2,240,480` (two items, one kept); `--feed-every <N>` (sparse). The smaller sets take a cells file: the normal and the legendary inserter of each kind
at the hand that all the research gives. The sets bends and straight end and the start phases at a bend take one with every quality of each kind at that hand. The recorder has got more options since it made the recordings. Run again for
the matrix's `turbo-s4-moving-lboth`, it gave the same 55 traces. Then `python3 -I cut-fixture.py <recordings> .`
(`--check` counts only; `--set <name>` cuts one set and needs only its recordings; `--games` cuts the games of a folder
that belong to no set yet, for the replay of a folder; `--self-test` runs the hand-made checks of the departure marker).
The cutter stops before it writes anything when the files sum to more than 26,214,400 bytes (25 MiB); they sum to
14,212,923.
