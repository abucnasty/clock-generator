---
$schema: urn:oasis:names:tc:dita:xsd:reference.xsd
id: glossary
---

# Glossary

The words of the clock generator, for its documentation, its site and its code. The clock generator plans circuit
clocks for Factorio builds: when each inserter is enabled, in a pattern that repeats each period, so that the build holds its setpoint
with as few wakeups as possible.

Each term is checked against three sources, in this order:

1. **Factorio 2.1.24**: the strings the player sees, the runtime API, the debug view and the engine's names.
2. **Control theory**: IEC 60050-351, the International Electrotechnical Vocabulary for control technology. Also
   Åström and Murray, *Feedback Systems* (2008), Janert, *Feedback Control for Computer Systems* (2013), and Wikipedia. The clock
   generator is modelled as a control loop: the build is the controlled system, the setpoint is set by the user, and
   the clock is the controller.
3. **ASD-STE100 Issue 9** (Simplified Technical English): the dictionary and its rules for technical nouns and
   technical verbs.

The first source that has the term gives it. A game word is used as a technical noun (STE rule 1.6). A control term
keeps its standard meaning, and its entry gives the source as a number or a page. Where a source uses the word for a
different thing, or STE does not approve it, the entry says so. A term in none of the sources is the project's own
technical noun.

_Avoid_ lists the words that the term replaces. Do not use them in documentation, on the site or in new code.

## Builds

**User**:
A person who makes clocks with the clock generator.
_Avoid_: player

**Build**:
A group of entities in the game, of any number, that together make one product. **Copies** counts identical builds. The site also calls
a build what it opens, keeps and saves: the entities with their setpoint, copies and overrides (**Your builds**, **Open build file…**,
**Save build file**). A noun only
(STE rule 1.7). The game uses "build" only as a verb. STE does not approve build (n), and its alternative, STRUCTURE,
is the game's item **Low density structure**. Control theory: the controlled system (IEC 351-49-01).
_Avoid_: module (the game's module items), blueprint (for a build), setup, structure, cell, build (as a verb), plant
(the game's chemical plant), process

**Entity**:
One thing in the game: a machine, inserter, belt, chest or drill. The game's word.
_Avoid_: object, piece

**Setpoint**:
The item or fluid a build must make, or the item it must destroy, and the rate it must hold for all copies. The rate is in
items or fluid units per second. Set by the user; the clock never changes it. It names one item or fluid. A recipe with more than one output is not the setpoint: the user selects
one of its outputs. A build of several products has a list of setpoints (`setpoints`), one for each item it makes. The first one
sets the output cycle. Each other one becomes a **Secondary setpoint** on the lanes of its output belts. Control theory: the setpoint (Janert p.21-22, who uses it for rate targets). In IEC terms it is
the command variable (IEC 351-48-09): it comes from outside, and the control does not change it. IEC's reference
variable (351-48-02) is the input of a comparing element in closed-loop control, so the open-loop clock has none. A
setpoint at the maximum rate of the build leaves no time for recovery. The site's **Setpoint** panel.
_Avoid_: target output, target rate, goal, control frequency (that is the period)

**Secondary setpoint**:
The rate at which entities outside the configuration take items off an export lane, in items per second. The
configuration's `consumption_per_second` on the lane. It tells what leaves the end of the lane, so the lane states no
lane end.
On the lane of a by-product it has no effect ([lane ends](../../clock-generator/docs/belt-pickup/lane-ends.md)).
The secondary setpoints of one item add up to the rate of its product, over all its **Output belts**.
A project technical noun, related to **Setpoint** (STE rule 1.6): STE approves SECONDARY (adj), and has no entry for
setpoint.
_Avoid_: export rate, consumption

**Output belt**:
A belt that a product of the build leaves on: a lane of the item states a **Secondary setpoint**, and an inserter of the
build drops the item onto it. The product gets what those inserters drop, less what inserters of the build take back off
its output belts, also through a splitter. The **Setpoint** is counted the same way. A belt with a rate that nothing in the
build fills is not an output belt. A belt that the build takes the item from gets no part of a rate where the product has
another belt, unless its lane of the item states an infinite end.

**Copies**:
How many identical builds the user puts in the game; can be partial (0.5, 2.25). The site's **Copies** field. STE:
COPY (n), approved.
_Avoid_: units (as the count)

**Full copy**:
A copy that holds all the machines of the build. STE: FULL (adj) and COPY (n), approved.
_Avoid_: whole copy (for a full copy)

**Partial copy**:
The copy that holds fewer of the machines of the build than the others: the fraction of the copies after the full
copies. 3.5 copies are three full copies and one partial copy. A technical noun (STE rule 1.6): STE does not approve
partial (adj), and gives NOT FULLY.
_Avoid_: part copy, part (bare)

**Configuration**:
The data of one build that the generator works from: the build with its setpoint and overrides, in the format of the engine
([fields](configuration-file-fields.md)). A maintainer term: the site and the user guide say **Build** and build file. The game's word for a saved
set of settings ("Server configuration").
_Avoid_: config (bare)

**Layout**:
A picture of a build from above, drawn from the positions of its entities in the game: its machines, its inserters with their
numbers, and the belts the inserters reach. The third view of a build, beside **List** and **Diagram**. The game
uses the word in "Button layout". A noun only.
_Avoid_: map, floor plan, plan view

**Layout view**:
The editor in which the user puts the entities of a build on a grid. The site reads from their positions what each inserter takes and where it
puts it. Its tab has the label **Layout**. A build that starts in the Layout view, or opens in it from a blueprint or an example, is a
build of the Layout view and is saved in its own format ([Builds of the Layout view](layout-build.md)). The other editor is the **Form**.
A project technical noun (STE rule 1.6).
_Avoid_: layout editor (on the site), builder

**Form**:
The editor in which the user types the machines, inserters, belts and chests of a build, without their positions. A first visit and
deleting the last build open an empty form build, whereas **New build** in **Your builds** opens the **Layout view** instead. A saved
build of the form still opens in the form, and **Build by hand** on the introduction card stays in an open form. STE does not approve
form (n) for this: a technical noun (STE rule 1.6).

**Addition**:
A fact that the user gives for an entity and that a blueprint cannot hold, such as the lane end of a belt lane or what a drill mines. It is
saved on the record of the entity ([Entity records](entity-records.md)). An addition tells what is true in the game. An
**Override (of a value)** takes the place of a value that the site calculates. A maintainer term: the site shows both as **Set**.
_Avoid_: statement (for a value that the user gives)

**Automatic** and **Set**:
Where a value on the site comes from. Automatic: the site finds it from the build, and finds it again after each change. The short badge is **AUTO**.
Set: the user gave it, or the blueprint has it. The game uses "Automatic" in **Automatic requests from space platforms**.
_Avoid_: explicit (for a value on the site), stated (for a value on the site)

**Override (of a value)**:
A value that the user types in place of one that the site calculates, such as the crafting speed of a machine. The clock uses it,
and the layout stays the same. **Reset** takes it back. A project technical noun (STE rule 1.6), related to **Enable Control Strategy override**.
_Avoid_: manual value, custom value, correction

**Not clocked** (provisional):
A machine of a pasted blueprint that the import gives no row: it has no recipe, the site has no data for it, or the site
makes no clock for it (a crusher). A machine whose recipe a circuit wire sets gets no row either. But if the
blueprint names no recipe for it, the import asks for one, and the selected recipe gives the machine its row. The **Layout** draws it at its place, as a grey hatched
box with its reason, and the line of what is not read names it. Nothing selects or counts it.
_Avoid_: unclocked (the **Unclocked run** is another thing)

**Region** (provisional):
One of several parts of a build that the generator finds to be copies of each other, in the same machines, inserters and
belts. The **Layout** view tints each region. No source has the word for this: it is the project's own technical noun.
_Avoid_: zone, area, section (a **Section** is a different thing)

**Section**:
One piece of a build of the Layout view, cut at every belt the pieces share, that the user picks to clock alone. A pasted
blueprint opens as such a build. The field **Section to clock** lists the sections, and the Layout view draws the entities
that are left out in pale colors.
Not a **Region**: a region is a copy the generator finds, a section is what the user picks.
_Avoid_: part (for this meaning), piece (of a paste)

**Group**:
One or more machines that the user can select together within a section. Inserters join machines in a group.
A belt does not join groups. The group can also contain buffer chests and mining drills. Not a **Region**. Not a machine group used to calculate **Utilization**.
STE: GROUP (n), approved.
_Avoid_: unit

**Check**:
A test of a configuration that shows whether it can be clocked, without making any clocks. A noun only: "do a check of
the configuration" (STE: CHECK (n) approved, check (v) not approved). The button label **Check only** stays as the
site shows it. Not the game's **Check signal**.
_Avoid_: check (as a verb), validate, validation, run a simulation

**Assemble**, **install**, **put** (verbs):
Assemble a build. Install a clock on a build: the whole procedure, put the blueprint down, connect the wires, set
**Enable if**. Put the blueprint down. All three are approved in STE. The game says "place" for putting an entity in the
world; STE does not approve place (v).
_Avoid_: build (v), place (v)

**Research profile**:
A name and the final research numbers of one game, kept in the browser of the user: mining productivity in percent, the
inserter and bulk inserter capacity bonuses and the belt stack size bonus in items, and the productivity of each recipe
that has research, in percent. The keys have the game's names for the force's fields; the units are those of a
configuration, so 0.2 in the game is 20. A profile holds numbers, not technologies and levels. The user can change the
numbers of a profile and a machine can override them. A profile is made from a **Template** or from another profile.
_Avoid_: research level, technology set, preset

**Template**:
A research profile that the page ships, with fixed numbers, that the user cannot change, rename or remove. There are two:
**No research** (all numbers 0) and **All research**. All research holds mining productivity 30000 %, inserter capacity 3,
bulk inserter capacity 11 and belt stack size bonus 3. It holds 300 %, the most a recipe can have, for every recipe that
productivity research changes. A page without a chosen profile starts on All research. The user makes a profile from a template and uses
**Revert** to set its numbers back to those of the template.
_Avoid_: default (for a template), preset

## Lanes

A lane is the game's transport line: each belt has two. The facts of a lane are stated on it in the configuration
(`belts[].lanes[]`), and each one is optional. See [Lane ends](../../clock-generator/docs/belt-pickup/lane-ends.md).

**Supply rate**:
The items per second that come onto an input lane where it starts. The configuration's `supply_rate`. Without it,
the supply rate is the capacity of the lane: on a turbo belt with stacks of 4, 120 items per second. STE: SUPPLY (n)
and RATE (n), approved.

**Supply length**:
The belt before copy 1's pickup on an input lane, in tiles: from the middle of the first tile where the items come
onto the lane to the middle of copy 1's pickup tile. The configuration's `supply_tiles`. The run of the copies starts
the lane there, full, and a supply stop stops the items there. Without it, the lane starts 1 tile before copy 1's
pickup. STE: SUPPLY (n) and LENGTH (n), approved.

**Lane role**:
What the build does with a lane. **Input**: an inserter takes the item of the lane from it, and no inserter or drill
drops that item on it. **Output**: an inserter or a drill drops the item of the lane on it, and no inserter takes that
item from it. **Buffer**: inserters or drills drop the item on it, and inserters take the item from it. The generator finds the role from the
inserters and drills, item by item. The configuration does not state it. A lane with no item has the role of the other lane of
its belt. A project technical noun (STE rule 1.6): STE approves ROLE (n), and has no entry for lane.
_Avoid_: transport lane (a buffer lane)

**Lane end**:
What the items do at the downstream end of a lane: a **dead end**, an **infinite end**, or an **unknown end**. A
fact of the build: it does not change while the build runs. The configuration's `lane_end`, by its `kind`. A lane
that states no end gets one from its **lane role**. A project technical noun (STE rule 1.6): STE approves END (n), and has no entry for lane.

**Dead end**:
A lane end that stops the items. They stay on the lane until a hand takes them, so the lane is a standing queue. In the
configuration: `"lane_end": {"kind": "dead_end"}`. The end of an input or a buffer lane that states no end. A project technical noun (STE rule 1.6).

**Infinite end**:
The end of a lane that takes every item that reaches it, as an infinity chest does. On an input lane, the items that
no hand takes move along all the copies and then off the lane. In the configuration: `"lane_end": {"kind": "infinite"}`. The output
belt ends in an infinite end too. The end of an output lane that states no end, and the end of each export lane. A project technical noun (STE rule 1.6): STE has no entry for infinite.
_Avoid_: outlet, free outlet, passthrough

**Unknown end**:
The lane end of a lane when the configuration does not know its end. In the configuration:
`"lane_end": {"kind": "unknown"}`. The generator checks the clock as a dead end and as an infinite end. The clock must
hold under both. Only a pasted blueprint gives it, when the import cannot tell the end of a lane. It helps you find a
problem. It is never a default: a lane that states no end gets a dead end or an infinite end. The samples state the end
of each lane. STE: UNKNOWN (adj) and END (n), approved.

**Lane sharing**:
Whether all copies take from one lane, or each copy has a lane of its own. **Shared**: the inserters of every copy
take from the lane. This is the default. **Per copy**: each copy has its own lane. The generator checks the inserters
of one copy on it. The configuration's `sharing`: `shared` or `per_copy`. A project technical noun (STE rule 1.6).
_Avoid_: shared by copies, one per copy

**Flow direction**:
The direction in which a belt flows. Both lanes of a belt flow in the same direction. The configuration's
`flow_direction` on the belt: 0 north, 4 east, 8 south, 12 west. Without it, the generator checks the belt flowing in
each direction along the copies. The clock must hold in both. STE: FLOW (n), FLOW (v) and DIRECTION (n), approved.
_Avoid_: items move (for the way the belt flows)

**Near lane**:
The lane, 1 or 2, from which an inserter takes first, when its sink takes items from both lanes. At a side pickup
(the inserter is adjacent to the belt), it is the lane nearest the inserter. At a front pickup of an underground end,
no lane is nearer: the mirroring of the inserter selects the lane. Where both lanes carry the item that the
inserter takes, the near lane gives it first. The far lane gives it only when the near lane has none in reach. The
configuration's `source.near_lane`. A project technical noun (STE rule 1.6): STE approves NEAR (adj), and has no
entry for lane.

**Output belt**:
The belts from the output inserters of the copies to the infinite end. The configuration's `output_belt`: a side
belt, and stretches of belt in tiles. The run of the copies moves the stacks on it, and an output blockage shuts its
infinite end. A project technical noun (STE rule 1.6): STE approves OUTPUT (n), and has no entry for belt.
_Avoid_: output line (the game's `output_lines` are transport lines)

**Side belt**:
The belt that the output inserter of a copy drops on. It side-loads onto the output belt. The configuration's
`output_belt.side_belt`. A project technical noun (STE rule 1.6): STE approves SIDE (n), and has no entry for belt.

**Join**:
A belt lane that goes onto another belt: a side load, or the splitter. At an output blockage, the belt lane is blocked
from draining to the belt it joins. No configuration field has this name. A Factorio word, used as a technical noun
(STE rule 1.6): the splitter "Splits and/or joins transport belts' cargo 1:1." STE does not approve join (v): BOND.

**Target full**:
The game's status of an inserter, a mining drill, or a machine that puts down its own results, when it cannot drop: the
belt, chest or machine that it drops into has no room (`waiting_for_space_in_destination`). A mining drill can also show
it for one tick before it drops into a sink that has room. The site uses it in a reason next to **Underproduces**:
"Output swings blocked: target full". It is the reason when a join blocks the output swings of a copy. Not **Output
full**, the game's status of a machine whose own output is full. A Factorio word, used as a technical noun (STE rule
1.6): STE has no entry for target.

## Clocks

**Clock**:
One set of combinators the generator made for a build and checked in the simulator. Its counter counts on the game's
virtual signal **Clock**, a related use of the word. Control theory: the controlling system (IEC 351-49-02). The installed clock
is open-loop control, and its method is pulse-width modulation.
_Avoid_: potential clock, alternative, candidate, solution, controller (bare; the game's input controllers and
**Ghost controller**)

**Recommended clock**:
The clock the generator ranks first for a build. While generation runs, the site calls it **Best so far**: the clock
that would be recommended if generation ended now.
_Avoid_: selected clock (for the generator's first-ranked clock), the pick

**Selected clock**:
The clock the user has chosen to see and copy. It is the recommended clock until the user chooses another one.

**Rank**:
The place of a clock in the generator's order for a build. Rank 1 is the recommended clock. A project technical noun:
the game and STE have no entry for it.

**Blueprint**:
A group of entities saved by the game as a string. A blueprint of the build goes into the generator. A blueprint of a clock, with its wiring, goes into the game.
_Avoid_: export

**Sidecar**:
The Factorio mod that reads a build from the game. It is deprecated, and the site no longer reads its exports.

**Export**:
What the Sidecar mod does: it copies a build out of the game. The site no longer reads an export of the mod. Never the
way into the game, which is a blueprint. The game's word (**Export blueprint**).

**Recorder**:
A development Factorio mod that records every tick of a running build. Users never see it.

## Clock search

**Search planner**:
The decision process for one search. It uses the request, the evidence so far and the remaining budget
to choose the next task, decide what to keep and decide when to stop.
_Avoid_: strategy (for the whole search), planner (without context)

**Window proposal**:
The controls, enable window timings, period and routes for one build, ready for evaluation.
_Avoid_: stable clock (before verification), strategy (for the windows it produces)

**Verification plan**:
The trials and evidence required for a request at a given stage and for a given kind of window proposal.
_Avoid_: whatever the previous winner passed (as a rule for choosing trials)

**Optimization model**:
A versioned rule for deciding which of two comparable choices to prefer. It can compare keys in order
or use weighted counts. A model score measures neither search work nor game update time.
_Avoid_: Kepler (for a score), cost (without units)

**Clock occurrence**:
One appearance of a clock in a search, with its origin and evidence. Two occurrences can have identical
enable windows. A strategy name, a list index or a digest alone cannot identify an occurrence.
_Avoid_: strategy name (as an occurrence ID), list index (as an occurrence ID), digest (as an occurrence ID)

**Search work**:
The work the generator does to find a clock. Count simulator steps, search attempts and task dispatches
separately. Report elapsed generation time separately from these counts.
_Avoid_: generation time (for work counts)

**Game update time**:
The time Factorio takes to update the game state for one tick, measured in the game. Holding the setpoint
takes priority over reducing game update time.
_Avoid_: generation time (for a game update), model score (as a time measurement)

## Graph

**Graph edge**:
One inserter, mining drill, loader, or machine that puts down its own results, with one item that it moves from the node
it takes from to the node it drops into. An inserter carrying two items has two graph edges. A planner term: users never see it.
_Avoid_: edge (bare)

**Capacity group**:
The graph edges one inserter carries, which share its swings: together they cannot ask for more hands than the inserter
can swing.

**Shared source**:
A machine two or more inserters take from, whose output their enable windows must share.

## Strategies

**Strategy**:
One of several ways to do a job. The generator chooses the one that fits the case. This is the strategy pattern. The full form names the job (Enable Control Strategy, Belt strategy). The short form is used where the context is clear.

**Enable Control Strategy**:
How the clock controls one inserter or mining drill: the rule that places its enable windows. Each strategy is named after a practice with a similar timing problem. A router gives each entity its strategy. The site shows a strategy by its name, its tuning method and its selection.
_Avoid_: clocking strategy, clock type

**Belt strategy**:
How a belt works in the simulation: Normal or Export. It is not an Enable Control Strategy.

**Enable Control Strategy Router** (short form: **router**):
The rule above the strategies. It gives each inserter and mining drill of the clock an Enable Control Strategy. Or it gives the reason the entity stays always enabled. There are two: Direct and Coordinated Sources. An override other than Automatic decides the entity's control before any strategy.

**Direct**:
The router that gives every inserter and mining drill of the clock the one chosen strategy. An entity the strategy does not control stays always enabled, with its reason.

**Coordinated Sources**:
The router that gives the inserters of each source the enable windows of another clock of the build. A source is a machine, belt or chest that inserters take from. All sources use one period: that of the recommended clock, or of the next best-ranked stable clock on a shorter period where the clock composed on it ranks first. The generator sets the sources one at a time, from the output upstream. It keeps the setting with the smallest number of wakeups for the full clock. It is a router, not a strategy.

**Initial clock**:
The clock that a local choice of Coordinated Sources begins from. One clock maker makes it, for example `takt_swings_1`, `euclidean_swings` or `time_study_windows`. The recommended clock is always one. Each stable clock that ties its wakeups is another. The code's "stable part" is a stable clock of one maker. The two are not the same. A stable part is an initial clock only if it ties the recommended clock.
_Avoid_: starting clock, start (for this meaning; **Cold start** and **Backpressure start** mean the start of a build), starting point

**Refined clock**:
The clock that a local choice ends at. The local choice begins from an initial clock. It changes the setting of one source at a time and keeps each change that makes fewer wakeups. It stops when no change of one setting makes fewer wakeups. Each initial clock gives one refined clock. The generator then checks the best refined clock with all the copies.
_Avoid_: end clock, end, improved clock

**Enable Control Strategy override** (short form: **override**):
The setting that overrides the Enable Control Strategy of one inserter or drill (the configuration's `overrides.enable_control`). Automatic lets the generator choose the strategy. The site names the field **Enabled** and its dialog **Enabled override**. Always on and Clocked decide the control instead: the router then gives no strategy.
_Avoid_: enable rule, enable control

**Tuning method**:
How the generator finds the enable windows. Calculated: the windows come from the numbers of the build. Observed: the windows are drawn around what a simulator run of the build moves: the planning run, or for Time-Study Windows a run with the output windows active. In control theory this is tuning (Åström and Murray 10.3, p.302). Calculated is tuning from a model (feedforward, IEC 351-47-09). Observed is tuning from the response of the plant with no controller: the process reaction curve (Janert 2013, p.82).

**Selection**:
How the generator gets the clock of a strategy. One version: it makes one clock. Best of N versions: it makes N clocks. The simulation keeps the one with the fewest wakeups that holds. Found by search: it moves the windows through many placements in the simulator. It keeps the best one that holds.

**Unclocked run**:
A run of the build with no clock: all inserters and drills stay enabled. The generator watches what they do.

**Planning run**:
The run of the build that the generator plans a clock on. The controls of the plan enable the inserters and drills from the state of the machines, and the enable windows are read from what the run moves. No source has the word for this: it is the project's own technical noun.
_Avoid_: unclocked run (the run with all inserters and drills enabled)

**No clock**:
The result when the selected clock has no enable windows: its controls switch nothing, so every inserter and drill stays enabled, as in the **Unclocked run**. The site gives the rate of the unclocked run against the setpoint, where that run was checked, and no blueprint. Where no clock holds the setpoint and none is stable over it, such a clock comes after every clock with enable windows.
_Avoid_: free run, runs free, overshoot (a control term for a transient, IEC 60050-351 351-45-38), noop

**Primitive grouped**:
Round-Robin Polling with a shorter period: one output swing in a row, calculated straight from the numbers of the build. It is made when the usual period is too long, or when no other clock holds. It tries the same versions and keeps the best one that holds.

## Windows

**Enable window**:
The ticks of the period during which the clock makes the **Enable if** condition of an inserter or a mining drill true. A
stretch that runs over the end of the period is one enable window. **Enable if** is the game's name for the condition (2.1;
2.0 called it **Enable/disable**). Control theory: the manipulated variable (IEC 351-48-07), an on/off signal for each
inserter.
_Avoid_: wake window, active window, window (bare), enable range

**Item transfer** (short form: **transfer**):
One move of items from a source to a sink. An inserter makes it with one swing. A mining drill makes it with one drop. A
recycler puts its results down itself. A technical noun: STE does not approve transfer.
_Avoid_: placement (for an item transfer), transfer (as a verb), swing or hand (for a drill or a recycler)

**Source and sink**:
The source is where an item transfer takes items from. The sink is where it puts them. Each is an inventory or a belt lane.

**Inventory**:
A set of slots that holds items: a chest, or the input, output or fuel of a machine. A slot is a part of it. A belt lane
and a hand are not inventories.
_Avoid_: inventory (for a stock on a lane)

**Transfer plan**:
The swings of each inserter and the items of each drill in one period.
_Avoid_: swing plan

**Hand**:
The items that an inserter holds. It is the batch of one item transfer. Only an inserter has a hand. The game uses the word: the stack inserter's description says that inserters wait for
their hand to be full. A full hand is the most that the inserter holds of an item. A technical noun: STE has no entry.

**Hand size**:
The most items that the hand of an inserter holds. It comes from the type of the inserter and the research profile, and the user can set
another one. Not **Stack size**: on the site this is the number of items that lie on one another on a belt lane, the game's "belt stack size". The
game's own words for the hand size are "stack size bonus" and "inserter capacity".
_Avoid_: stack size (of an inserter), stack capacity

**Swing**:
One move of an inserter from its pickup to its drop. With it the inserter makes one item transfer. Only an inserter swings. The game's data names the arm swing of an inserter. A loss on a lane
is said in swings. It gives the swings that the inserter does not make. It compares them with its swings when no other copy
is on the lane. A technical noun: STE has no entry.
_Avoid_: a count of items or of crafts for a loss

**Missed swing**:
A swing that an inserter of a copy makes in the run of one copy alone and does not make in the run of the copies. A period
in which the inserter makes fewer swings than alone has as many missed swings. A project technical noun (STE rule 1.6).

**Checked lane**:
A lane that the copies share, as the result gives it for one clock: one row, with what the copies take or drop together
and its state. The row says that the lane holds (the verb). Or it says that a copy has missed swings on it
(**Swings missed on copy N**). The other states are **join full**, **takes less**, **rate fits** (it fits by its
rate), **not checked** and **not run with the copies**. On a clock that is not stable on a shared lane, a lane that
holds is **not the cause**. A project technical noun (STE rule 1.6).
_Avoid_: Short (as the label of a row)

**Room for one more hand**:
Ticks that the generator adds at the end of each enable window of an inserter. It adds them where the inserter takes
from a belt, dead end or not. They are the ticks that one more hand takes to fill at one lane stack a tick: 4
ticks for a hand of 16 from stacks of 4. On a lane, an empty space or a take upstream can start a hand later than
the generator planned. Without the room, the window closes on a hand that is not full. A side pickup of an item on both lanes of its belt gets no room. Its far lane gives what an empty space on
its near lane does not give. A project term, as the code says it (`laneHandRoomTicks`).
_Avoid_: belt slack, belt pickup slack, pickup slack, slack (bare)

**Output machine**:
A machine that makes the item of the setpoint. A build can have several output machines. A project technical noun (STE rule 1.6).

**Output swings**:
The swings that take the item of the setpoint out of an output machine, counted for each output machine. When the
setpoint is an item to destroy, the clock counts input swings: the swings that bring the item into the machine that
destroys it. A project technical noun (STE rule 1.6).
_Avoid_: hands brought in

**Output swings in a row**:
How many output swings the clock plans one after another for each output machine. The swings of one group can start in one enable window or in several.
This is the plan. The page shows the count only where every output inserter takes from the output machine itself, and the count is the same whole number for every output machine.
_Avoid_: crafting cycle, output cycle (for the count)

**Output cycle**:
The part of a period from one group of output swings in a row to the next. For an item to destroy, it runs from one group of input swings in a row to the next. For a fluid setpoint, it is one repeating span of the period for the planned fluid output. A period has one or more equal output cycles. If a machine needs a fraction of a swing in one output cycle, some output cycles have one swing fewer than the others, or no swing. STE: OUTPUT (n), CYCLE (n), approved.
_Avoid_: period part, part of the period, crafting cycle, cycle (bare)

**Swing count**:
The number of swings that an inserter makes one after another. It can be the count of any inserter. A project technical noun (STE rule 1.6).

**Setpoint swing count**:
The number of output swings in a row that the plan of a clock uses. It is one number for the whole build. The output swings in a row of an output machine can differ from it: if the output machines have unequal speeds, if a container stands at the output, or if the plan has a fraction of a swing. For a setpoint that is an item to destroy, it is the input swings in a row of each machine that destroys the item. If the rate does not hold, the generator tries lower counts. **Force Output Swings** or **Force Input Swings** sets it. Where the page shows the results of a whole clock, "swing count" alone means this count. The code's `terminal_swing_count`. A project technical noun (STE rule 1.6).
_Avoid_: terminal swing count

**Period**:
The time after which a pattern repeats, in ticks. The period of a clock is the time after which the whole clock starts again. It can include a fraction of a tick. The period has one or more equal output cycles. If a machine needs a fraction of a swing in an output cycle, some output cycles have one swing fewer than the others, or no swing.
Example: "Period: 128 ticks. Each output machine makes 4 output swings a period, 1 in a row." That period has 4 output cycles of 32
ticks.
_Avoid_: window cycle, window cycle time, periodicity, repeat interval, schedule length, LCM period, cycle (bare)

**Repeat every**:
The period of the enable windows of one inserter or mining drill. Empty: the period of the clock. The site's field in the
**Clocked** override; the configuration's `window_cycle_ticks`.

**Swings each period**:
How many swings an inserter makes in one period of the clock. It can be a fraction: 3/2 is 3 swings in 2 periods.
_Avoid_: swings each output cycle

**Repeat certificate**:
Evidence that a simulated clock's repeating state is safe for at least 10 hours at 60 UPS (2,160,000 ticks). Bit-equal state certifies at the first match. Only bonus bars on builds without modelled casting can differ, by at most `1e-10`, at most one tenth of the waiting bar's gap to payout. The signed drift readings across three repeats must span at most `2^-50`. With largest drift magnitude `d` and nearest payout threshold in its direction `m`, the bound is `max(0, (m - 1e-10) / d)` repeats. A drift without a steady sign uses the smaller margin. The certificate also records the two-sided bound and a rounding bound based on the last-place units of bonus additions. [Repeat certificate](repeat-certificate.md)

**Wraparound value**:
The N in the condition of a clock's counter (`signal-clock < N`): the counter counts 1 to N, then starts again at 1. It
is the period on a simple clock, and larger on a subtick clock or a clock with merged fuel clocks.
_Avoid_: counter length, period (for this number)

**Subtick clock**:
A clock whose period is not a whole number of ticks. The project's word since factorio-scripts PR #68; also
used by abucnasty's community.
_Avoid_: fractional clock

**Window edge**:
An enable window's opening edge (switched on) or closing edge (switched off). The only kind of edge users see.
_Avoid_: edge (bare)

**Opening edge**:
The tick an enable window switches its inserter on.

**Closing edge**:
The tick an enable window switches its inserter off.
_Avoid_: falling edge, switch-off edge

## Control

**Design loop**:
The closed loop of the generator. The generator proposes clocks. The simulator measures how the build responds to
each clock. The generator then ranks or changes the clocks. The loop runs offline, before a clock is installed. Control theory:
closed-loop control (IEC 351-47-01), used for design; Janert p.125.

**Open-loop control**:
Control whose action is fixed before it starts and does not use a measurement of the output. The installed clock is
open-loop control: it reads nothing from the build. Control theory: IEC 351-47-02; Janert p.15-16.
_Avoid_: feedforward (for the clock; Janert's meaning is wider than the IEC's), "the clock reacts", "the clock adjusts"

**Pulse-width modulation** (**PWM**):
The method of the clock. It switches each inserter fully on and off in a fixed pattern that repeats every period. The average work of each inserter then meets the setpoint. Intended discrete control, set by the design loop.
Control theory: pulse-width modulation (Wikipedia); Janert's split-time controller, p.110.

**Duty cycle**:
The share of the period during which the clock enables an inserter: the sum of its enable windows, divided by the
period. Not the utilization of a machine group.

**Full duty cycle**:
An inserter or drill whose item transfers take the whole period, or all of it but its window's offset. Its enable windows
would have a duty cycle of 1, so the clock leaves it always enabled.
_Avoid_: busy

**Oscillation**:
An unintended swing of the output or of a stock. The PWM pattern of the clock does not cause it: it repeats with a
different period, or it grows. Control theory: Åström and Murray 1.5; Janert p.42.
_Avoid_: "the clock oscillates" (for its normal switching)

**Stable**:
A clock is stable when it holds its setpoint at steady state. It also has recovery after every disturbance trial:
the build goes back to its rate by itself. Control theory: asymptotic stability (Åström and Murray 4.3), tested by the
disturbance trials, not proved. STE: STABLE (adj) approved; *stability* (n) is a technical noun.
_Avoid_: survives backpressure loss

**Utilization**:
The crafts a machine group must make, divided by the crafts it can make, in the same time. 1 means that the machines
never stop. The code's `Feasibility.utilizations` (`feasibility/utilization.ts`). A technical noun (STE rule 1.6): STE does not approve
utilization (n).
_Avoid_: machine duty, duty (bare)

## Starts

**Cold start**:
A start of a build with every machine, belt buffer and hand empty and the supplies full. The clock starts at the first
tick. The generator judges clocks from it only when `overrides.judged_start` is `cold`. The code's `cold_start`.
Control theory: a step response from rest (IEC 351-45-27; Janert p.82).
_Avoid_: empty start, unloaded start, cold startup

**Backpressure start**:
A start of a build in which every entity that can fill without the clock is full. The supply belts are saturated.
The machines that inserters without a clock fill, and their outputs, are full. The machines that only clocked inserters
fill are empty. A loop starts from its kick start. The clock starts at the first tick, when the **Clock
lock** is set to off. A user can always start a build this way. The generator judges clocks
from this start by default.
Control theory has no single term: a step response from a saturated initial state (Janert p.28, p.101-103).
_Avoid_: loaded start, warm start, full backpressure startup

**Kick start**:
The items put into each machine whose recipe makes its own ingredient (pentapod eggs), before its clock starts, so
that the loop can run: such a loop cannot fill by itself. A noun only: give the loop its kick start. A loop of
machines that only feed each other gets no kick start, and the generator cannot start it. The configuration's `kick_start_items`. Control theory: like integrator
preloading (Janert p.103).
_Avoid_: seed (the game's Yumako, Jellynut and Tree seed items, and the map seed), prime, bootstrap, kick-start (as a
verb)

**Backpressure**:
An inserter takes from a source: a belt lane, a machine or a chest. With backpressure, the source holds what the hand
needs at every swing. The inserter does not wait for items to be made or to arrive. Without backpressure, the inserter
cannot fill its hand in time. It then picks up less than a full hand. The two entries below are the belt case and the
machine case. A project technical noun (STE rule 1.6).
_Avoid_: backed-up, backed up

**Backpressure**, at a belt pickup:
The belt case of backpressure. The state of one lane at one tick: the lane in reach of the inserter is fully saturated
and does not move. A lane that is moving at that tick has no backpressure: the inserter waits for items to arrive. The
two lanes of a belt can be in different states. A lane can change its state from one tick to the next. A lane end is
not a state: it is a fact of the build.

**Backpressure**, at a machine:
The machine case of backpressure. When the inserter must pick up, the output slot of the machine holds a full hand. A
pickup of less than a full hand is not backpressure.

**Steady state**:
The condition after the startup duration. The build repeats the same pattern in each period, or in each whole
number of periods. For an on/off clock it is a periodic steady state: the output repeats, it is not
constant. A build with a loop may never repeat exactly: the generator then judges it on a sample of periods, and
does not prove the repeat. Control theory: Åström and Murray 5.3; Janert p.29, p.42.
_Avoid_: warm, warm state, settled (the game's *warm* is a temperature)

**Startup duration**:
The time from a start to steady state, in ticks or periods.
The start is a cold start or a backpressure start. Control theory: the initial transient; Janert p.8, p.103.
_Avoid_: startup period, startup (bare; the game's mod **Startup** settings), initial transient, transient phase

**Settling time**:
The time from a disturbance to recovery, in ticks or periods. Control theory: IEC 351-45-37; Janert p.93.
_Avoid_: settling time (for the startup duration)

**Warm-up**:
The periods that the simulator runs after a start and before it measures (`warmup_window_cycles`). It must be at least
as long as the startup duration.
_Avoid_: warm-up (for the startup duration of the build)

## Wakeups

**Sleep**:
The condition of an inserter that the game does not update until an alarm reaches it. An inserter in sleep is asleep. It
is on one or more wakeup lists. "Sleep" is a noun only: the inserter goes to sleep (the engine's `goToSleep`); the
inserter is in sleep. The game also uses "Sleep" for the keyboard's Sleep key, and "asleep" for segmented units: not
this meaning.
_Avoid_: awake, active, inactive, sleeping, idle

**Update list**:
The inserters the game updates every tick. An inserter leaves it when it goes to sleep, and comes back when an alarm
reaches it or the clock switches it on. The project's word; the engine says "linked" and `isActive`.
_Avoid_: active, awake

**Wakeup list**:
The inserters an entity alarms when something in it changes. An inserter in sleep is on the wakeup list of each entity
it waits on. The game alarms other entities the same way: any entity that puts its output straight into another
machine, like a mining drill or a recycler. The game's status **Target full** is "Used by inserters, mining drills, and
crafting machines using vector_to_place_result". The generator counts the wakeups of inserters only
([drills.md](../../clock-generator/docs/drills.md)), so **Sleep**, **Wakeup list**, **Wakeup** and **Alarm** are
defined for inserters. The game spells it "Wakeup list count" (debug tooltip) and `show-wakeup-lists` (debug setting).
_Avoid_: wake-up list, wake list, subscription

**Alarm**:
The signal an entity sends to the inserters on its wakeup list. The engine's word (`Inserter::alarm`, `deliverAlarm`,
`alarmWakeupList`, seen in the game's own symbols in profiler captures). A maintainer term: users never see it. Not the
programmable speaker's **Alarms** or the virtual signal **Alarm**.

**Wakeup**:
One time an alarm reaches an inserter in sleep. The game then checks whether the inserter can do something. This is
also true when the clock has switched the inserter off. The clock switching an inserter on is not a wakeup: it is counted
apart, as a signal. At a belt, the first step of the belt wakes an inserter that waits for items. The generator does not
yet count what wakes an inserter that waits for room at a belt, nor the crafts and launches of a rocket silo.
_Provisional_ (the switched-off case): observed at machines on three builds in Factorio 2.1.24, at a container only in
part; cost not measured. The cost of a wakeup at a container is not measured either.
_Avoid_: wake-up, wake up (as a noun)

**Ghost wakeup**:
A wakeup that does nothing. The clock switched the inserter off while it was in sleep on a wakeup list of a machine, a
container or a belt. The next alarm there reaches it, the inserter finds that it is disabled, and it goes to sleep again.
Over a container, an inserter that holds the part its drop left does drop again, also switched off.
_Provisional_: observed at machines on three builds in Factorio 2.1.24, at containers not checked,
at a belt only with an empty hand; cost not measured. Name kept until that is measured.
_Avoid_: ghost wake-up

## Recovery

**Supply stop**:
A time when one item stops arriving from the belts or chests of a build.
_Avoid_: starved, starvation (the game's word for biter spawners), input loss

**Output blockage**:
A time when one product of a build is not taken away. STE: BLOCKAGE (n), approved.
_Avoid_: jammed, jam, output loss

**Recovery**:
The clock goes back to its rate by itself after a supply stop or an output blockage. The term is the noun, and the site
can also say that a clock recovers. Control theory: the disturbance response (IEC 351-46-13).
_Avoid_: get back

**Disturbance**:
An input from outside that pushes the build away from its setpoint: a supply stop, an output blockage, or a
productivity bonus. On a shared lane, the other copies take items too. The gaps that their pickups leave are a
disturbance to one copy. A maintainer term: users read supply stop, output blockage, recovery and gap. Control theory:
IEC 351-48-08; Janert p.113, p.278. Not the runtime API's segmented units that investigate "a disturbance".
_Avoid_: backpressure loss

**Disturbance trial**:
A supply stop or an output blockage that the generator applies to each clock. The trials show whether the clock is
stable. The code's `disturbance_trial`.
_Avoid_: backpressure loss trial

## Statuses

The site gives each clock one status. It shows the status on the card of the selected clock. It also shows it as a
mark in the list of clocks, and in the **Status** column of the compare table. A stable clock has the status **Stable** (the entry **Stable**, under Control).
Each status below is a technical noun (STE rule 1.6). Write it as the site shows it. Do not use it as a verb in your
own text.

**Underproduces**:
The status of a clock that makes less than its setpoint. Next to it, the site gives the rate of the clock or the
reason. An example of a rate: "makes 180/s of 240/s". A project technical noun: the game and STE have no entry for
it. Do not write underproduce as a verb.
_Avoid_: Does not hold its rate (as the status), Misses the rate (as the status)

**Overproduces**:
The status of a clock that makes more than its setpoint. The site gives the rate of the clock next to it. The
generator accepts some rounded clocks as at their setpoint. They run at most 0.1% fast and do not have this status. A project technical noun: the game and STE have no entry for it. Do not write overproduce as a verb.

**Oscillates**:
The status of a clock that makes its setpoint on average, but not in each period. The output of one or more periods
is off the expected output by more than the tolerance of one hand. The output is an **Oscillation**: it repeats
with a period that the clock does not set. Next to the status, the site gives the periods that are off and the
expected output, for example "makes 432 then 144 items a period, 288 expected · repeats every 26 periods".
It gives the repeat only when the generator proves it. The boundary with **Steady state**: an output that repeats over
a whole number of periods is a steady state, and it is not constant. While each period is within one hand of
the expected output, the clock does not have this status. A project technical noun. Do not write oscillate as a verb
for the clock.
_Avoid_: Underproduces (as the status of a clock that makes its setpoint on average)

**No lane check**:
The status of a clock with no result from the check of the lanes its copies share. The clock holds its setpoint on one
copy. The copies were not run together, so no rate is known for them. Next to the status, the site gives the reason:
the generator cannot do this check at this time (a missing feature), or the check stopped with an error. The clock is
not stable. A project technical noun (STE rule 1.6).
_Avoid_: Underproduces (as the status of a clock whose shared lanes were not checked)

**Deadlock risk**:
The status of a clock that makes its setpoint in the simulator, on a build where a rocket silo, car, tank or cargo
wagon gets two or more different items. No inserter takes one of the items out, or a drill fills a rocket silo and the
generator cannot tell whether every item is used up. An item that is not used up may fill the container and stop the
build. The clock is not stable. The boundary with the note of the same name on two inserters that bring the same item:
that note does not change the status of a clock. A project technical noun (STE rule 1.6).
_Avoid_: Underproduces (as the status of a clock that makes its setpoint)

**No recovery**:
The status of a clock that holds its setpoint at steady state. After one or more disturbance trials, the clock has no
recovery. A project technical noun: STE has no entry for recovery.

**Start-dependent**:
The status of a clock that holds its setpoint from some starts only. The generator runs the other starts only if the
configuration has `overrides.check_start_dependence`. A project technical noun: STE has no entry for dependent.
_Avoid_: Depends on how it is started (as the status)

## Changes

**Blast**:
A run that generates every sample and fixture and hashes each clock, compared between two heads. A **zero-change
blast** is one in which no job moves.
_Avoid_: blast radius

**Impact**:
What a merged pull request could break, for whom, and whether it can be undone. A process term (STE rule 1.6), used in
the pull request templates, CONTRIBUTING.md and maintainer topics, never in the user map. Not the game's damage type
**Impact**; STE does not approve impact (n).
_Avoid_: blast radius, merge danger

**Area**:
The part of the clock generator a changelog entry is about: `simulation` (how the game is modelled), `generation`
(which clocks are found and which is recommended), `blueprint`, or `ui` (everything else the user sees on the page).

## Publishing

**Job**:
One unit of a GitHub Actions workflow, named under the workflow's `jobs:` key (`release`, `production`, `preview`,
`tests`). A maintainer term. STE does not approve job (n) (WORK); the game uses "job" for
construction robot work: not this meaning.
_Avoid_: work (for a job)
