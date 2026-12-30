# Simulator goals

This page was split out of GOALS.md on 2026-10-15; GOALS.md holds the goals.

## Simulator Goals

This project actively runs a simulation of the machines, inserters and mining drills that are in the configuration file. It simulates all their crafts and transfers every tick. Infinity chests and input belts are endless supplies. Fluid setpoints count fixed recipe payouts at craft completion. Without `fluid_topology`, the simulator assumes that fluid can always leave the machine. With it, the simulator counts the fluid (`clock-generator-core/crates/core/src/fluid/`). Moving belt pickups time reachable stacks each tick by the rule below. Omitted pickup length defaults to one tile; ordinary backed-up supply retains finite stock and refills gaps at belt speed. The simulator models each entity's game statuses and is checked against recordings and provides state transition logs in debug mode to provide insights into what each entity is doing and a description for why it wanted to transition to a different state. Any deviation from the game is measured by running "scaffold" tests. These tests are driven by having a "scaffold" blueprint paired with a configuration file. Any scaffold can be tested directly in factorio. The `clock-generator-recorder` can help record and run this scaffold and provide per tick entity statistics to compare against the simulator. This is a verification process that the simulator backing the algorithm is doing the right thing. A scaffold test checks both goals against the game: that every period moves exactly the expected output, and that the simulator counts the wakeups the game shows. It also lays the simulator against the game entity by entity: a run of the same clock in the simulator has to move what the game moved through every inserter and finish what it finished in every machine. For that the simulator writes its run in the format of the recorder, so that one set of functions reads both (`clock-generator/src/verification/compare-recordings.ts`); `npm run verify` makes the same comparison for any recording.

### Scope of the mechanics evidence

The [mechanics experiments](../tests/game/mechanics/README.md) keep each observation beside its scenario and limits. The [activation-order replay](../tests/game/mechanics/activation-order/README.md) supplies observed notifications and wake/sleep outcomes; it does not derive the factory behavior that caused them. The [busy-input](../tests/game/mechanics/busy-input/README.md), [source-pickup](../tests/game/mechanics/source-search/README.md) and [circuit/carried-hand](../tests/game/mechanics/circuit-evaluation/README.md) records distinguish selected game actions from observation-induced checks. Their bounded counts do not establish production rates or prices. The simulator's dispatch, the update list (`clock-generator-core/crates/core/src/world/update.rs`), follows these observations.

### The status of an inserter

The status the game shows for an inserter is decided by its sink before the inserter itself, and not by what the inserter carries. It is defined in `clock-generator-core/crates/core/src/world/inserter.rs` (`shown_state`) and was derived from recordings of five scaffolds in Factorio 2.1.21.

- An inserter that is switched off by its circuit condition shows as disabled from that tick on, even while it finishes the swing and the drop it had already started. A window of 4 ticks shows as 4 ticks that are not disabled.
- The status is a tick ahead of what the inserter does. It takes nothing in the first tick it shows as enabled, and it can still take in the first tick it shows as disabled, never after that. So an inserter acts in as many ticks as its window has, the first one included, and the simulator enables it for exactly those.
- With an empty hand, it is waiting for space in the destination whenever the sink takes nothing from anyone: the output of the machine is at its output block, or every ingredient is at its insertion limit, and its fuel is at its limit too. A full steel chest shows the same. This is shown even while the arm is still swinging back.
- With an empty hand and a sink that still takes something, it is working while it swings back, and waiting for source items once there is nothing for it to take. This is also what it shows when the sink is full of the one item this inserter brings, and at a full car, wagon or rocket silo ([Waiting at a container](#waiting-at-a-container)).
- With a hand it is still filling, it is waiting for more items between pickups.
- A full hand is working, until it cannot be dropped in one go. A hand goes onto a belt one stack at a time and shows as waiting for space in the destination in between.

### What an inserter takes off a belt first

With an empty hand, prefer the configured pickup lane's item when the destination can accept it. Beside a belt,
this is the nearest lane. Centered downstream of an underground entrance or exit and facing back into it,
mirroring selects lane 2 when mirrored and lane 1 otherwise. Once a hand contains an item, continue collecting
that item until the hand is full or the destination stops accepting it. Explicit filters restrict which items may
be collected; they do not override a supplied `near_lane`. Without `near_lane`, most pickups try
lane 1 first. The legendary stack inserter tries the items it accepts in order. With an allowlist, this is the order of
the filters; else it is the order of what its sink takes. A blacklist gives no order. Into a rocket silo, the order is
that of the belt's lanes, after filtering.

### Picking up from moving belts and underground endpoints

The [consolidated experiment record](belt-pickup/experiments.md) documents the measurements, rejected
hypotheses and generated-clock checks behind these scoped rules.

**Take one reachable stack per tick: preferred lane first, then the other lane if the preferred lane has none of the item being collected. Leave a hole and keep the remaining stacks moving at belt speed.**

- Saturated lanes have stacks a quarter tile apart. Take the upstream-most reachable stack on the selected lane,
  capped by that lane's stack size and the remaining hand capacity. There is at most one stack total per tick.
- A straight belt exposes **one tile per lane**. Either underground entrance or exit exposes **half a tile per lane**.
  The model assigns no fixed lane-switch delay; an underground has less pickup space, rather than a fixed tick
  penalty. Collection also checks the calibrated arm-extension reach below.
- Lane phases, holes and partially taken stacks persist between hands, across closed windows and when inserter
  controls change. Each lane keeps its own remaining stacks.
- On **backed-up supply**, items stop between pickups and the belt refills gaps. A stack is available each
  pickup tick in the measured turbo first hands, but slower belts can exhaust reachable stock. Ordinary through
  supply uses a bounded queue: stop the head at the endpoint, retain quarter-tile spacing, and refill gaps at belt
  speed. Holes and partial stacks persist across hands; geometry still limits reach. Capture does not infer supply motion from a snapshot.

For example, four grabs from one moving turbo lane can occur at `0,1,2,3` on a straight belt and `0,1,2,4` or
`0,1,3,5` underground, depending on phase. With the same item in four-item stacks on both saturated lanes, the
measured 16-item hands filled at `0,1,2,3` on all three geometries: the far lane supplies a grab when needed.
These are offsets from the first grab, not an arm-arrival or wakeup timing rule.

`source.pickup_length` describes physical reach: **1** tile for a straight belt (the default when omitted), or
**0.5** for either underground endpoint. This default applies both when parsing a config and when constructing
entities from a direct engine input. There is no legacy calculation selected by omitting geometry.
The UI defaults to a straight side pickup. Underground inputs require a specific `source.pickup_layout`: side
entrance/exit, front entrance/exit, or over the exit hood. Layout supplies omitted length; conflicting length is
rejected. The blueprint import writes layout with model format 2; older underground captures require a new paste. See the
[capture guide](belt-pickup/capture.md#physical-layout).

Supply comes from the lane ends ([Lane ends](belt-pickup/lane-ends.md)). A lane that states no end has the end of its role: an
input lane is a dead end.
The simulator retains the pickup length in both cases. Moving supply models reachable stacks, holes and partial
stacks; ordinary supply with backpressure additionally stops and compresses stacks at its closed endpoint.
Saved results retain their run's assumptions. Older manual underground configs must choose a layout;
physical approach cannot be recovered from half-tile reach alone.

The [lane model](../../clock-generator-core/crates/core/src/world/belts/mod.rs) (`Stock::Moving`) stores only holes and partial stacks in an otherwise evenly spaced
supply. The [belt's pickup port](../../clock-generator-core/crates/core/src/world/inserter.rs) (`take_from_belt`) chooses the physical lane. No whole-belt
simulation or extra search dimension is involved.

Calibration: Factorio 2.1.21, legendary stack inserters, four-item belt stacks, all four belt speeds (#245), and pickups
from both sides of an eastward belt. These captures use 16-item hands on four-item belt stacks, and hands of 8 and 12 in a
few checks. Later recordings cover belt stacks of 1 to 4 for every electric inserter ([what is supported](game-data-and-scope.md#pickups-from-a-belt)). Same-item probes checked 5,268 uninterrupted hands across 78 captures,
including hand sizes 8/12/16, interrupted windows and staggered turbo lanes; subsequent grabs and lane contents
matched when seeded with the observed first grab, remaining stacks and phases. Game regressions compare actual
simulator grabs and default-clock throughput/recovery on the [same-item fixtures](../tests/game/mechanics/belt-pickup/fixtures/same-item),
and retain the [different-item electromagnetic checks](../tests/game/mechanics/belt-pickup/fixtures/different-items).
Regressions with backed-up turbo belts isolate each ingredient and check the default clock's throughput and recovery on all
three electromagnetic scaffolds. Detailed measurements and reproduction commands live with those fixtures.

One [front-facing underground exit case](../tests/game/mechanics/belt-pickup/fixtures/front-underground-exit/README.md)
also matches the existing simulator: a mirrored inserter north of a northbound exit selects lane 2 supercapacitors
and fills its first backed-up hand at offsets `0,1,2,3`. The config explicitly supplies `near_lane: 2` and
`pickup_length: 0.5`; neither lane is physically nearer. Sidecar 0.10.0 captures this front-exit preference from
inserter mirroring and exports half-tile reach. Sidecar 0.11.0 also captures an inserter upstream of an exit and facing with belt travel as
`pickup_layout: "over-hood-exit"`, with half-tile reach and lane 1 unmirrored / lane 2 mirrored.
Other unsupported inline pickups remain unclassified. Swapping the lane
ingredients changes the selected item to accumulators while retaining lane 2 and
the same grab offsets, supporting lane preference over fixed recipe order for this orientation. Flipping only
the inserter with those swapped ingredients selects lane 1 supercapacitors, again at `0,1,2,3`; the simulator matches
with explicit `near_lane: 1`. A front exit cannot carry moving supply: its input stands on the exit's output tile.
Other cardinal orientations remain unverified.

An [inline underground entrance case](../tests/game/mechanics/belt-pickup/fixtures/front-underground-entrance/README.md)
checks an unmirrored inserter east of an eastbound entrance. It selects lane 1 accumulators with both moving and
backed-up supply. Its first hand fills at `0,1,2,4` moving and `0,1,2,3` backed up, consistent with half-tile reach
and the separate supply rules above. The moving comparison allows the two turbo stream phases rather than
inferring an initial phase from the blueprint. Flipping only the inserter's mirroring changes selection to lane 2
supercapacitors under both supply conditions, retaining those grab offsets. Sidecar 0.11.0 exports `near_lane: 1`
unmirrored or `near_lane: 2` mirrored, plus half-tile reach, without warnings in all four game cases. Capture
keeps supply motion separate from geometry. Classifier rotation checks cover all cardinal directions; actual
entrance grabs in other orientations and repeated hands remain unmeasured here; the backfill below adds ingredient swaps and speed/phase controls.

The entrance's [same-item moving case](../tests/game/mechanics/belt-pickup/fixtures/front-underground-entrance/README.md#same-item-on-both-moving-lanes)
also follows the existing fallback rule in both mirroring states. With accumulators on both lanes, the preferred
lane supplies three grabs and the other supplies the fourth: `1,1,1,2` unmirrored or `2,2,2,1` mirrored. Both fill
at `0,1,2,3` instead of the different-item controls' `0,1,2,4`. The position replay matches both lanes after
seeding the observed first grab; the simulator supports each measured hand and lane sequence for one turbo phase.
These first-hand measurements do not calibrate absolute arrival or initial phase.
The [same-item backed-up controls](../tests/game/mechanics/belt-pickup/fixtures/front-underground-entrance/README.md#same-item-on-backed-up-lanes)
fill at the same offsets while keeping every grab on the preferred lane: `1,1,1,1` unmirrored or `2,2,2,2`
mirrored. The other lane stays stationary and untouched. The existing backed-up availability rule matches the
hand counts; half-tile geometry and lane preference remain separate from the supply setting.
The [same-item front-exit controls](../tests/game/mechanics/belt-pickup/fixtures/front-underground-exit/README.md#same-item-on-both-lanes)
also fill at `0,1,2,3` entirely from lane 1 unmirrored or lane 2 mirrored, leaving the other lane untouched.
The front inserter blocks the lane past it, so the lane has backpressure in these measurements.

The [four-speed backfill](belt-pickup/experiments.md#belt-speed-coverage) now measures side pickups,
front-entrance moving/backed-up controls and front-exit backed-up controls at turbo, express, fast and normal
speeds. Normal moving front-entrance controls use a paired compact destination to respect underground range.
The historical timing examples above describe turbo fixtures.

The production [backpressure queue](../../clock-generator-core/crates/core/src/world/belts/mod.rs) (`Stock::Backpressure`) matches held quantities and exposed stock
in all 48 ordinary backed-up captures, including both physical near sides, after a single full-stock seed.
That comparison is given the game's arm arrival and drop; run from placement with neither, the whole simulation
reproduces those captures too (see [Starting on supplied belts](#starting-on-supplied-belts)). The legendary stack inserter also retains
its radial collection reach between grabs. Advance it toward the selected stack by the prototype's extension
speed (0.25 tile per tick at legendary); collect when within one more extension step. The physical layout
places each stack relative to the pivot. Keep reach while a partial hand waits or controls change; discard its
history from repeat detection once the hand is empty/full, since the next hand initializes its own reach.

This matches all 198 side-pickup arrival phases and all 96 ordinary/reflected repeated-hand controls, including
the normal moving entrance's four delayed phases. Sixteen fresh controls check all eight normal entrance
phases from both physical near sides. This collection constraint is calibrated for through supply and
legendary stack inserters. At some places these inserters, and at every place the other ones, have an
[arm that turns and extends](#the-arm-that-turns-and-extends).
Collection replay alone does not establish generated-clock parity; absolute arrival from placement is the startup
contract below, for side and over-the-hood pickups (front pickups are measured from their first hand only).
Generated clocks are checked in the game separately: the ordinary side pickups, the over-the-hood exit and the
front entrance and exit each have native clock controls ([experiments](belt-pickup/experiments.md#generated-clocks-and-drops)).

### The arm that turns and extends

Every electric inserter but the legendary stack inserter has an arm that turns and extends, at every belt pickup
([turning_arm.rs](../../clock-generator-core/crates/core/src/world/belts/turning_arm.rs)). The legendary stack inserter
has it beside an underground exit, in front of an underground entrance, in front of the last tile of a straight belt and
at a bend. At the other places it keeps its calibrated arm. The calibrated arm also stays with the stack it goes for. All
recordings match, with either arm.

- In each update the arm turns and extends together, each at the speed of its prototype and quality. The game adds a
  millionth of a turn to each update's turn. This saves a slow arm an update now and then: the normal basic inserter needs
  more than 30 updates for half a turn.
- It goes straight to the stack furthest upstream in reach on the preferred lane, or on the other lane when the preferred
  lane has none. It stays with this stack while the stack is in reach. When the stack is gone, a hand over the belt's tile
  stands still for that update and looks for the next stack in the one after. A hand beside the tile looks for it at once.
- It takes the stack when both movements have less than one more step to go. Then it swings to its drop over the side on
  which it took the stack. It is at its drop by the same rule. The game counts the angle in whole parts of a turn, 2^32 to a
  turn, and cuts off the rest.
- A hand that is not full leaves 21 updates after its last stack, but not while it goes for another one. A stack inserter
  waits for a full hand instead. A control that closes sends the hand of the other inserters away earlier.
- A slow or long arm that turns and extends at full speed in one update can need more energy than its buffer holds. Then it
  moves less. The buffer holds 16/15 of what the inserter uses in an update for a full move and for standing.

Where a stack lies from the inserter depends on the place, not on the kind of inserter. The distances are in 1/256 tile, for
an inserter one tile from its pickup position. The long-handed inserter stands two tiles away, so every stack lies one tile
further ahead.

| Place | To the side | Ahead |
|---|---|---|
| Beside a belt | Along the belt | 196 on the near lane, 316 on the far lane |
| In front of an underground entrance | 60, each lane on its own side | 256 at the lane end, more upstream |
| In front of an underground exit, or of the last tile of a straight belt | 60, each lane on its own side | 128 at the lane end, more upstream |
| Over the hood of an exit | 60, each lane on its own side | 384 at the lane end, less upstream |
| At a bend | On the lane's arc | On the lane's arc, which has a radius of 188.16 (outer lane) or 67.84 (inner lane) |

The arc's middle is the corner that the belt turns about. The 295 positions of the outer lane share the quarter turn evenly,
and so do the 106 of the inner lane. The game cuts off a stack's distances from the corner to whole 1/256 tiles.

In line with the belt the preferred lane is lane 1, for a mirrored inserter lane 2. When a config names no near lane, the
legendary stack inserter first takes the first of its items, on whichever lane it is. At a bend that states its lines it is the
outer lane for an upstream or open-side pickup and the inner lane where the belt ends. This order holds from the first
search of a run on.

One recorded game for each kind of place [is replayed](../tests/game/mechanics/belt-pickup/fixtures/kinds/README.md#other-places-to-record).
In front of an underground belt, over the hood of an exit, at a bend and in front of the last tile of a straight belt, the
generator admits every electric inserter, since all recordings match. A bend and the last tile of a straight belt have
[limits of their own](#limits-of-the-belt-model).

### Limits of the belt model

Scope remains one controlled through supply. Pickups from a side-loaded tile, with one side stream or two
merging onto the pickup lane, are out of scope and refused, as are pickups from a splitter; see the
[experiment history](belt-pickup/experiments.md#side-loaded-pickups-and-merges). A belt fed through a splitter further
upstream is modelled as a plain belt, which is wrong when the splitter's other output takes items: moving supply arrives slower and backed-up refill can lag. Sparse supply, shared upstream
withdrawals, other orientations and arbitrary relative lane phases remain unverified.

The simulator supports recorded upstream, open-side and terminal pickups from left and right turbo bends, with every
electric inserter in every quality. The inserter must have the hand that all the research gives it, and the belt must have
stacks of 4. Both lanes must carry the same item with the same lane end if the inserter takes from both. An item that stacks to
less than the hand is refused, but not for the legendary stack inserter. The unmirrored legendary stack inserter opposite the
outflow of a right bend needs the turbo belt only. The generator refuses other bends. It would also refuse a pickup
whose [recordings](../tests/game/mechanics/belt-pickup/fixtures/kinds/README.md) differ from the simulator, but there is none. Model version 4 records
which physical lines the configured lanes use. See [pickup capture](belt-pickup/capture.md#physical-layout).

In front of the last tile of a straight belt the simulator supports every electric inserter in every quality, with one item or
two. The belt must be a turbo belt with stacks of 4. Both lanes must have a dead end and stay fed. The inserter must
have the hand that all the research gives it. An item that stacks to less than the hand is refused, but not for the legendary stack
inserter. This place is chosen by hand: the blueprint import does not recognize it.

At a moving bend a run starts with the stacks where they stand in the recordings of a bend after a straight belt: 7/256
tile before the exit of the bend on the outer line and 10/256 tile on the inner line. A turbo belt moves 32/256
tile a tick, so a stack keeps this remainder as long as the belt moves. No bend of a normal, fast or express belt was
recorded, and the generator refuses a pickup there. At every other pickup a moving lane starts at 0. A lane phase of a
trial counts from the start of its lane.

A trial does not know what is upstream of the bend. After a side load, a second bend or a queue before the pickup, the
stacks can stand elsewhere: in the recordings of one build at 22/256 and 25/256 tile. There a clock near the most that
the inserter can take can still deliver less in the game than the generator says.

A moving front exit cannot be built: the inserter on the exit's output tile blocks the belt. A config that says
moving supply gets a clock for moving belts there anyway; on the backed-up exit the game holds it, with recovery
at every tier ([generated clocks](belt-pickup/experiments.md#generated-clocks-and-drops)). Clocks are made only for the
belts the config names. At normal speed a backed-up belt refills a pickup slower than a stack a tick: the half tile of
an underground end holds three stacks in reach and the fourth comes 8 ticks later, so a hand takes 10 ticks. A window
read off the planning run is as long as the hand there took, which is shorter where that hand had started before the
window or had waited for its machine while the belt refilled; a hand that starts in it from another start is cut. So
on backed-up belts every belt-fed window lasts at least as long as a hand takes from the lanes at rest
(`backpressureHandTicks`, the same queue), where that is slower than a stack a tick (#456): the normal side underground
entrance and exit and the front exit get a stable clock for backed-up belts. Until 0.23.0 they got one planned with the
belts moving (recorded exact then); the new clocks hold in the game as well, exact in baseline and after every cut (#479).

### Starting on supplied belts

A run of a clock starts as the harness's staged start does, and the simulator predicts every hand from there: the
first one included, with no arm arrival, drop or later lane state taken from the game. Recorded in Factorio 2.1.21
(#273, [experiments](belt-pickup/experiments.md#startup-from-placement)).

- **Placement.** A cold start (`cold_start`, `runClockOnBuild` and `simulateClockOnly`) has every machine, buffer and
  hand empty, every bar at 0 and the supplies full; a recipe that makes its own ingredient gets
  `overrides.kick_start_items` once. The clock starts with the run, at its tick 0; there is no free run before it. Every
  inserter starts at rest with an empty hand over its pickup and goes through its phases (pickup, swing, drop, swing
  back) from the first tick.
- **The arm.** With the calibrated arm of the legendary stack inserter a new hand needs no travel to its first stack: its
  collection reach starts each hand at the first stack it collects, and moves at the prototype's extension speed between
  the grabs of one hand (above). An arm that turns and extends starts at its rest place and travels to its first stack.
- **A backed-up supply** is a full queue of full stacks, a quarter tile apart, at rest at the endpoint: the same at every
  start, so it has no phase.
- **A moving supply** has every slot of each pickup lane filled, moving at the tier's speed `u` (in 1/32 tile a tick:
  normal 1, fast 2, express 3, turbo 4). Its phase `p` (0-7, in 1/32 tile) puts the stacks at tick `t` at `p - u·t` mod 8,
  counted from the lane's own start: 0, but 7/256 or 10/256 tile at a [bend](#limits-of-the-belt-model).
  A trial starts at phase 0 unless an internal run option (`moving_pickup_phases`) names others; the lane-phase checks
  sample the rest. In the game the phase is wherever the stream stands when the clock starts.
- **The frame.** The simulator's tick `t` of a run is the clock's; its `held[i]` (after tick `i + 1`) is the
  recorder's sample `i + 4` of a staged start, and a lane at native phase `q` (read off the pickup tile at the
  placement tick) is at model phase `q - 4u` mod 8. Measured at all four tiers; status labels lead by a tick, so the
  frame is set by held counts, never by status edges. Probes that release an input by script at tick `g` see its first
  stack at `g + 2`.
- **The clock's start.** A clock of the game counts from 1 at its start, and a window decider is open for its window's
  clock values only, so for the first `CIRCUIT_LATENCY_TICKS` (2) ticks after the clock starts no window reaches an
  inserter. The simulator moves every window by that latency, so a window that ends in the period's last two positions,
  or a start inside a window, carries into ticks 0-1 of each period; at the clock's start those ticks stay dark
  (`ClockedEnableControl.reset`). A run starts its clocks as its warm-up starts (or the judged run, with no warm-up); a
  later step and a disturbance trial's continuation are no start. A fuel inserter's clock of its own is moved by no latency in
  the simulator and so leaves nothing dark. Recorded on 57 clocked cold starts: the 48 side-pickup cold starts of the
  generator's recommended clocks (four tiers, both near sides, straight belt and both underground ends, moving and backed
  up), and nine more started inside an input window, with the deciders or the inserters built in reverse, or the build
  moved, on side pickups and over the hood. In the 11 where the start matters the game follows the rule; the simulator
  holds what both clocked inserters held in every tick in 56 of 57 (in the other one later hand comes a tick early, a
  separate case: [experiments](belt-pickup/experiments.md#startup-from-placement)).

Not covered: a belt state a harness protocol leaves behind (the speed-coverage calibration's surplus stock is a
harness state, not a placement); front pickups, whose first hands are measured from the game's arrival; machine-level
start-up dips; inserters other than the legendary stack inserter; and convergence from other live states (one modelled
cold start, see [stability](stability.md)). Never checked tick for tick in the game: a subtick clock's first ticks and a
fuel inserter's own clock (see [experiments](belt-pickup/experiments.md#startup-from-placement)).

### Captured pickup provenance

[Pickup capture status](belt-pickup/capture.md) is saved on each imported source. Only an explicit supported model
with matching geometry and lane data can drive generation. Unsupported and legacy unclassified pickups
remain unverified after save/reload or version updates; paste the blueprint again when support is available.
Manual configurations keep the straight-belt default. A newer engine does not reinterpret an old unsupported
capture as a supported source.

**Side-loaded pickup tiles, merges and splitters are out of scope.** A config that names `source.pickup_supply`
or `source.pickup_merge` is refused, and so is a capture that the import marks unsupported with the reason
`side-loaded` or `splitter`. See the [experiment history](belt-pickup/experiments.md#side-loaded-pickups-and-merges).

### A stack inserter dropping onto a moving lane

A legendary stack inserter deposits one belt stack per successful tick. Output packets persist between hands,
so the empty-belt burst is available only when the receiving space permits it. With four-item stacks, an empty
tile gives deposit offsets `0,1,2,4` on turbo, `0,1,2,5` on express, `0,1,4,8` on fast, and `0,1,8,16` on normal.
A normal belt's next hand can instead use `0,8,16,24` because the previous hand still occupies the tile.

The simulator keeps a finite queue at each drop spot, in 1/256-tile units:

- Move packets downstream at belt speed (8/16/24/32 units per tick). Followers stop behind preceding packets at
  quarter-tile spacing (64 units); an already compressed gap reopens without moving a packet backwards.
- Try to place a new packet one movement step beyond the nominal drop spot, or a quarter tile behind the next
  packet at or past the spot when that is further back. The hand waits when a packet stands anywhere from that
  landing up to the spot, both included. How close a packet further behind stands does not count.
- An insertion may temporarily compress an upstream follower's gap. Keep that packet and let it wait for space.
- Retain packets between hands and control replacements. Forget them after they pass every drop spot's reach.

Inserters, mining drills and the feeders of a shared lane all drop by this rule. On the output belt a hand beside an
underground exit, or downstream of it, drops 1/256 tile inside the exit's half.

#### What stays different in a drop onto a belt

- The game holds neighbouring belt tiles as one line or as several. The rule above is the one for a single line. The
  simulator uses it for every drop but one: a drop from beside or from upstream onto an underground entrance with a
  longer tunnel (see the next point). Only close stacks on the output belt move as in split lines (see below).
  On a new belt the tiles are not joined yet. Later the game splits a lane again near a
  tile that takes drops or a side load. The recordings do not show what sets the tick in which the game joins or
  splits a lane.
- An underground entrance ends up apart from its tunnel when an inserter keeps dropping onto it from beside or from
  upstream and the tunnel has two tiles or more. A hand then drops at `0,1,3,5`, not at `0,1,2,4`. The output belt does
  the same where it knows the length of the tunnel: from an imported blueprint, or from `tunnel_tiles` in `drop_tile`.
  This split is recorded for tunnels of 2, 3, 4, 6, 8 and 9 tiles. For 5, 7 and 10 tiles the simulator assumes it. In
  the game the split came 71 to 577 ticks after the first drop. The simulator has it from the start.
- With a tunnel of one tile, the entrance ends up apart from it when a second inserter drops onto the same lane, on the
  second or third belt before the entrance (recorded from beside). The simulator does not have this: its hand at the
  entrance drops at `0,1,2,4`.
- Two stacks can stand closer than a quarter tile. On the output belt the simulator moves them apart as in the game, and
  a stack can go back for that. It does this only on lanes whose split places are known. Every other lane moves line by
  line, where no stack goes back, so it can hold one stack more than in the game.
- Close stacks at a splitter's input are not recorded. A lane that ends there moves line by line.
- When a loader takes the front stack, the next stack moves as before. The kept recordings do not show a close pair
  there.
- A hand that drops just before the place where its lane side-loads waits for a stack just behind its drop spot as long
  as the receiving belt has never held a stack. This is recorded. What the hand does when that belt has run empty again
  is not recorded. The simulator lets it wait there too. On a lane whose split places are not known the hand always
  waits for that stack.
- The split places are recorded on turbo belts only.

To share this queue between output inserters, give every sink on that belt a `drop`, for example
`{"lane": 1, "position": 12.5}`. Lane numbers follow the belt config's lane order; positions are tiles along the
path, increasing downstream from one common origin. Negative and fractional positions are allowed. Either all
output inserters on a belt specify geometry or none do. Without explicit geometry, each inserter uses an
independent local tile at position 0.5 and retains its own output stock; the config does not imply that these
unknown spots collide.

A drop from ahead of a straight belt's last tile can state its downstream edge with
`{"lane": 2, "position": 7.3, "front_end_position": 8}`. The field takes only turbo belts and a position
179 units of 1/256 tile before the edge. Round both positions to the nearest unit, with ties away from zero.
Drops that state the boundary of the same lane must agree on its position. The leading stack stops at the edge,
and following stacks queue behind it. The inserter keeps any items it cannot put down when the tile fills.
The [front drop replays](../tests/core/replays/belt-drop-timing.test.ts) cover turbo belts with the five electric
inserter kinds at normal and legendary quality.

If `output_lines` claims the same drop, its component falls back before planning. The run keeps the local
lane's queue and can install other eligible components.

The [drop calibration](../tests/game/mechanics/belt-drop/fixtures/turbo-stacks/README.md) covers all four speeds
and belt stack sizes 1–4, with a finite source and unchanged research. Portable native clips check every source
quantity, held quantity and receiving-tile position from a disabled start. Additional occupied-output controls
check the landing cutoff and compressed gaps. Stack size 3 uses full hands of 15 and leaves the final two items
waiting in the hand. `Belt.amountToDropAtTick` remains an empty-belt reference; runtime drops use actual space.
The existing turbo shared-lane regressions retain their 4-, 6-, 14- and 22-tick drop patterns.

Without that boundary, the local output rule assumes a freely draining downstream lane. A blocked lane is a belt that refuses the product
(a disturbance, see [stability](stability.md)): the output inserter holds its hand from the tick the belt stops
taking, where the game first fills the belt behind the drop (112 to 192 items on the 104 belt-output clock controls at
stack size 4; 9 to 156 on the blocked-output clocks at stack sizes 1–4, `tests/game/builds/blocked-output-clock-controls.json`).
That moves output between the blocked periods and the few after the release (the game is back at its output 0 to 5
periods after the release period, the simulator 1 to 6), not what follows: in all 120 recordings every period the
captures judge is the same in game and simulator, and a belt that fills to an infinite end 10 or 25 tiles past the drop
changes no verdict or selection in the blast or on those 16 clocks
([experiments](belt-pickup/experiments.md#generated-clocks-and-drops)). External incoming traffic still needs its own
modeled transport geometry. The blocked-output clock controls calibrate legendary stack inserters.
Other inserter kinds and qualities are uncalibrated for this blocked-lane rule.

### Drops of several copies onto one belt

A run of one copy does not see the hands of the other copies on the same stretch of belt, and an output inserter with no drop spot of
the config drops its hand on a tile of its own. The result says what the lane model above would do with all of them
(`src/config/drop-spacing.ts`). Output inserters that drop straight onto a belt from the same side, in the same row, are one line; copy `k`
of the unit stands `k` times `setpoint.copy_offset` from it (copies in rows of their own never meet). Seen from the moving belt a hand
that starts at tick `t` at place `p` lies at `(p - v t) mod L` with `v` the tiles the belt moves in a tick and `L = v P` the tiles it moves in
a period of `P` ticks, and takes a quarter tile for each stack of the hand: a hand of 16 at stack size 4 takes one tile. Hands whose
stretches do not overlap never wait for each other. For hands that overlap, a replay of `LaneTraffic` says whether one of them waits, and for how
many ticks: with a short overlap both can go down without a wait. Two hands land on each other when they overlap and one of them waits.
The [drop spacing test](../src/config/drop-spacing.test.ts) replays the same layouts independently of `LaneTraffic`.
It uses the rule recorded in the game to move the stacks one tick at a time until the lane repeats.
The wait is how many ticks later a hand drops its last stack than it would on its own.

On the grenade build (seven copies 12 tiles apart, a turbo belt that moves 14 tiles in 112 ticks) the 14 hands of a line
fit when the inserters of a line start together and land on each other when the two inserters of each copy start 56 ticks apart; in the game a
hand moved one tile off its place waited 6 ticks and the others did not wait. Places come from the exported positions and the side each
inserter takes from, the way the belt runs from Sidecar 0.14.0 (without it the check is made both ways and told only when they agree), and
the gap between copies from the repeated-unit conversion or from the user. A drop marked as side-loading onto another belt is left to the
merge, and the belt is taken to run straight past the inserters.

Where the config states its output belt (`output_belt`), the check reads the output inserters' drops from it, by their numbers in
its list. A copy whose output inserter side-loads is left to the merge, which the run of the copies moves on the output belt; the result
names such an inserter as not checked when its own copy's drop side-loads. Each drop the output belt states is a hand of its copy, once, on
the line of the other drops of its stretch and lane, at the tile it gives (measured along that lane): those lines are not
repeated by `copy_offset`, and the spacings of the copies are not listed for them. The inserters still need a position and a facing.
A partial copy (copies with a fraction) drops the hands of the inserters it holds in the shared-lane model, as the run of the copies has
it (`sharedLaneRunsOf`); where the model lays out more than one partial copy, a line fits only when it fits with each, and where it lays
out none, a line with hands of the partial copy is not checked, and the result names its inserters as not checked.

The result says the simulator does not count a wait only where its run does not put the hands on one lane. A hand with a drop spot of
the config (`sink.drop`) shares its lane with the other such hands of its copy, and each copy has belts of its own, so the run counts
the waits between the hands of one copy and not those between copies. A hand without one drops on a tile of its own. The run of the
copies puts the drops that `output_belt` states on the output belt, so it counts their waits, but that run is made only for a clock that
holds on one copy, only on turbo belts with stacks of 4, and for a partial copy only where the copies share a lane. The result says the simulator counts the wait of those drops only
for a clock whose run of the copies was made and ran the output belt; for any other clock it says the simulator did not run the copies on
the output belt, so the rate and stability shown for it were worked out without the waits between copies. A line of the drops `output_belt` states is judged stretch by stretch on its lane, and the result says
that items from stretches upstream are not counted.

The result also lists the spacings of the copies (from the width of a copy for one loop of the tiles the belt moves in a period, and the same list at any of these plus a loop; where no spacing can fit, because the hands of a lane outnumber those tiles, it says so instead) and the distances between a copy's two inserters at which the hands fit, and the editor says it before Generate for the time one output hand takes at the setpoint (`src/crafting/explain/drop-room-note.ts`). The idea, the arithmetic of pitches and offsets and the evidence are in [drop spacing](../tests/game/mechanics/drop-spacing/README.md).

### Copies that take from one lane

A clock is made on one copy of the build. Where the copies take from the same lane (a lane's `sharing`, default
`shared`), each clock that holds is run once more with every copy built, each with its own machines, chests,
drills and inserters on the clock of the config's own (`src/crafting/shared-lanes/shared-lane-model.ts`). So is a lane that two or
more inserters of a build of one copy take from: it runs with all of them on it, each where its position puts it. Where
one of them has no position, the distance between them is not known: the lane does not run with them together, and its
row gives the code `taker_spacing_unknown`. The copies stand in a row,
`setpoint.copy_offset` apart along each lane they share. Without it, a copy's length comes from its positions. Without
positions, its length is the longer side of its widest machine or drill. The result says the spacing it assumed. Each
shared lane runs tick by tick with every copy's takers on it (`clock-generator-core/crates/core/src/world/belts/shared_lane.rs`): stacks come on at the
lane's `supply_rate`, move at the belt's speed and leave at its end (`lane_end`: a dead end holds them, an infinite
end takes them at the lane's capacity; an unknown end is run both ways). A
partial copy holds its share of each shared lane's takers, rounded up for each, the ones furthest upstream, with what their
machines need. The belt of a lane flows in one direction (`flow_direction`). Without it, the check runs
the items in each direction along the copies. The verdict has two checks (`src/crafting/shared-lanes/shared-lane-verdict.ts`). First,
a taker that puts down fewer of the lane's items over the whole periods of the second half of the run than in a
run of one copy alone is short. Second, a shortfall makes the clock unstable only where a machine or an output inserter
of a copy is behind its target over the same periods; a machine of a partial copy is held to its share of a full
copy's target. Where nothing is behind, the shortfall is stock that moved between the two runs, and the clock holds
([stability](stability.md#copies-that-share-a-lane)).

A shared lane starts where its items come on: the lane's `supply_tiles` before the middle of copy 1's pickup tile, from
the middle of the first tile where the items come onto the lane (the most upstream feeder). The lane starts full, so the
stock on the belt before copy 1 is on it, and a supply stop stops the items there, as stopped feeders do in the game. A
lane that states no `supply_tiles` starts 1 tile before copy 1's pickup. On the nine copies of automation science 240
(`supply_tiles` 11), a run from the game's state at a copper stop follows every copy of the game for 166 ticks; from 1
tile, copy 1 parts after 38 (#737).

Where the config states a lane's feeders, they are its entry in place of the flow at `supply_rate`. A feeder is outside
supply (an inserter from a chest nothing drops into, onto the belt) with a `drop` spot on the lane. The most upstream
one stands at the lane's start, the others downstream of it by their drop positions, once for the row. Each feeder puts
its hand down in drops, at most one a tick, wherever there is room. A stack inserter drops a stack of the lane's stack
size, every other kind one item, and the last drop is what is left in the hand. The hand is the one the inserter has
elsewhere: no more than the item stacks to, and for a stack inserter whole belt stacks where it holds at least one. A
drop lands one belt step past the middle of the feeder's tile, or a quarter tile behind the next stack at
or past that middle, and not where a stack stands anywhere from there up to the middle (a stack further upstream does not hold it back). With an empty hand the arm turns back, picks up and turns out again (its prototype's
and quality's turn). A dead-ended lane starts as its feeders fill it from empty, and a supply stop stands them, hand and
arm. On the nine copies of automation science 240 with the scaffold's four feeders stated, the run equals the game's
lane, feeders and takers on every tick from the start of the clock to the copper stop (7,473 ticks), and a run from the
game's state at the stop follows every copy through the stop and the restart for 2,829 ticks (#737). The generation
clocks the config without its outside supply. It keeps the feeders for the checks of each clock on the shared lanes. An
inserter with enable windows of its own (`enable_control` `CLOCKED`) is part of the build and no feeder: a lane it drops
onto takes its items as the flow at `supply_rate`, and what it drops there adds nothing to the lane.

A shared lane of `lane_end` `dead_end` that states its `underground_entrances` (the middle of each entrance with an exit after
it, in tiles from the middle of copy 1's pickup tile, upstream negative) runs as the game's lines: the game cuts a lane at
each such entrance and moves only the lines on its list, in the order they went on it, before the inserters take. So a
stack at an entrance can wait one tick where one line would move it (`clock-generator-core/crates/core/src/world/belts/shared_lane.rs`).
An entrance at or upstream of where the lane starts is left out, and so is one past the last copy's reach.
So a pasted row that is planned with fewer copies keeps its list. Any other lane is one line, moved whole each tick. The
samples of automation science 240, electromagnetic science 330, logistic science 240 and military science 240 state
their scaffolds' entrances. On the nine copies of automation science 240, a run from the game's state at a copper stop
follows every copy of the game through the 6,525 ticks recorded after the stop, and the copper lane waits where and
when the game's waits, every time (55 waits). Under the Time-Study Windows clock (0aac88a2587f) the run equals the
game's on every tick of 11,620, and copy 4 makes 96 and 80 packs in turn, as in the game; as one line it settles at 96.
The takes of one tick go onto the list downstream first, which fits these recordings; the game's own order of them is
not established. A wait at a joint of two plain belts (x 390.0 on that scaffold, gears) is not modelled.

Standing: on the clocks recorded on #660 (three copies on ore lanes that flow into loaders) and #725 (5.5 copies on
dead-ended lanes) and on logistic science 240 (11 copies) the run gives the game's verdict on every copy. The size of a
loss can differ (#660, Takt Batches with 6 swings: copy 3 about 5 of 6 hands an inserter against 4.9 in the game).
Limits: the row is straight, so a row folded back on itself or mirrored is run as if it were straight; a belt the build
drops onto is not run with every copy on it (the result names its lanes); side-loads, merges and splitters on a shared
line are not modelled, except on an output belt that the config states (below). Each copy's machines are its own, so
machines two copies share in the game are not.

### The output belt of the copies

Where a config states its output belt (`output_belt`) on turbo belts with stacks of 4, the run of the copies moves every stack on it in each tick
(`src/crafting/shared-lanes/output-belt-run.ts`). The stacks go from the output inserters of the copies to the infinite end. The config
states tiles. The engine makes the lines of each lane from them (`src/config/output-belt.ts`,
`src/entities/belt/join/output-belt-join.ts`). The join model moves the stacks on the lines in each tick
([belt join](../tests/game/mechanics/belt-join/README.md)). It has each side belt and its join, and the joins of the
copies in order. It has the lane change onto an underground entrance and a copy's drop onto a stretch. It has the
splitter with its loop, and the infinite end. The infinite end is a loader at the end of the last stretch. A config without the
section runs as before: each output inserter drops on a tile of its own.

A number in the section names an output inserter. Where a copy has one, it is the copy. Where a copy has `k`, number
`(c - 1) k + j` is the `j`-th output inserter of copy `c`, in the config's order. So the section of a whole build of one
copy names each of its output inserters, and so does the section of copies of several. A list of side loads steps by
`setpoint.copy_offset`, one copy a step, so such a section states each side load at a point of its own. The automation
science row of nine assemblers on the sample's scaffold shows it (`src/test-data/automation-row.ts`, the test in
`src/crafting/builds/whole-build.generation.test.ts`). Under one clock in the game (Factorio 2.1.24), the third assembler made 80
of its 96 packs in every second period. The packs of the first two passed its join, and its side belt stood full.
The other eight held. With the line, the run gives that assembler as the one short, at 80 in the worst period. It holds
the clock that keeps every assembler at 96, and the runs with the third's output, or the first two's, off the line.
Without the line, the run had no assembler short.

A section can state several lines. Each group of `stretch_groups` ends in an infinite end of its own, with a loader on
each lane. An output inserter that `side_belts` names drops on its own side belt. The lithium plate sample's scaffold
shows it (`tests/configs/lithium-rows.ts`, [lithium plate replay](../tests/core/replays/lithium-output-replay.test.ts)): two rows of three
furnaces, each row's plates on a line of its own. In the game (Factorio 2.1.24), one clock made 5,120 to 5,680 of its
5,760 plates a period. With furnaces 7 and 8 off the lines, it made 5,152, then 5,728. With one furnace a row on
the lines, it made 5,760 in every period. The run gives the same: short, short, full. Another clock made its plates
in every period, in the game and in the run. Without the lines, the run had the first clock full.

An output inserter puts its stacks on the middle of its drop tile, with the rule above. A stack goes one step past the
middle, or 64 behind the stack ahead. It must be less than 64 behind the middle. On a free side belt, a hand's stacks go
down 0, 1, 2 and 4 ticks after it comes. A stack stays in the hand only when the side belt is full to its drop tile. On
the automation science 240 build, that is 8 stacks, as in the game. In the game, that build's drops show the stacks at
96, 128, 160 and 160 from the end of the drop tile. Behind a full side belt, they are at 153 and 185.

An output inserter in line with the belt that drops onto an underground entrance or exit (`drop_tile`) puts its stacks down
51/256 tile past the tile's middle, on the far side from it, and the entrance or exit carries them on its own half only: an entrance on
the upstream half, an exit on the downstream half. So the spot is 179 from the tile's downstream edge onto an entrance from
downstream, 77 onto an exit from upstream, and the middle onto an entrance from upstream (`dropSpotOn`, `src/entities/belt/join/join-rules.ts`). The
spot sets where the hand's stacks stand on the line, a step's fraction that they keep to the side loads downstream. On the
lithium plate build under the Coordinated Sources clock 660fda31 (Factorio 2.1.24), the side belt of furnace 7 is an underground pair whose exit
side-loads onto its row's line. Five of its 58 hands a period go down 0, 1, 3 and 5 ticks after the first: the pair
stands full to the drop spot, held at the side load by the plates of furnaces 3 and 5, and moves on a stack every 2 ticks
from the hand's first stack. With the drops of furnaces 3 and 5 on the middle of their tiles, those plates stand a tick
earlier at the side load and the run had no hand late. `tunnel_tiles` in `drop_tile` gives the tiles between an entrance
and its exit. Without it the hand drops at `0,1,2,4`.

An output inserter that drops onto a belt curve (`drop_tile` with `curve`, on a point or on a side belt) has its drop spot
in the middle of the curve's lane: 53 from the downstream edge on the inner lane (106 long), and 147 from it on the outer
lane (295 long). The lane decides, not where the inserter stands: the left lane of a left curve and the right lane of a
right curve are the inner lanes. In line with a straight belt (`drop_tile` with `belt`), the spot is 77 from the downstream
edge of the tile where the inserter is upstream, and 179 where it is downstream. On an empty turbo lane that flows on, the
first stack lands a step of 32 past the spot, and the four stacks go down at ticks 0, 1, 2 and 4 (`bends-turbo`,
`lanes-turbo` and `stack-1` to `stack-4` of
[the belt drop timing family](../tests/game/mechanics/belt-drop-timing/README.md)). Not recorded: a long-handed inserter
downstream of a straight belt that flows on.

A config whose section is of one copy (each number an output inserter of the config's own build) has its output belt in
every run of a clock's windows (`runClockOnBuild`), from the run's start, also a run seeded from a recording. A section of
several copies is the run of the copies'. The model knows turbo belts with stacks of 4. On any other belt, a run keeps each
drop tile's own lane, and the result says that the output belt was not checked.

An output blockage of the product shuts the infinite end: the belt lane is blocked from draining to the belt it joins. Every
lane upstream backs up from there. A hand is held only when its side belt is full. The blockage does not refuse the
product at every drop. The end changes from the tick after the next. In the game, an end that a script changes acts
from the next tick. The state of a repeat holds every stack on the output belt, by its line and position.

Recorded on AUTOMATION_SCIENCE_240, nine copies (Factorio 2.1.24, 2026-11-11):

- The tiles alone give the travel that the recordings show. A drop takes 13 ticks to its join, and 2 more to leave the
  exit's line. Copy 4's stacks take 414 ticks from its join to the splitter, through the lane change. Copy 8's take 120.
  Copy 9's take 122 from its drop. Copy 5's take 84 from its drop tile to copy 6's join.
- The lane change gives 414 only when the side load lands on the entrance's own line, the upstream half of its tile.
- Two clocks leave copies short in the game: 11f9f0a4365f and 73f5b0448482. On both, copies 4 and 8 are short, and the
  other copies hold. The output inserters of copies 4 and 8 take more than 5 ticks from the first stack to the last in
  80 of 320 hands. The game has 15 of 61 and 14 of 60. Only the third hand of a window is held. On the selected clock
  (0aac88a2587f) every copy holds, as in the game.
- The infinite end was shut at clock value 54 for 864 ticks on the selected clock. The engine gave the game's packs in every
  period on copies 1, 2, 4 and 6. On each other copy, 2 or 3 periods are different by 4 to 16 packs. The packs lost
  are the game's on all nine copies. Copy 5 stops 613 ticks after the cut, the game 608. Copy 9 stops at 493, the game
  at 496.

What the join model does not establish ([belt join](../tests/game/mechanics/belt-join/README.md#limits)), and how often
the runs of this build reach it:

- Two sender lanes onto one lane of a straight belt agree with the game only in the shape of the loop. This build's loop
  has that shape.
- In the ticks after a build, the game can put a stack one step (32) off at a cut between two of its lines. The run of the
  copies starts with no build. So this is a limit of the recordings, not of the run.
- Not measured: a stack of the receiving lane at 68 to 70 at a join onto an underground exit. A contest onto an
  underground entrance agrees with the game in every tick of the seven recorded copies. Not measured there: a side head
  that lands at its first try from position 0 of its line. The generation of this build makes 968,144 landings onto an
  exit and 230,539 onto the entrance, the trials included. No landing onto an exit has a stack at 68 to 70, in the
  generation or in the blockage.
- The runs reach a contest onto the entrance: 6,756 landings in the generation, and 806 in the blockage, have a stack of
  the receiving lane behind the side head's own spot. The layout has no line that feeds the entrance's lane from
  upstream. So each such stack is an earlier stack of the same lane change, in a lane that is full.
- The splitter: "none" for a priority is refused. An output looks at the stack ahead on the next line. One held-out copy
  shows this, and no hand-over of this build's runs needs it. The back end takes only the head of the input with the
  priority (24 of 24 held-out copies). 105,273 hand-overs of the generation go to the back end.
  That count is from before the simulator had the rule of the next point.
- The splitter: when the output with the priority has no room, the front stack goes to the other output or waits, by the
  recorded rule ([splitter](../tests/game/mechanics/splitter/README.md#with-priorities-the-output-with-the-priority-is-shut)).
  The stacks behind it count up to a cut, which a side load or an inserter's drop makes. The simulator has the cut from the
  start of the run. The game makes it later, so the first ticks after a build can differ.
  [What is not measured](../tests/game/mechanics/splitter/README.md#what-the-simulator-does) is in the splitter family.
- Two side belts onto one tile are refused only with a `copy_offset` of zero. The infinite end's loader and a lone underground
  exit's line (128) come from the module's lengths and the recording of the build. A side head that lands past the end
  of a lone exit's line stays on that line. No landing of this build's runs does this.
- The model shuts the infinite end's loader. The game test removes the loader. So the model's loader line holds two more
  stacks a lane while it is shut.
- The recording of the selected clock was replayed through the model, from its first row. From row 6,000, the model
  holds the game's stacks on every recorded line, with one exception: the last stack of the loop's first line in a
  standing queue. The game keeps it at the back of the curve's inner lane, 81 behind the stack ahead. The model keeps it
  64 behind. The number of stacks is the game's. Why is not established.
- The recordings of the two clocks that leave copies short start in the middle of a run, and the splitter's own lines
  are not recorded. Their replays do not come to the game's stacks in their 3,200 rows, at the splitter's right output,
  the loop and copy 9's stretch. The replay of the selected clock from the same row does not either. Whether the model
  agrees with the game at the splitter on those clocks is not established.

### Two inserters that bring the same item

When two inserters bring the same item to a machine, one of them can be left holding it. If it starts picking the item up after the other has already put it in, the item is at its insertion limit by the time its hand is ready, and it holds the hand until the machine has used enough for it to drop.

That alone only costs time. It is a deadlock when the inserter that is stuck is also the one that brings another ingredient. While it holds the first item it takes nothing else off the belt. If the machine then runs out of that other ingredient while the first is still at or over its insertion limit, the machine cannot craft, the first item never goes down, and the inserter never lets go. The build stays that way for good, whatever the clock does afterwards.

This is a risk of the build, whatever the items are: a machine with an inserter that brings two items, where another inserter brings one of the same items. Whether it happens is a matter of the timing of the two inserters against each other. This rule comes from my own testing of the game.

Seen on the utility science sample in Factorio 2.1.21 on 2026-10-10, under uneven output swings with backpressure on its belts: the machine held 16 processing units, 16 low density structures and no flying robot frames, the inserter that brings the frames held 12 low density structures, and the build made 0 of 192 in each of 53 periods. Under batched swings it made 192 in each. The simulator has the deadlock: started in that state it stays in it. None of its checks gets a build into it.

The generator reads the risk off the config alone, with the items of an inserter that has no filters worked out from its belt and its machine (`clock-generator/src/crafting/explain/deadlock-risk.ts`). A build that has it is named as a deadlock risk wherever its clocks are listed, and copying the blueprint of one of its clocks warns which two inserters share which item. On such a build the verdict of the disturbance trials does not decide the selection, since the trials do not see the deadlock: its clocks that hold their expected output are ranked as they were before a clock had to go back to its rate after a loss, by their wakeups.

### Two inserters that take from one machine

In the measured intervals below, inserters waiting with empty hands follow a stable local order when taking one product from one machine: the first takes up to its hand, the next what is left, in the same tick, and the one that took last is not passed over. This is not a universal game scheduling rule. The simulator updates these takers in the order of its update list ([The update list](#the-update-list)). The order of a run (`competing_takers_order`, `TakerOrder` in `clock-generator-core/crates/core/src/build/world.rs`) sets the order the list starts in: the takers of each machine in that order, among the places the list gives them, as a build of the same design put down in another order has them. From there the list changes as the inserters sleep and wake, and takers whose windows open in one tick join it in the order of their deciders, so on clocked takers the order of the run does not last.

Recorded in Factorio 2.1.21 (2026-10-26) on the supercapacitor plant of the original pink science scaffold of #100, two stack inserters taking its supercapacitors into two science plants, 4,800 ticks of both copies: of the 62 ticks that show which was served first, the same one was on 59; on 28 and 31 of the contested ticks both gained in the one tick (the plant held 20, both hands were empty, and the next tick one held 16, the other 4 and the plant 0); and on the 6 ticks where a rule of turns would have passed the last taker over, it was served again. Over 3,600 periods the favoured branch made 99.9% of its plant's maximum and the other 95.7%, one hand short every 59 periods, which the fixed order predicts by arithmetic alone. Re-read against the pentapod egg biochambers of agricultural science (#90, the build a rule of turns was first fitted to), four recordings of two saves: on every contested tick with one taker served it was the same one of the two (63 of 63 and 111 of 111 a machine), also on the 4 and 6 ticks right after it had taken.

The game serves first the taker that joined the update list last ([below](#the-update-list)); takers that a circuit switches on in one tick go in the reverse of the order their circuit wires were connected, and the build order, the flow direction and the order a script switches them in change nothing (recordings in Factorio 2.1.24 of 2026-11-11). Which taker leads on a build then depends on which woke or switched on last and on its wiring order, which a config cannot state. In the #100 recording it was the one built first, which stands west and has the lower export id; on the agricultural science scaffold it was the inserter into the science biochamber, on one machine the lower `unit_number` and on the other the higher, so it is not the `unit_number` alone there. A config carries no build order, so the generator does not choose one: a clock is checked under the declared order samples ([stability](stability.md), "How a clock is started"). `tests/game/mechanics/staged-start/taker-order.game.test.ts` builds the agricultural science scaffold from the staged start twice, its inserters built in ascending and in descending config order, so that the `unit_number`s of each pair of egg takers come out the other way round, and records 150 periods (2026-10-26): on both egg biochambers the same inserter was served first in both builds (the one into the science biochamber: on 17 of 18 or 23 of 23 of the ticks that showed an order, in each build), so the order is not the build order and not the `unit_number`. The generator does not choose an order.

Open: takers that both hold part of a hand. The recordings above show the order only where the takers waited with empty hands (status "waiting for source items"). On the agricultural science scaffold on the 2-swing clock (recorded 2026-10-26, 36,000 ticks from the staged start), on the ticks where both takers of an egg biochamber held part of a hand and one alone took, the inserter into the other egg biochamber was served first on 26 of 33 and 22 of 35 ticks, not the one into the science biochamber; on 45 of the 51 of those ticks where the two had gone to sleep at different ticks, the one that went to sleep first was served. The simulator serves them in the order of its update list, and with that the build runs out of eggs in its 12th period (given a kick start of the 84 eggs the game takes), where the game moved 800 in every one of the 27 periods from the 11th to the 37th. This is one recording of one build: the measured empty-hand intervals show a stable order, while the partial-hand intervals show a varying order, with the earlier sleep preceding the next pickup in most of those observations. The simulator has one rule for both kinds of hand: the update list. A clock is kept only if it holds under the declared order samples, so it may reject a clock that the game runs well (the 2-swing agricultural science clock, and the 5-swing clock of the egg-biochamber variation at speed 80).

Before 0.23.0 the simulator had a rule of turns instead: the one that took last was passed over while another waited and the machine held less than a hand, and the order of config ids decided only from a hand up. It split a machine's output evenly where the game gives one taker all it can use.

### The update list

The simulator updates the inserters of a tick in one order: the update list (`clock-generator-core/crates/core/src/world/scheduling.rs`, walked in `run_tick` of `clock-generator-core/crates/core/src/world/update.rs`). It is the only order. A tick walks the list from the front and updates each inserter on it once. The order of config ids does not decide which inserter goes first; the order of the machines decides it only for inserters that machines wake in one tick (below).

- **The start.** A run starts with every inserter on the list, the one built last first. That is the inserter with the highest config id (`world_of_in` in `clock-generator-core/crates/core/src/build/world.rs`). A new run of the same context goes on from the list the last run left.
- **Leaving.** An inserter that goes to sleep, or that its clock switches off, leaves the list. The others keep their order.
- **Joining.** An inserter that an alarm wakes, or that its clock switches on, joins at the front. So the inserter that joined last is updated first ([wake-ups](wake-ups.md), "Who is updated first").
- **Woken in the walk.** An inserter that is woken while the tick walks the list is not updated in that tick. Its first update is in the next tick, at the front.
- **Woken by machines.** After the walk the machines take their turn, in config order. What a machine's turn wakes is held until every machine has taken its turn, in two groups: input notices (craft starts, burner fuel takes, and output removed by direct placement) and output notices (finished products and by-products placed in output). Once all machines have taken their turns, input notices are delivered first, from the last-visited machine back to the first (each machine's in the order raised); output notices are delivered second, from the first-visited machine to the last (each machine's in the order raised). Because each delivery puts its newly woken inserters at the front of the update list, output-woken inserters run before input-woken ones in the next tick; among input notices the earlier-visited machine's inserter runs first, and among output notices the later-visited machine's inserter runs first. An inserter can sleep on two lists: the output list of the machine it takes from and the input list of the machine it puts into. When both are told in one tick, it is woken with the output notices, whichever machine took its turn first. So of the inserters that one output wakes, the one longest in sleep acts first, also when it waits with a part of a hand for another machine. Recorded in Factorio 2.1.24 on agricultural science in two games ([Always on during a clock stop](../tests/game/mechanics/clock-stop/README.md#against-the-simulator)). Not recorded: a container as the source, and a machine that takes fuel or loses an output to direct placement in that tick. The rest of this order matches the game captures in Factorio 2.1.24 on electromagnetic science 240 direct placement (7,588 of 7,588), metallurgic science 45 input-notice reopenings (22 of 22 in two captures), metallurgic science 45 dual payouts (32 of 32 isolated pairs, plus 184 of 184 lone-payout and 43 of 43 fresh-payout controls), and agricultural science (2,792 of 2,792 wake-ups and all 720 fuel ticks). The order of the machines' own turns does not change: a machine still places its results, and draws from a casting pool, in config order. Limits: config visit order is assumed without claiming a universal game scheduler, and 27 plate-status differences remain across 3,306 aligned samples on the metallurgic science 45 dual-payout capture (all following an already-working science hand on a science-take tick; 19 where both hands rise and 8 where only science rises).
- **Windows that open.** The simulator tells the inserters whose window opens in the next tick after the machines have taken their turns. Each joins at the front. Where several windows open in one tick, they are told in the order in which the inserters are wired to their deciders, so the one wired last is updated first (`finish_controls` in `clock-generator-core/crates/core/src/world/update.rs`). Where the order is not known, they are told in the order of the inserters.

The observers and the shown-enabled step of a tick visit the inserters in another order: the takers of a machine before the inserters that put into it (`inserterUpdateOrder`). They do not update the inserters.

One limit is left. The simulator does not model the order of a loaded save: it starts from the order of the build. So that order matters only for a recording that was made from a save.

### Waiting at a container

An inserter that finds a chest, a car, a tank, a wagon or a rocket silo full, or that finds nothing there to take, is in sleep from that update on. A chest, a wagon and a rocket silo have two wake lists: the inserters that wait for items and the inserters that wait for room. A car and a tank have one list for both (`Sleepers` in `clock-generator-core/crates/core/src/world/scheduling.rs`).

- **Waking.** A drop wakes every inserter that waits for items, and a take every inserter that waits for room. At a car and at a tank each take and each drop wakes all of them. Those that then find nothing for them are woken too, and go to sleep again as the last. Each acts in the next tick, whichever was built first.
- **The order.** The inserters woken by one drop or take join the front of the update list. The one longest in sleep acts first, before the inserters that never slept. An inserter that its circuit switches on joins at the front too.
- **A part of a hand for a machine.** An inserter that took a part of a hand in this update and puts into a machine sleeps on two lists, the container's and the machine's input list, as one that takes from a machine does. So a craft start, a fuel take or an output taken at that machine wakes it too. If it then finds nothing more it goes to sleep on the container's list alone, as the last that went to sleep there. With an empty hand it sleeps on the container's list alone.
- **What is shown.** While it sleeps, an inserter is shown waiting: for source items with an empty hand, for more items with a part of a hand, for space over a full container. From what wakes it until its next update an inserter with items in its hand is shown working. An inserter whose hand is not over the full container is shown by the kind of that container. At one that the simulator keeps slot by slot (a car, a tank, a wagon, a rocket silo) it is shown working on its way back, then waiting for source items, and waiting for more items with a part of a hand. At one that it keeps as a count of one item (a steel chest) it is shown waiting for space all the way. The wakeups are counted from these states ([wakeups](wake-ups.md)).
- **By a drill or a machine.** What a drill or a recycler puts into the container wakes those who wait for items in the same way.
- **An infinity chest** has no lists: it is never full, and what it gives never runs out.

Recorded in Factorio 2.1.24 (`tests/game/mechanics/waiting-loaders/`): 25 builds with one filling and one emptying inserter, and 14 of 16 builds with several inserters, are equal to the simulator in contents, hands and shown states from the first take or drop on. In the other two a drill brings the first items. The simulator's drill starts to mine a tick before the game's ([drills.md](drills.md#the-first-tick)), so it drops a tick earlier. The taker acts a tick after the drop in both.

Who is woken at which container is recorded in `tests/game/mechanics/waiting-inserters/`, also in Factorio 2.1.24. Its 10 builds at a container are equal to the simulator in the hands and in the shown states of the inserters that wait. In `car-take` a take that brings a waiting inserter nothing decides that another one gets the last room later. At a chest (`chest-take`) it does not.

Limits:

- **The order at a car or a tank** is recorded only for inserters that all wait for items, in one build at a car, in which the fastest also went to sleep first. For inserters that wait for room, for a tank, and between one that waits for items and one that waits for room it is inferred from the chest.
- **A rocket silo** wakes as a chest does in the simulator. Whether each take and drop wakes all there is not recorded.
- **What a drill or a machine puts into a car or a tank** wakes all in the simulator. It is recorded for inserters only.
- **The tick of the arrival.** An inserter that arrives in the tick of the take or drop is still on the update list, and its place there decides. The recordings do not tell "built last" from "set free last" there, so that order is not settled for the game.
- **What is shown at a full container** is recorded with an empty hand for a steel chest, a car, a cargo wagon and a rocket silo. With a part of a hand that waits at its source it is recorded for a rocket silo alone (`cargo-standing-belt` in `tests/game/mechanics/rocket-silo-ingredients/`: "waiting for more items" with 3 and with 14 plates of 16). For a car and a wagon with a part of a hand, and for a tank, it is inferred from these. For a steel chest with a part of a hand the simulator shows waiting for space, which is not recorded.
- **The second list of a part of a hand** is recorded with a car as the source and a recycler as the sink (6 of 6 craft starts in which no ore came to the car, on two clocks of one build), and with machines as source and sink ([wakeups](wake-ups.md)). For other containers and machines, and for a fuel take or an output taken with a container as the source, it is inferred.
- **Not recorded:** an empty hand that a craft start could wake at a container, several inserters at a tank that wait for the same, several inserters that wait at a full car or an empty wagon, and two items in shared slots.
- **Drills keep their own rule.** A drill that waits for room drops in the tick of the take, before the inserters that the take wakes. Of several drills at one full container the one longest in sleep drops first. At the start the last one in the configuration goes first ([drills.md](drills.md#what-a-drill-holds-and-when-it-drops)).

### When a waiting inserter acts

An inserter that waits for space in a machine is in sleep, and acts in the tick after the one that wakes it. Two things wake it: the machine starts a craft (it takes its ingredients), or another inserter takes the machine's products. So when the output inserter takes a machine down from its output block, an inserter that was waiting to put into it takes its first items one tick later. Where the machine finished a craft in the tick before the products were taken, the recordings differ. On the scaffolds the inserter takes them in the tick they are taken (3,756 of 3,756 cases, Factorio 2.1.21). Other recordings show the first items one tick after the take (6,576 of 6,576). The simulator makes no exception for this case. In the game, whether an inserter acts in the tick of the take depends on where the update list puts it: an inserter that the craft start of the machine woke is updated before the output inserter, finds the block still there and goes back to sleep, and the take wakes it for the next tick. An inserter whose arm comes back in that tick is not held up. In the simulator this is the update list ([The update list](#the-update-list)): an inserter that is woken while the tick walks the list is updated in the next tick, and one that is on the list already is updated in the tick it is walked.

Recorded in Factorio 2.1.21 on the scaffolds, on inserters that take from a machine or a chest and had waited 6 ticks or more: the first items came a tick later in 5,777 cases of 5,777 where no craft was finished the tick before, and in the same tick in 3,756 of 3,756 where one was. A hand from a belt that stopped part way at the output block goes by the same rule (843 of 843 and 248 of 248). A hand from a belt that had not started lands its first stack a tick after the products are taken either way.

A hand from a belt that had not started and waited for an ingredient at its insertion limit is woken by the machine's own craft start, which takes the ingredients (see [wakeups](wake-ups.md)), and lands its first stack in the tick after that start (2026-10-20, #266). The simulator updates machines after inserters, so the craft start falls after the inserters' updates of its tick. The craft start wakes the inserter, which joins the update list and is updated in the next tick: it finds the room there and takes the stack, with no extra tick of waiting for the products taken (`clock-generator-core/crates/core/src/world/inserter.rs`). Recorded in Factorio 2.1.21 on the normal moving underground pickups from cold starts at chosen lane phases: in all 102 such resumes of the first runs the game took its first stack in the tick after the craft start, where the simulator took it a tick later; at a window's last enabled tick that lost the stack to the next window, and at the exit's natural lane phase it lost one stack in period 5 and settled into a cycle of six periods, at 143 a period against 176. With the rule the simulator moves what the game moved, period by period, from 51 of the 64 lane-phase starts of each build, its output inserter tick for tick, and from the other 13 once they settle; those 13 first part where an input window opens in the same tick as the output inserter's on a machine at its output block, which the rule below for windows that open together decides (#267, #268). With both rules it follows the game from all 64, tick for tick. All 128 starts are pinned as native controls (`tests/game/builds/lane-phase-controls.json`, `normal_underground`), five of them never settling in the game. A hand that stopped part way at the insertion limit is not recorded, and keeps the tick.

An inserter whose window opens in the tick the products are taken is held up as well (decided on 2026-10-14, issue 152). The game shows an inserter on a clock as enabled the tick before its window, and it waits in that tick: it finds the machine at its block, and is in sleep on it when the products are taken. So it takes its first items a tick later, also where the machine finished a craft in the tick before. Where the inserter that takes the products has a window that opens in that same tick too, the order in which the two were wired to their deciders decides (below). Recorded in Factorio 2.1.21 on inserters that take from a machine, on the accumulator build of the issue and on the scaffolds: a tick later in 1,158 of 1,170 cases where the inserter that took the products was enabled before (44 of 44 where a craft finished the tick before), and in the same tick in 852 of 888 where its window opened too. The 12 are at one sample of the agricultural science recording; the 36 are at one place in the repeat of seven periods the 0.9.0 clock of the accumulator build settled into, where the same window a period later takes its items in the tick, which was not checked against that clock's decider order. Recorded since on the same build under an even hands clock whose windows all start at 0 (2026-10-14, see "Even hands" under "Wake-up Lists"): at the one place in the period where all its windows open together, the iron and battery inserters of both accumulator plants took their first items a tick later in all 300 cases (4 places in the period), though the output inserter's window opened in that tick too. That is the decider order: the output inserters' decider is that clock's first, built before those of the iron and battery inserters. The simulator, which took them in the tick until it had the order (#268), takes them a tick later too. No verdict changes with it: game and simulator both move 288 every period.

A hand from a belt is held up by a window that opens on a machine at its output block as well (2026-10-16). An inserter that takes from a belt and waited for its machine goes on a tick after the products are taken in either case, which the pickup phase has. A window that opens starts the pickup from the disabled phase, though, and has no such tick: the inserter finds the machine at its block, is in sleep on it when the products are taken, and takes its first stack 2 ticks after its enable (waiting for space, waiting for items, then the hand grows), where the simulator took 1. The simulator has this from its update list for a belt source as for a machine source: the inserter is in sleep when the products are taken, the take wakes it, and it is updated in the next tick, unless the order of the list puts its update after the take in the same tick (below). The idle rule of the hand (`woken_this_tick` in `clock-generator-core/crates/core/src/world/inserter.rs`) does not hold an inserter up while the update list runs, and the list runs in every simulation. Recorded in Factorio 2.1.21 on the scaffold of the utility science 480 build (222 windows): the belt-fed inserters whose first status after the enable was waiting for space in the destination took their first stack 2 ticks after it in 1,373 of about 1,470 windows (the rest wait longer for other reasons), and 1 tick in 329 of 329 where it was waiting for source items; the machine-fed inserters took 1 tick in 4,202 of 4,204 windows. With the rule the belt-fed inserters of a simulated run stay in step with that recording for hundreds of ticks longer (inserters 14 and 15 through all 8,000 ticks checked), where lifting the exclusion for every case parted two of them at tick 40. Not settled: of the other recordings with belt-fed inserters, one Thaeln clock took 2 ticks in 1,322 of about 1,450 waiting windows (supports it), another 2 ticks in 326 and 1 in 108 (mixed), and two recordings have too few cases; two windows of the first recording go the other way. No settled rate of that scaffold moves with it.

Where the window of the inserter that takes the products opens in that tick too, the order in which the inserters were wired to the outputs of their deciders decides, for an inserter that takes from a belt as for one that takes from a machine. The game updates the inserters a tick enables in the reverse of that order, the last wired first. Recorded in Factorio 2.1.24 (2026-12-28, [two inserters switched on in one tick](../tests/game/mechanics/same-tick-switch/README.md)) in 10 of 10 groups of two inserters, at a chest, a wagon and a machine, with one decider for both and with one each: the order in which the deciders and the inserters were built, the wires to the deciders' inputs and their conditions decided nothing. Those were legendary stack inserters, each wired straight to a decider by a script. Not recorded are inserters wired in a chain, a wire removed and set again, and a build pasted as one blueprint. The simulator uses the order in which the recorder wires the inserters (`attach_clock` in `clock-generator-recorder/scripts/harness.lua`): decider by decider in the order they were built, and those of one decider in the order in which the clock's schedule names them (`inserter_ids`), which is not always the order of their ids. Recorded on one decider: the electromagnetic science build wires inserter 3 before inserter 2, and inserter 2 took first at 7 of the 7 openings that show it. A build wired in another order can take its items in other ticks and have other wakeups. In the recordings and in the simulator, an inserter whose decider was built before the taker's is updated after it, sees the products taken, and takes its first items in that tick; one whose decider was built after the taker's is updated first, finds the machine still at its block (it shows "waiting for source items"), and takes them a tick later. Where the taker puts the products, onto a belt or into a machine or a chest, plays no part, and neither does where the deciders stand. Recorded in this order of the deciders in Factorio 2.1.21 (2026-10-20, #268) on 9,189 of 9,189 windows that opened on a machine at its block with the taker's, over fifteen runs: clocks of the chemical science, accumulator and advanced circuit builds and of the normal underground pickup, each built in its own order, in reverse, and with the deciders' entity numbers reversed in their own places. Every group of windows changes sides with the order, none with the drop target (#268; the recordings were not kept in the repository). #267 had read it as the taker's drop target, a tick later in 1,327 of 1,327 windows where the taker drops onto a belt and in the tick in 602 of 602 where it drops into a machine or a chest: the generator's blueprints build the output inserters' decider first, and an intermediate machine's taker mostly after its inputs. Built the other way round, #267's own run of the chemical science build swaps its two groups, 82 and 166.

A check of a clock has the order the clock's blueprint builds its deciders in: one decider for each set of windows, whatever the inserters and drills carry (the inserters outside the plan, a by-product inserter, by their items too), in the order of their first entities (by kind, then by number: inserter 9 before inserter 10), the fuel clocks of their own after them (`deciderBuildOrder`, `clock-generator/src/crafting/installation/decider-order.ts`; checked against the exported schedules of every sample). The simulator meets the rule with its update list ([The update list](#the-update-list)): as each tick finishes, it tells the inserters whose window opens in the next tick, in the order of their wires, and each joins at the front, so the one wired last is updated first. An inserter whose decider was built after the taker's is updated before the take and takes a tick later; one whose decider was built before is updated after it and takes in the tick. Inserters of one decider have a place each, in the order of the schedule. Where the place of either is not known, the simulator tells the inserters in the order of the inserters list. The wake flags of a machine (`window_opening_take_decider` in `clock-generator-core/crates/core/src/world/machine.rs`) and the idle rule that reads them (`woken_this_tick`) do not decide this while the update list runs. Before the update list was the only order (0.27.0), the simulator met the rule with them, and the replays that follow were made so: it replayed each of the fifteen runs in its own order with every group on the game's side, the battery plants of the accumulator build included (iron in the tick, copper a tick later, where it had them the other way round), and followed the 128 lane-phase starts of the normal underground pickups and the eight staged cold starts of the same builds that preceded them tick for tick.

The entry for this rule in the shared mechanics docs (factorio-benchmarks, docs/mechanics) is pending.

A hand that an inserter takes from a machine stops filling while the machine it puts into takes nothing of its item, as a hand from a belt does: it keeps what it holds, also through a closed window, and goes on once the machine is under its block. Recorded: such a hand did not grow in 20,701 samples of 20,701 with products to take where the machine it puts into was at its output block, and grew in 11,561 of 11,561 where it was not. It is in the machine's pickup port as a hand reaches it (`clock-generator-core/crates/core/src/world/inserter.rs`).

Without these two rules the clock version 0.9.0 selected for the accumulator build of issue 152 (640 a second over 18 copies; `resources/config-samples/intermediates/accumulator/accumulator-320.json` now holds abucnasty's later build of nine copies at 320 a second) made 512 to 544 of its 576 a period in the game, in a repeat of seven periods, where the simulator had 576 in every one. The iron and battery inserters of the accumulator plants opened their windows in the tick their output inserter, on its way back from the belt, took the products, and took their hands a tick later than the simulator had them; the battery inserters held 13 of 16 batteries through their closed window where the simulator filled the hand in its last tick. With the two rules the simulator has that clock at 512, and the clock it selects instead made 576 in each of 58 periods in the game, after 3 at 544 while it settled from the scaffold's start.

That one tick decides whether a clock holds when its windows are as long as the hands they are made for. Under a clock for the advanced circuit build with windows of 4 ticks for the inserters that take off a belt, the game made 608 and 624 of 704 a period in turn, where the simulator made 704. One of the two plants had fallen two hands of plastic and of cable behind the other. Its output stood over the output block for the ticks before every output window, the plastic and the cable inserter whose windows opened in those ticks took their hands a tick after the output inserter had cleared it, and a window that was a tick short for it lost a hand: 192 of 256 plastic, 384 of 512 cable and 264 of 352 products a period. With this rule and the output block above, a run of the simulator that starts in the state the game was recorded in holds what every machine and every inserter of the game held, tick for tick, for the 36,372 ticks the recording goes on, and so it does for the recording of the clock tightened by hand that holds 704.

That clock has two states, and the game was in both: one plant made its 352 a period and the other 264, under the same windows. Which one a machine ends up in is decided by what it holds when the clock starts. In the earlier filled-start generator, with machines full of ingredients and emptied of products, the simulator held 704 from every place in the period and classified the clock as meeting goal 1. In that investigation, starting the plants short of ingredients instead fell short from 12 of 108 starts, where the tightened clock and the clock from version 0.5.0 got back to 704 from all 108. Those observations are historical evidence, not the current startup contract. Current clock trials start with full input supplies, empty machines, buffers and hands, phase 0 and the configured one-time kick start (default 200), and with the clock's first latency ticks dark (see [Starting on supplied belts](#starting-on-supplied-belts)); planning still uses a separate prepared build. Optional extended checks sample other cold clock phases and competing-taker orders actually listed in `assessment.start_dependence.starts`, not filled or free-running builds. Neither those samples nor the disturbance trials prove convergence from every live inventory or build order (see [stability](stability.md)).

### When a craft finishes

A machine keeps the craft underway as the game does: in seconds of recipe time, a double, a tick adding crafting speed / 60 at full power (`crafting_tick` in `clock-generator-core/crates/core/src/world/machine.rs`). The craft finishes in the tick that sum reaches the recipe time, with no tolerance, and the rest of the tick's step goes on to the next craft:

- a rest above 0: the next craft takes its ingredients in the same tick (233/640, 1/60, 1/40 and 1/600 of a craft a tick);
- a rest of exactly 0: it takes them at the start of the next tick (1/8);
- a sum that falls short of the recipe time by rounding: the craft finishes a tick late, and the next takes its ingredients in that late tick (1/30 on 0.5 s, 1/192 on 3.2 s).

The fraction of a craft a tick does not decide it alone: 1/60 is on time as speed 1 on 1 s and as 0.5 on 0.5 s, and 1/30 (speed 1 on 0.5 s) is late. Recorded in Factorio 2.1.24 on nine machines, 3,500 ticks each: the simulator takes, finishes and pays the productivity bonus in the game's ticks. The productivity bar is fed the part of a craft each step makes. A run's key holds the craft and the bar to a billionth of a craft, so a run whose doubles drift apart by less than that repeats. The first tick of a burner's restart, at 1/15 of full power, is recorded and the same ([burner-fuel.md](burner-fuel.md)). Not recorded: a machine that stops with a rest carried, and crafting speeds rounded as configs carry them.

### Products a machine cannot put out

A machine starts a craft whatever its output holds, and the products are made when the craft finishes. If they do not fit under the stack size, the machine holds them and starts no craft until they do. It puts them in its output in the first tick there is room, in whatever state the machine is: working, short of ingredients or at its output block. In a tick the inserters act first and the machines after them (the order of a tick, phase by phase and step by step, is in `run_tick` of `clock-generator-core/crates/core/src/world/update.rs`), and the recorder samples after both. So when an inserter takes products from a machine that holds some, the machine puts them in during that same tick, and one sample shows both, though the machine has nothing left to craft with. Seen in the game on the agricultural science build from the staged start: the two nutrient machines held 40 nutrients behind a full output, an inserter took 32 and the output read 88 in the sample of tick 92, where the simulator, which put held products in only while the machine was working, read 48. With the rule they agree through the first 600 ticks. A full productivity bar that waits for room comes out in the same way.

A held craft is not counted yet, and its bar stays full. In the tick its products have room it counts, its bar goes back to 0, and the inserters that wait for its products wake. Recorded in Factorio 2.1.24 for assembling machines, centrifuges, electric furnaces, foundries, biochambers and recyclers. The simulator uses this one rule for every crafting machine. If a full productivity bar waits too, it pays first: with room for one of the two, the craft goes on waiting. A plan counts a held craft as done, because the machine has already used its ingredients.

Held products reach the output at once, so a machine whose output was taken down to just under its output block can be put back at the block by them, and its inserters then bring nothing until the output is taken down again. On the utility science build with the direct insert chain and always-on inserters, the casting machine of low density structure held 2 behind a full stack of 50; the inserters took it down to 18 (the block is 19), the 2 are put in at once and the plastic inserter waits. Before, the 2 stayed held until plastic came, which is the fault the rule removes. The 3-swing batched clock for that build moves 192 a period in the simulator when the held products wait, and 176, 160 and 144 in turn (180 a second of 240) when they do not.

### Cars, wagons and rocket silos as chests

Since 0.20.0 a car, a tank, a cargo wagon and a rocket silo are chests of mixed items, modelled slot by slot (`container.rs` and `silo.rs` in `clock-generator-core/crates/core/src/world/`). Recorded in Factorio 2.1.21 on five builds compared with the simulator inserter by inserter (`tests/game/mechanics/containers/`): 339 of 339 hands, 120 of 120 container slots and every silo inventory equal, at two places; and on six clocks through a car, a tank or a wagon, which hold their setpoint and have recovery in the game (`tests/game/builds/container-clock-controls.json`).

- **Where an item goes.** First into the slots filtered to it, in slot order; then it tops up the free slots that hold it; then it fills empty free slots in slot order. A slot filtered to another item never takes it. A hand that does not all fit goes in in part, and the rest waits in the hand.
- **What an inserter takes.** The item of the last slot that holds one it may take, from that slot and then the slots before it; a hand that holds some of an item takes only more of it.
- **Blocked slots.** A slot filter `{slot, blocked: true}` is a slot that inserters cannot fill, as the game's No item and Deconstruction planner filters make it. It adds no capacity and no item. Sidecar exports both game filters as blocked slots, and a config that names either as a slot's item is read as blocked. In the game, a slot behind the red bar of a cargo wagon takes nothing, also when its filter fits the item. A pasted wagon keeps its red bar: the import makes every slot behind it a blocked slot.
- **A rocket silo.** In the game, the ingredients of its fixed rocket part recipe go into its input slots, a whole hand at a time while the slot holds less than the automated insertion limit (2 at crafting speed 1). Any other item, and the ingredients when the recipe is of another quality, go into its rocket inventory while the rocket lifts their weight (1,000,000; the game holds weights in 1/65536 parts). An inserter takes only from the rocket inventory. No craft is run. The simulator refuses a build that puts items into the input slots, and a silo with contents at the start.
- **Two inserters in one tick** (a known limit, listed in `src/rules-of-the-game/index.ts`). Which of two inserters acting on one container in the same tick goes first depends on how they come to act together. Of two that a clock switches on in one tick, the game updates first the one that was wired last to the output of a decider, whatever the order they were built in. This is recorded in Factorio 2.1.24 at a steel chest and a cargo wagon ([two inserters switched on in one tick](../tests/game/mechanics/same-tick-switch/README.md)). For inserters without a clock the order they were built in counts: built the other way, two of the five builds above split the container differently in the game. The placement rules hold in both orders. The simulator serves the inserter its update list puts first ([The update list](#the-update-list)), which at the start of a run is the one with the highest config id, and in a check of a clock it uses the order in which the recorder wires the inserters ([When a waiting inserter acts](#when-a-waiting-inserter-acts)). An inserter that waits at the container is not part of this: it acts a tick after the take or drop that wakes it ([Waiting at a container](#waiting-at-a-container)).
- A car or wagon that comes last in a line fills up or runs dry.
- **A train that arrives and leaves** is not modelled: the simulator's wagon always stands beside its inserters. In the
  game, inserters fill and empty a wagon only while its train waits at its station or stands in manual mode, and stop at
  most a tick after that. A train that stands at a red signal is not served. An inserter that fills the wagon and holds
  items when the train leaves keeps them for the next wagon, and waits if that wagon does not take them. Recorded in
  Factorio 2.1.24 with one wagon to a train ([trains](../tests/game/mechanics/trains/README.md)).
- **The fuel and ammunition slots of a car or a tank.** Fuel or ammunition that an inserter brings goes first into the
  vehicle's own slots that take it, up to a full stack in each, and the rest into the trunk, also within one hand. A slot that
  holds another item takes nothing. No inserter takes items out of these slots. The coal of a mining drill goes into a car
  in the same way. Each such drop wakes the inserters that wait at the vehicle, also when nothing of it reaches the trunk. Recorded
  in Factorio 2.1.24 on parked vehicles, equal to the simulator in every tick
  ([vehicles](../tests/game/mechanics/vehicles/README.md)). The config does not state what these slots hold: they are empty at
  the start of each run, also of a run that starts with a filled trunk. Not recorded, so the simulator puts all of it into the
  trunk: what a recycler drops into a car or a tank, and what a drill drops into a tank. A car or a tank whose trunk filters
  leave no slot for an item is still refused as a target for it, though its own slots would take it.
- **A mining drill into a chest** (since 0.20.0, a drill's `target` of type `chest`). The drill drops what it mines as far as the chest has room, by the chest's own rules: the free slots of a car, a tank or a wagon in slot order, a buffer chest of its item. What does not fit stays in the drill, which mines no more until it has dropped it: a full chest stops the drill. A rocket silo takes the drops into its rocket inventory by weight. Since 0.20.0 it is clocked just in time from the windows of the inserters that take from the chest ([drills.md](drills.md#a-drill-into-a-chest-on-a-clock)), unless the config sets it to always enabled. Recorded in Factorio 2.1.21 (`tests/game/mechanics/containers/`, at two places): a big mining drill on iron ore into a car (4,000 ore in its 80 slots), into a car with five slots filtered to copper plates (3,750 ore, the five slots empty), into a steel chest (2,400) and into a rocket silo (500 ore in its rocket inventory, nothing in its input slots), each emptied by one stack inserter. The car and chest builds finish as the simulator has them, slot for slot, with every hand equal, and fill by the simulator's amounts in every tick from the drill's first drop (see [drills.md](drills.md)). The silo build agrees with the saved results of the earlier TypeScript simulator, which finished as the game did.
- **A container used as a hub** (since 0.20.0). While the build warms up, an inserter that takes an item from a car, a
  tank, a wagon or a silo that the build fills waits until the container holds as much of that item as it can, not until
  it is full of every item: a wagon that machines both fill and empty, as in a smelting chain around one wagon, is full of
  its later items only once its earlier ones have been taken. A rocket silo can stop the generation: its items leave no
  room for the one item that a machine still needs and gets only from this silo. The simulator stops it only when the
  whole state of the build has come back and nothing left the silo in between. A build that is only slow goes on. The
  error names the items in the silo, the machine and the missing item.
- **A product that leaves through a container** (since 0.20.0). Where the inserters that take the target product out of
  its machine all put it into one car, tank, wagon, silo or buffer chest, and other inserters take it from there onto a
  belt or into a chest, those inserters are the build's output: they get the output swings, the rate and the windows of
  the target. The machine's inserters into the container are planned through it, with the same items a period. A product
  that passes through a second container on its way out is refused.

### What an inserter takes from an infinity chest

An infinity chest follows the rule of the chests above: an inserter takes the item of the last slot that holds one it may take. The chest keeps its slots in the game's inventory order whatever its filters say: by item group, then subgroup, then the item, each by its `order` string and then its name (`item_order` in `resources/data-filtered.json`, made by `resources/filter-raw.js`). Its slots have no config, so the simulator gives the hand, of the items the sink takes now, the one that order puts last (`pickup_pickup` in `clock-generator-core/crates/core/src/world/inserter.rs`). Until 0.27.2 it gave the first in the hand's order instead (the sink's ingredients, or the inserter's filters).

Recorded in Factorio 2.1.24: two infinity chests of electronic circuits, copper cable, plastic bars and processing units, with their filters in opposite orders, each feeding an assembling machine of advanced circuits (ingredients electronic circuit, plastic bar, copper cable). Both held plastic in slot 1, cable in 2, electronic circuits in 3 and processing units in 4 in every reading; plastic sorts first by its subgroup though its own order string sorts after cable's. In 24 of 24 starts from an empty machine the stack inserter took electronic circuits, then cable, then plastic, and never the processing units. The containers mechanics test (`tests/game/mechanics/containers/`, builds `infinity-source` and `infinity-source-reversed`) records one start of each chest against the simulator, the chest's slots and every hand. On the chest-fed processing unit build (`PROCESSING_UNIT_15_CHEST_FED`) the game took advanced circuits whenever the plant was under their limit, and its chest kept electronic circuits in slot 1 even when its filters or its slots were swapped by hand.

### A machine that places its results itself

A recycler places its results itself: its prototype has a `vector_to_place_result`, a spot 2.3 tiles in front of it, and it puts them into the container that stands there (a car in the ore voider benchmark), or keeps them in its output where nothing does, for inserters to take (rule 18 of `src/rules-of-the-game/index.ts`). The config names the machine or container as the machine's `result_target`, as a drill's `target`. Into a machine it uses the same placement code and stop as a mining drill ([drills.md](drills.md#the-stop-into-a-machine)); results the target recipe does not use stay in the recycler and need an inserter to remove them. Recorded in Factorio 2.1.21 on a lab made from the ore voider benchmark's saves:

- **Speed.** Crafts a second are its crafting speed over the recipe's time, several in one tick: 4 a tick at speed 7.5 (47,992 in 11,999 ticks). A recycling recipe takes the original recipe's time / 16 / its result count; ore takes 0.5 s / 16. It accepts no productivity modules; research can give it productivity.
- **What comes back, by chance.** An item that cannot be recycled into ingredients (ore) comes back as itself with a 25% chance a craft (0.2511 over 47,992 crafts); a crafted item gives each ingredient's amount / 4, a fraction being the chance of one more (a gear gives an iron plate at 0.4978). Each roll is its own: the returns of a tick follow a binomial of its crafts. The simulator makes a result that comes by chance at its expected amount, the fraction carried to the next craft (`expectedAmount`, which reads `extra_count_fraction` since recyclers are modelled), so a run repeats as any other; the spread is room in the windows (below), not simulated.
- **The stop.** Each result has its own slot of one stack. The recycler stops, and its inserters bring no more, as soon as its next results might not fit: for each result the game asks for its amount, and one more where the recipe gives a fraction, whatever the chance. Processing units, which give 5 electronic circuits, stop from 196 circuits of a stack of 200; ore stops at its full stack of 50. The next craft still starts, takes its item and waits finished until every result has room. Recorded tick by tick in Factorio 2.1.24 for six recipes, and the simulator stops in the same ticks (`tests/game/mechanics/recycler-stop/`). In 2.1.21, with its car full, it stopped with 50 ore waiting, and went on as soon as there was room; on scrap a full stack of the rarest result stopped it as one of the commonest did. With a result target it puts what waits into the container in each of its ticks, as far as the container has room, what that tick's crafts gave included: on the ore voider at exact speed under its clock, nothing was left in its output after any of 216,000 ticks while its car had room. With its car full, 50 ore waiting and its input emptied by script, its four inserters brought it no ore in 600 ticks.
- **Its ingredients.** Ore is both what it takes and what it gives back; it keeps them apart, as a machine whose recipe makes its own ingredient does, and is not given a kick start of it, since it gives back less than it uses. Its insertion limit is the furnace rule's, 100 at the voider's speeds (115 held when stopped, a hand dropped while under it).
- **What takes its results.** At its output an inserter that waits for a full hand (the prototype's `wait_for_full_hand`: the stack inserter only) waits, as everywhere, and any other inserter swings what it holds, the bulk inserter included: on scrap a stack inserter waited with a part hand of holmium ore for 10.5 minutes, and a long-handed inserter swung each low density structure on its own. A taker waiting there, or at the container it places into, is woken by each tick in which it places a result, of whatever item, and by no craft that gives none ([wake-ups.md](wake-ups.md)): the simulator counts those placings (its Placement's `results_placed`).
- **A rocket silo as its result target** takes its results as an inserter's drop would, by item and by its rocket part recipe's quality: at another quality than the build's items every result goes into the rocket inventory, by weight. At normal quality the recipe's own ingredients go into its input slots, where no inserter takes them out (recorded on scrap: processing units and low density structure to a stack and 64, and the recycler stopped for good in 24 minutes). The simulator does not run a machine that drops straight into a silo, whatever the quality: such a build loads, and Build check and Generate refuse it. A mining drill may, alone, with a second drill or with one inserter that brings cargo ([drills.md](drills.md#what-a-drill-holds-and-when-it-drops)).
- **Quality** is one roll a craft for all its results (75.7% normal, 21.9% uncommon from four legendary quality modules); the generator does not model quality rolls, so a build with quality modules is imported at its slower speed and its products of better quality are not modelled, and a build of mixed qualities is not modelled.

A target that counts the item a recycler destroys (`setpoint.counts: "destroyed"`) is counted at the inserters that bring it in from outside the build, and is planned by arithmetic: the crafts are what is brought over what a craft uses less what comes back into it (4/3 crafts an ore brought for iron ore), every result is taken out of the result target at its expected amount, and the period is the fewest hands brought that last whole ticks. The windows that take a result out of the result target get room for its spread: what a period gives over its expected amount in all but 1 in 740 periods, the binomial's own quantile at 0.99865 less its mean, from that result's own chance and the period's rolls (a craft and each productivity payout; `src/crafting/candidates/random-margins.ts`). That is the share three standard deviations cover of a normal amount; for a small count the binomial's tail is heavier, and on scrap holmium ore crossed the 3-sigma line about four times as often as 3 sigma says (10 or more in 378 crafts at 1/100: 0.0053 against 0.00135; the quantile is 11). What a machine's crafting has to spare against what comes back is reported, with the ticks over which it covers what comes back at that share, within which the container takes up the rest. The plan makes every taker's hands whole in one period where that period is 24,000 ticks or fewer and the container holds what it gives of every result in all but 1 in 740 periods (the ore voider: 144 ticks, 8 of the car's 80 slots); the simulator then runs that period as any other.

#### Results that come by small chances

Where no such period exists (scrap at +300%: holmium ore at 0.04 of a hand a feed cycle of 480 ticks; scrap without productivity: 100 cycles, 48,000 ticks, more than its silo holds), the inserters that take the same results out of the container get one window a period, worked out by arithmetic before anything is simulated (`src/crafting/candidates/exhaust.ts`):

- **The period** is the longest whole number of feed cycles, up to 24,000 ticks, whose results the container holds at its worst moment in all but 1 in 740 periods. The worst moment is just before an opening, each result counted over the whole feed cycles since its window last opened. What a container holds is measured as the game limits it: a rocket silo's rocket inventory by the weight the rocket lifts, a car, tank or cargo wagon by its slots, each item's own filtered slots first. The share is the quantile of the sum, each result's count a binomial of its rolls (a craft and each productivity payout), the results counted as independent; one roll gives at most one of scrap's results, so their counts are negatively correlated and the sum spreads less than that.
- **Each window** takes, in full hands, what its results give a period at that share, or their expected count and a 32nd of the backlog a lost output leaves where that is more (the container full of the lightest of them and a stack of each waiting in the machine, which the window then drains within the 32 periods a disturbance trial gives before the 8 it has to hold). Each inserter there may hold a part hand from the window before, and each result may have a part hand left in the container: up to (inserters + results − 1) × (hand − 1) more. A window of h hands is (h − 1) hand cycles and one tick long, as an inserter starts a hand in every hand cycle of a window.
- **One stack inserter with several filters** at the container is refused. Holding part of a hand of one of its results, it takes only more of that one, so its other results pile up in the container, and once it is full the one it waits for cannot come in: the build stops for good. Recorded in Factorio 2.1.21 on a recycler on scrap placing into a rocket silo, with processing units, low density structure and holmium ore on one filter stack inserter (the simulator does the same): after 47 minutes it held the same part hand at 284 openings in a row with the silo full, and no scrap came in again. Any other inserter swings the part hand and may take several results: recorded in Factorio 2.1.24 on a recycler that destroys electronic circuits and places copper cable and iron plate into a chest or a car, where a bulk inserter with both on its filters kept emptying the container for the 6,600 ticks of the recording, and a stack inserter in the same build stopped. Several inserters may take the same results.
- **The openings** are spread evenly over the period in the order the recipe lists the results ("Results in turn"), so the container never holds a whole period of every result at once. The inserters that bring the item destroyed get one window a hand, spread evenly, as in even hands.
- **The hands are not whole.** An inserter that waits for a full hand keeps its part hand from one window to the next, so the plan's hands of a result a period are a fraction (gears 9.6) and carried: the period is no multiple of them, and the clock's period is the plan's period. The simulator runs the windows from its start phases and for 20 periods after its warmup, and the clock holds when the inserters bring the item in at the target in every judged period, every result the machine placed went into the container (it never waited in the machine's output) and the inserters that take each result took what the crafts gave, within a period's worth and a hand each (`src/crafting/explain/results-taken.ts`), and the arithmetic holds (the container's worst moment within what it holds).

A build of results this rare whose container is a chest of one item or an infinity chest is refused: its room is not known.

A recycler is a furnace prototype: it takes its recipe from the items it is brought, as a furnace does, so a build that brings it an item its recipe does not use is refused (it would switch recipes with the old recipe's results still in it, which is not recorded), and it stops when the next craft might not fit, each result in its own slot. It places its results by its result vector, as a drill drops what it mines into what it faces.

### Mining drills

A drill mines by two progress bars, as the game's does (since 0.20.0): each tick an enabled drill drops what it holds, into a machine up to its stop or into a chest as far as it has room, waits while it holds anything, and otherwise mines. A drill disabled by its circuit keeps what it holds and both bars. The whole of it, with the stop into a machine, mining productivity and the game recordings, is on [drills.md](drills.md).

### Other known limits

- **A window that opens on a machine at its output block** follows hold-up rules with unexplained exceptions (see "When a waiting inserter acts"). One of them (#276): when another inserter takes a machine's products off its output block in the tick a belt hand comes back from its swing, the simulator has the hand take its first stack in that tick. In the game it comes a tick later when the taker drops onto a belt (56 of 56 hands), and by the decider order when it drops into a chest (79 of 79). The game's rule, tried in the simulator, moves no recommended clock. Whether the model takes it on is not decided.
- **A fuel inserter's own clock** runs with no circuit latency in the simulator, while its blueprint encodes the usual two ticks (#276). Neither has been checked in the game. Adding the two ticks changes no clock, verdict or selection, only the wakeup figures of four fuel samples, none of which has a build.
- **The burner energy model** is checked tick by tick against game recordings of the furnaces, the burner mining drill, the captive biter spawner and the biochamber. The remaining differences are on [burner-fuel.md](burner-fuel.md#where-the-simulator-differs-from-the-game).
- **The hand surplus of a loop build** (#759). In a build with a loop, an inserter that brings an ingredient from a
  machine outside the loop (the nutrients of the egg loop) gets windows for 1.43 times the hands its machine needs
  (`MACHINE_HANDS_SURPLUS`, `clock-generator-core/crates/core/src/execution/history.rs`). This number is fitted to the game, and
  the simulator cannot judge it. Measured in the game on 2026-10-09 on the agricultural science build, which needs
  30.652 hands an inserter in 480 ticks on every clock: with 40 hands (1.30) the egg biochambers ran out of nutrients on
  the 1- and 2-swing clocks; with 44 (1.43) they did not. The simulator has the refusal that uses up the surplus: an egg
  biochamber takes no nutrients as an ingredient while its output holds 14 eggs or more, and takes a hand into its fuel
  slot only while that slot is under its limit (`clock-generator-core/crates/core/src/world/machine.rs`). But its
  as-built check and its long run pass both clocks at 1.30 (simulated 2026-11-17). So 40 hands left the build short in the
  game and hold in the simulator, and the cause is not known. The recordings of 2026-10-09 are not in the repository.
  Until a game run records these hands at 1.30, the generator keeps 1.43, and the windows of every loop build rest on
  that one build.


## Right bend with an upstream pickup

The layout `bend-right-upstream` is a pickup one tile opposite a right-turn turbo belt's outgoing direction. In the recorded orientation the belt exits south and the inserter stands north.
The two lanes follow quarter circles of radii 188.16/256 and 67.84/256 tile, with exposed lengths 295/256 and
106/256 tile. The arm turns and extends to each stack's place on its arc
([The arm that turns and extends](#the-arm-that-turns-and-extends)). The inserter prefers physical line 1.

The supplied electromagnetic science build provided 170 measured full hands from backed-up/full-lane
starts on four-item belt stacks: 85 outer-lane hands fill in four consecutive grabs, and 85 inner-lane hands
fill in five ticks for four grabs.
The native-derived fixture in `tests/game/mechanics/belt-bend/right-upstream-hands.json.zst` records the
initial stock and hand positions. Replay begins at the first already-arrived grab; it measures collection,
not absolute arm arrival from placement. A second control on the same physical cell explicitly supplements
four-item stacks upstream and drains downstream to isolate full moving supply. Its 1,039 hands give four-tick
outer-lane fills and seven-tick inner-lane fills; the production pickup model reproduces every hand from the
observed phase and first arm arrival (`right-upstream-moving-hands.json.zst`). The native/model radial difference
stays within 2/256 tile. This controlled supply is calibration only: it is not used in original-scaffold throughput
or recovery runs. With only the original feeders and forced continuous draw, supply is sparse and those separate
captures do not establish full moving supply. Startup, generated-clock throughput and recovery need native
build controls as well. Other bend approaches and belt speeds are not inferred from this measurement.

These hands take two items, one from each line. The unmirrored legendary stack inserter runs them, and it runs hands and
belt stacks without a recording here with a "not tested" warning. Old captures marked unsupported require a new paste.
See [capture and configuration](belt-pickup/capture.md).

## Counting outputs through a buffer

When machines put their target product into a finite container and other inserters take it out of the build,
planning and verification count the drops of those final takers. Transfers from machines into the buffer are
internal movement: uneven batches there do not establish uneven final delivery. If several machines share
the container, each final taker is counted once. The longer-run check uses the same target-path rule as the
planner, including targets that count incoming items destroyed by a recycler.
