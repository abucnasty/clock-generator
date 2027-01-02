---
$schema: urn:oasis:names:tc:dita:xsd:reference.xsd
id: layout-build
---

# Builds of the Layout view

A build of the Layout view is saved in format 3.0: a head, and one record for each entity. [Entity records](entity-records.md) says
what the file holds. This page says what the rows of such a build are, what an edit does to it, and when the page saves it.

The rows of the configuration are not in the file. The engine calculates them from the records at each read. The browser entry gives
`readStoredBuild` as `readLayoutBuild`, and `storedBuildOfPaste` as `layoutBuildOfPaste`. The rules below are in
`clock-generator/src/layout-build/`, and the edits are in `clock-generator/src/build/edits/`.

## Example

This example is shortened. A build must have each entity that a number names, and each bonus that a configuration has.

```json
{
  "format": "3.0",
  "name": "Gears",
  "setpoint": { "item": { "name": "iron-gear-wheel", "quality": "normal" }, "items_per_second": { "numerator": 20, "denominator": 3 }, "copies": 2, "copy_offset": { "x": 0, "y": 9 }, "counts": "made" },
  "research": { "profile": "All research", "template": "all-finite-research", "bonuses": { } },
  "advanced": { "setpoint_swing_count": 2, "search_for_fewer_wake_ups": true, "judged_start": "cold" },
  "section": { "entities": [1], "product": { "name": "iron-gear-wheel", "quality": "normal" } },
  "blueprint_version": 562954248388608,
  "entities": [
    { "kind": "machine", "prototype": "assembling-machine-3", "entity_number": 1, "position": { "x": 1.5, "y": 1.5 }, "number": 1, "recipe": "iron-gear-wheel", "overrides": { "crafting_speed": 5 } },
    { "kind": "inserter", "prototype": "stack-inserter", "entity_number": 13, "position": { "x": 1.5, "y": -0.5 }, "number": 1, "circuit_set": { "filters": [] } },
    { "kind": "belt", "prototype": "turbo-transport-belt", "entity_number": 31, "position": { "x": 0.5, "y": -1.5 }, "direction": 4, "number": 1,
      "lanes": { "1": { "item": { "name": "iron-plate", "quality": "normal" }, "supply_rate": 12 }, "2": { "item": null } } }
  ]
}
```

When a section has both `entities` and a `product`, and the section makes more than one product, the engine does not use
`setpoint.item` to find the rows. If the section offers no choice, the engine uses `setpoint.item` and not `product`.

## Where each setting is

A record has what the blueprint can hold by the name that the game has for it, and what only the user can state in fields of its own.

| Setting on the page | Where it is |
| --- | --- |
| Setpoint, copies, copy spacing | `setpoint` |
| Research | `research` |
| Speed, productivity and energy use of a machine | `overrides`. Without it, the engine calculates speed and productivity from modules, beacons and research |
| Fuel of a machine | `fuel` |
| Machine type, machine quality, modules | `prototype`, `quality`, `modules` |
| Recipe and its quality | `recipe`, `recipe_quality`. `circuit_set.recipe` when a circuit set it |
| Inserter type and quality | `prototype`, `quality` |
| Hand size of an inserter | `override_stack_size` |
| Filters of an inserter | `use_filters`, `filters`, `filter_mode`. `circuit_set.filters` when a circuit set them |
| **Enable control** of an inserter or a drill | `overrides.enable_control` |
| What an inserter takes from and drops into | Follows from the positions |
| Pickup type and near lane | Follows from the positions |
| **Front-end supply** | `front_end_supply`. Without it, the import assumes `kept_fed`, unless the build itself fills the belt |
| Drill type | `prototype` |
| Ore of a drill | `ore` |
| Speed bonus and productivity of a drill | `overrides` |
| Target of a drill or a recycler | Follows from the positions |
| Belt type | `prototype` |
| Item, supply rate, lane end, sharing, stack size and secondary setpoint of a lane | `lanes`, by the number of the lane |
| Flow direction of a belt | `flow_direction` |
| Strategy of a belt | Follows from `secondary_setpoint` |
| Chest type | `prototype` |
| Usable slots of a chest | `bar` |
| Item of a buffer chest | Follows from what goes into the chest |
| Items of an infinity chest | `infinity_settings` |
| Requests of a requester chest | `request_filters` |
| Wagon quality, slot filters of a wagon | `quality`, `inventory` |
| Contents of a car, a tank, a cargo wagon or a rocket silo | `contents` |
| Speed and productivity of a rocket silo | `overrides` |
| **Cargo is taken out continuously** of a rocket silo | `remove_cargo`. Without it, the import decides |

A stated value replaces the one that the engine calculated. Where the import uses, drops, or holds back a stated value, it marks it in `src/import/stated-marks.ts`, and `src/resolve/result.ts` gathers those marks into one `stated` list on the read (discarding marks from rejected solves and earlier tries).

Each entry in `stated` has its `state` (`used`, `unused`, or `waiting`) and its `calculated` value:

- `{ kind: "calculated", value }` when the import has a calculated value behind the override. `value: null` means the import states nothing here (for example, no override on the row). For a belt or lane field, one statement is the whole belt line's field, so each tile carries the value obtained when that field is cleared on the line.
- `{ kind: "none" }` when no calculated value is known (for example, flow fields `item`, `ore`, `fuel`, `contents`, circuit answers, blocking-question answers, belt conflicts, or `unused` statements). The one exception to single-clear equality is a stated `lane_end` while a `secondary_setpoint` of the same lane is in force (stated and agreed on by the tiles of the belt): it has `{ kind: "none" }` (carrying or held back, used or unused), because a secondary setpoint replaces `lane_end` on a carrying row. When joined tiles disagree on the secondary setpoint, none is in force, so the calculated `lane_end` is named and equals the read without the stated `lane_end`.

When a stated value causes the import to leave an entity out (for example, a bonus, `enable_control`, `ore`, or belt statement on a drill onto a belt, or lanes stated as empty), that value counts as `used` and the entity's note names every cause in that stage in `reason` (for a belt drill, also research, modules, beacons, or multiple copies when those would still leave it out without the stated value). Belt drills are checked in three stages — before flows (`enable_control`, belt and lane statements, speed bonus, productivity, lane 2 stack size, copies), the drill's `ore` in flows, and lane items after the rows are built — so a cause of a later stage shows only once every earlier stage has none. When an entity appears in both the whole build and the chosen section, the state from the chosen section wins. `unused` on the read holds the `unused` entries of `stated`.

Each read gives one of two results:

- `status: "ready"`, with `config` ready for the planner (and no `missing`).
- `status: "partial"`, with `missing` naming every open blocker (missing setpoint item, blocking question, belt conflict, circuit recipe, requester or silo blocker, paste cause, or stated contradiction) and no `config`.

A blueprint does not show if a belt stays full. For a pickup from the last tile of a straight belt, from in front, the import
assumes `kept_fed` and gives the note `default:front-end-supply`. It assumes nothing when the build itself fills that belt. The
engine then asks for the supply. When a record states `front_end_supply`, the reader uses its value and removes the note.

## Belts

What is stated for a belt is on one tile and applies to the whole belt. `lanes` has the two transport lines of the tile as `"1"` and `"2"`, as in the question keys of the import. They are not the positions in `lanes` of the row: `lane_lines` of the layout line
gives those.

A statement can move to another tile of the same belt, and its meaning stays the same. An edit does this when it
removes the tile, or moves it away from its belt. See [Belts in an edit](#belts-in-an-edit).

When two belts are joined, their tiles can state different values for one field. The reader then uses none of the values. It gives a
question of the kind `belt-addition`, with each value and its tiles. There is no configuration until they agree.
The same value on more than one tile is not a conflict.

`item` replaces the item that the engine finds on the lane, and `null` makes the lane empty. `sharing` applies to one lane. With more
than one copy, the engine asks for the sharing of a belt until both lanes state it, unless the blueprint shows it.

A statement on a splitter applies to the splitter only, because the import makes each splitter a line of its own.

### What can be on a tile

The reader gives, for each tile of a belt, the items that can be on lane 1 and on lane 2 (`lanes` of `belt_tiles`). The page draws
them. They say where an item can be, not what is there at a moment, and no row, question or clock uses them.

- **Lane that the build fills**: an inserter or a drill puts the item there. The item is on the tiles from the drop on, through
  bends, underground belts, splitters and side loads, and not before the drop.
- **Lane that something outside the build fills**: the item is on the whole belt from its start. It is also on the belts and splitters
  before and after it that have no row.
- **Lane with a stated `item`**: only that item is on the lane. If a drop in the build brings it, it starts at the drop. If not,
  it is on the whole belt. With `null`, the lane is empty.
- **Empty lane**: `items` is empty.
- **Lane with an open question about its item**: `items` is empty and `not_known` is `true`, on the whole belt.
- **Drop whose item the engine cannot read**, for example from a recycler: `not_known` is `true` from the drop on. `items` can then
  still have the items of other drops.

The lane is that of the tile itself. After a side load, an item can be on the lane with the other number than in the row of the
belt. A splitter has its two lanes once, for both halves.

An item can leave a splitter at both outputs, also when the splitter has a priority. If the splitter has a filter and an output
priority, an item that matches the filter leaves only at the priority output, and all other items leave only at the other output.
If a circuit can change the splitter, or if the engine cannot read the filter, the items can leave at both outputs. The rows do
not use the filter, so a row can name an item that cannot get to the belt.

The code is in `belt-lanes.ts`. It uses the drops, the lanes and the paths that the import finds.

## Numbers

`number` of a record is the number of a machine, drill, inserter, chest or belt, from 1 to 1,000,000, so that "Inserter 5" stays the same
inserter after a save. Each tile of a belt has the number of its belt.

The rule: a number depends only on the entities and the stored numbers, and all is numbered before the first question.

The reader makes one table of the numbers, completes it, and uses it for the rows, the picture and the questions. It gives the table
back as `numbers`, and `withReadRecords` puts it into the records.
An open question, an answer, the section and the setpoint do not change it. An entity has its number also while it has no row.

- **First numbers**: when none is stored, each list counts from 1 in the order of the entity numbers. The belts that no inserter
  takes from or drops onto come after the other belts, because they never have a row. Such a belt can be a splitter between two
  belts, which is a belt of its own, or a belt that only a drill or a loader feeds. A belt that waits for an answer has a number
  and no row, so there can still be a gap between the numbers of the rows.
- **New entity**: an entity without a number gets the highest number of its list plus 1. All stored numbers of the list count for the
  highest number. If the highest number is 1,000,000, the entity gets the lowest free number.
- **Removed entity**: its number goes with its record. It is used again only if it was the highest. This is a limit of the format: the
  build does not keep the highest number of the past.
- **Two entities with one number**: the one with the lower entity number keeps it. The other one counts as new.
- **Joined belts**: the belt gets the lowest number that it keeps.
- **Cut belt**: the belt with the lowest entity number among the tiles with that number keeps it. Each other belt gets
  a different number of its own tiles if it keeps one. If not, it counts as new.
- **Tile that an edit moves away from its belt**: the edit removes its number, so the number stays with the tiles that did not
  move, also where the moved tile has the lowest entity number.
- **Second read**: the completed numbers give the same numbers again.

The rows are in the order of the entity numbers, as for a paste, also where their numbers are not.

The import of a paste numbers only the rows, from 1. A build can thus have other numbers than its paste: a machine with no recipe
has a number and no row, and a section has the numbers of the whole build. The rows are the same but for the numbers.

The numbers can have an effect on which clock the generator finds. It puts the inserters in the order of their numbers as text, so 10
comes before 9, and in the game that order decides which of two inserters goes first. Each clock is correct for its own
blueprint. But the same layout with other numbers, for example after an inserter was added, can get another clock.

## Edits

An edit is a function that takes a build and gives a new one. It never changes the build that it gets. It runs on the main
thread of the page and calculates no rows, so the page can show the result at once. The page then reads the new build
in its worker.

An edit gives one of two results:

- `edited`, with the new build, the entity numbers of what it placed (`placed`), and what it did to the statements of belts
  (`belt_notices`)
- `refused`, with a code, one sentence for the user and the entities that it is about. For `occupied` it also has the tile.

The page gives each edit the `EditData`: the size, belt speed and module slots of each entity, the modules that it takes,
and the reach of an inserter. `editDataOf` makes it from the game data in the worker. It is plain JSON.

`inserterEndsIn` tells which entities an inserter would take from and drop into before it is placed. It uses the same rule as
the import (`endFinderOf`), so the page shows what the read finds after the edit.

`editInOneStep` makes one edit of several. They run one after the other, and each one gets the entity numbers that the earlier
ones placed. The numbers and the notices are those of the whole step, so a notice follows its value to another tile. If one is refused, nothing changes, and `edit` tells which one. The page stores one build, so it is one step of **Undo**.

A new entity gets the highest entity number of the build plus 1. It is refused where that number would be too large to be exact. An entity that an edit places, moves, turns, copies or
renames must stand on free tiles of the grid. Two entities that overlap in the pasted blueprint do not block each other.
Cars, tanks and wagons are not on the grid, so their collision boxes are compared. As in the game, a car or tank can stand on belts
and rails but not on another entity, and a wagon collides only with other vehicles. An edit does not check that a wagon is on a
rail. An entity that has no size in the game data, such as a pole, counts with the
smallest size that its position allows.

A removed entity takes with it its record, its wires, and its places in trains and
schedules. A copy gets all that the record of the original has and the wires between the copied entities. It
gets no number.

### Belts in an edit

A statement stays on its tile. When the tile is removed, it goes to the nearest tile of the same belt. The other rules
are for a belt that does not stay whole:

- **Cut belt**: each belt that is left keeps all that was stated. It is stated again on the tile nearest to where it was.
- **Repeated rates**: a `supply_rate` or a `secondary_setpoint` is about one place on one belt. After a cut it is stated more than
  once. The edit gives a `repeated` notice for each new one, so that the page can ask the user to look at it.
- **Lane end**: a `lane_end` is not repeated. It goes to the belt that has the last tile of the old belt. The engine calculates
  the `lane_end` of each other belt, and the edit gives a `calculated` notice for it. If the old belt has no single last tile,
  as in a loop, or that tile is removed, `lane_end` stays where it is.
- **Tile turned or moved that still connects to its belt**: nothing changes. It keeps what is stated on it.
- **Belt moved in part**: the tiles that did not move keep all that was stated, but `lane_end` goes with the last tile. The moved
  tiles, and copied tiles, take the rest along by the same rules, but not a field that their new belt already states. A copy of the
  last tile also gets the `lane_end`, with a `repeated` notice.
- **Copy of a whole belt**: it keeps all that was stated, also where it joins another belt. A copy that makes its own belt longer
  states nothing new.
- **Belt moved as a whole**: its statements stay on it, also where it joins another belt.
- **Joined belts**: each keeps what it states. A conflict is a question of the reader and never a refusal.
  `setBeltAdditions` answers it: it states a field on one tile and removes it from the other tiles of the belt.
- **Reversed belt**: lane 1 and lane 2 change places, because each side of the belt keeps its items. `flow_direction` turns
  around. A belt that a second belt joins has no single way back, and the edit is refused.

`flow_direction` turns with tiles that are turned as a group.

### Section and numbers in an edit

When the last entity of `section.entities` is removed, the edit removes `section` and gives `section_lost`. Without this word to
the user, a selected section would become the whole blueprint. `withWholeSection` puts all machines, drills, chests and inserters
that belong to the selected entities into the list. If the user then removes one of them, the others stay selected.

An edit gives no numbers. The next read does. The page has one duty here: it applies a read only if it is a read of its current
build. It then stores the numbers in the records of that build and shows the rows. It drops every other read, with its rows and
its numbers. So each number that a read showed is in the build before the next edit.

One limit stays. After two quick edits, the first one has no read. **Undo** can go back to it, and an entity that is new in it can
then get another number than the user saw. An entity that was in a build with a read keeps its number.

A new entity can get the entity number of a removed one. It does not get its row number, because that went with the record.

A belt keeps its number while a tile of it stays. A tile that is moved away from it gets another number. A belt that other tiles
are moved to keeps its own number.

## The build on the page

The page keeps the build itself and saves it at each edit, before it is read. The rows come from the last read. The page saves no
rows, and an edit of a row alone changes nothing. The code is in `clock-generator-ui/src/utils/configForm/layoutForm.ts`,
and the requests to the worker are in `clock-generator-ui/src/worker/layoutTypes.ts`.

- **Results**: they are out of date from the edit on, not from the read on. **Generate** waits until the read is there. When
  **Undo** gives back the build that the clocks are for, they are valid again after its read.
- **Undo and Redo**: each step is the whole build. The page keeps the last 100 steps until the build is closed or
  the page is loaded again. The numbers that a read adds are not a step, nor is a record that the read made
  a known kind because the game data has its prototype now.
- **Read that fails**: the page keeps the build, says that it could not read it, and offers to read it again. No answer in 30 seconds
  counts as a failure. **Generate** then also starts the read again.
- **Another tab**: the page writes a build once for each change by the user. On its own, after a load, a read or a fallback to the
  defaults, it writes only when the browser still holds the text that this tab last loaded or saved. The browser has no lock between
  tabs, so two saves in the same moment can still replace each other. A text that another tab saved and that this version refuses
  is not loaded. The page says why and offers the text as a download. The next edit is saved as a new build.
- **Setpoint that is half typed**: the build keeps its last valid setpoint. A reload, a copy and a file have that one.
- **File**: a file is not opened over an edit or a new name that the user gave while the page read the file. The page says so.
- **Name**: the list of builds holds it, and the saved build does not. A saved file has it in `name`. When a file with a name is
  opened, the build gets that name.

## Saved builds that do not open

The page does not open a saved text that is no JSON, or that has another format than the one of the Layout view. It sees that from
`format` alone, in `clock-generator-ui/src/utils/formatProblem.ts`. Format 2 is refused there, although the engine and the command
line still read it. The reader in the worker refuses the other texts that do not open.

Such a text stays in the browser byte for byte until the user clicks **Remove**. `savedTexts.ts` in
`clock-generator-ui/src/features/configuration/build` is the only code that writes or removes the text of a build:

- The page writes to the key of a build only while the key holds nothing, or a text that is known to open. A text that the reader has not
  answered for yet is not known to open.
- When the key holds a text that does not open, the open build is saved under a new key, and both are in the list.
- When the reader has not answered yet for what another tab saved over the open build, the edit waits and the page says that it is not
  saved (`useOtherTabText.ts`). It is saved over the text once the reader answers that it opens. After a failed check, the next edit asks
  again.
- A save that comes later than its edit writes only while the browser holds exactly what it held at the edit, and only
  when the page had told of that by then. This applies to an edit
  that waited for the reader, to an edit that did not fit until **Remove** made room, and to a conversion. When another tab saved or
  deleted the build since, nothing is written, and the edit stays on the page under the warning about that change.
- A message that goes away never changes what the page knows. Closing or replacing the conflict warning while the last edit is not
  saved keeps the conflict, so leaving the build still refuses to drop the edit and shows the warning again with
  **Load the other tab's version**, and a late answer acts as if the warning still stood. Pressing **Load the other tab's version**
  gives up an edit's pending wait so a late answer does not overwrite what the user chose to load. When a check fails while an edit
  waits and no conflict warning is on the page, the page shows the warning again.
- **Delete build** does not remove a text that is not known to open, or one that another tab saved after the click. The message says that the version of the other tab stays.
- **Remove** writes the list first and then removes the text, because a shorter list always fits. From then on the memory of this page
  has the text (`useRefusedBuilds.ts`), and **Your builds** still shows the build in its place, with **Undo** and **Download**. Only an
  **Undo** that saved the build again, or leaving the page, ends that row. The saved list does not have it, and no other tab shows it.
- **Undo** writes only to an empty key. When another tab saved there, the removed build comes back under a new key. When there is no
  room, the row stays and says so, and the user can click **Undo** again. The message after **Remove** has the same **Undo**, and any
  other message can replace it.

`clock-generator-ui/src/app/refusedBuilds.test.ts` tests this against full storage, blocked storage, a list that is read only, and other tabs.

## What the reader refuses

The reader never throws. It gives `refused` with one sentence, and with the path of the field if there is one. [Entity records](entity-records.md) has
the rules. It gives `problem` when the import has a problem with the entities. An example is `no-entities` for a build with none.

## Compare two versions

`node scripts/saved-builds.js record <file>` in `clock-generator/` saves each sample blueprint, and builds with edits, as the page does, opens
them again and writes their rows and clocks to a file. `CLOCK_GENERATOR_ROOT` names the `clock-generator/` of another built checkout to
record. `node scripts/saved-builds.js compare <before> <after>` names each difference. Do both before you merge a change to the
records, the reader or the edits.
