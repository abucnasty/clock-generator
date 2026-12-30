---
$schema: urn:oasis:names:tc:dita:xsd:reference.xsd
id: layout-build-format
---

# Layout build format

A saved build in format 3 has two parts: a blueprint, and what the user added to it. The rows of the configuration are not
in the file. The engine calculates them from the two parts at each read.

The code is in `clock-generator/src/layout-build/`. `readLayoutBuild` reads a build. `layoutBuildOfPaste` makes one from a
pasted text. `layoutBuildFormatProblem` tells if a value has this format, and loads no other code. The functions in `edits/`
change a build. See [Edits](#edits).

## Example

This example shows each field. Its blueprint and its `bonuses` are shortened. A build must have each entity that a number
names, and each bonus that a configuration has.

```json
{
  "format": 3,
  "name": "Gears",
  "blueprint": { "item": "blueprint", "version": 562954248388608, "entities": [ { "entity_number": 1, "name": "assembling-machine-3", "position": { "x": 1.5, "y": 1.5 }, "recipe": "iron-gear-wheel" } ] },
  "setpoint": { "item": { "name": "iron-gear-wheel", "quality": "normal" }, "items_per_second": { "numerator": 20, "denominator": 3 }, "copies": 2, "copy_offset": { "x": 0, "y": 9 }, "counts": "made" },
  "research": { "profile": "All research", "template": "all-finite-research", "bonuses": { } },
  "advanced": { "terminal_swing_count": 2, "search_for_fewer_wake_ups": true, "judged_start": "cold" },
  "section": { "entities": [1], "product": { "name": "iron-gear-wheel", "quality": "normal" } },
  "additions": {
    "entities": {
      "1": { "crafting_speed": 5, "productivity": 40, "energy_consumption_bonus": 80, "fuel": { "name": "coal", "quality": "normal" } },
      "9": { "recipe": { "name": "iron-gear-wheel", "quality": "normal" } },
      "12": { "enable_control": { "mode": "ALWAYS" }, "front_end_supply": "kept_fed" },
      "13": { "filters": [] },
      "20": { "ore": { "name": "iron-ore", "quality": "normal" }, "speed_bonus": 1.5 },
      "24": { "contents": [ { "slot": 1, "item": { "name": "iron-plate", "quality": "normal" }, "count": 10 } ] },
      "26": { "remove_cargo": false },
      "36": { "output_end": "shut" }
    },
    "belts": {
      "31": { "flow_direction": 4,
              "lane_1": { "item": { "name": "iron-plate", "quality": "normal" }, "supply_rate": 12, "lane_end": "dead_end", "sharing": "shared", "stack_size": 4 },
              "lane_2": { "item": null } },
      "41": { "lane_2": { "export_rate": 2 } }
    }
  },
  "circuit_set": { "9": ["recipe"], "13": ["filters"] },
  "numbers": { "machines": { "1": 1 }, "drills": {}, "inserters": { "12": 1 }, "chests": { "24": 1 }, "belts": { "31": 1, "32": 1 } }
}
```

## Fields

`format`, `blueprint`, `setpoint` and `research` are necessary, and `format` is written first. The other fields can be left out,
unless the table says that a field is necessary.
Each key of `additions.entities`, `additions.belts`, `circuit_set` and `numbers` is an `entity_number` of the blueprint.
An item is `{ "name", "quality" }`.

| Field | Type | What it is tied to |
| --- | --- | --- |
| `format` | `3` | The file |
| `name` | text | The build |
| `blueprint` | JSON | The inner `blueprint` of a blueprint string, as plain JSON. See [The blueprint](#the-blueprint) |
| `setpoint.item` | item or `null`; necessary | The product of the build. There is no configuration while it is `null`, or while a cause that blocks a paste is open |
| `setpoint.items_per_second` | number or fraction; necessary | All copies together |
| `setpoint.copies` | whole number, 1 or more; necessary | The build |
| `setpoint.copy_offset` | `x` and `y` in tiles | The distance to the next copy. When it is left out, the engine uses the distance that it finds in the blueprint |
| `setpoint.counts` | `made` or `destroyed` | The rate |
| `research` | `profile`, `template` and `bonuses`, as in a configuration | The build |
| `advanced` | `terminal_swing_count`, `search_for_fewer_wake_ups` and `judged_start` | `overrides` of the configuration |
| `section.entities` | list of entity numbers | The selected section. All entities stay in the blueprint |
| `section.product` | item | With `entities`, a product of that section. Without them, the product whose section the engine finds |
| `crafting_speed`, `productivity` | number | A machine or a rocket silo. `productivity` also for a drill |
| `energy_consumption_bonus` | number | A machine |
| `fuel` | item | A machine that burns fuel |
| `recipe` | item | A machine whose recipe a circuit set |
| `filters` | list of items; empty for no filter | An inserter whose filters a circuit set |
| `enable_control` | as in a configuration | An inserter or a drill |
| `front_end_supply` | `kept_fed`, `moving` or `drained` | An inserter that takes from the last tile of a straight belt, from in front |
| `ore` | item | A drill |
| `speed_bonus` | number | A drill |
| `contents` | list of `slot`, `item` and `count` | A car, a tank or a cargo wagon |
| `contents` | list of `item` and `count` | A rocket silo |
| `remove_cargo` | `true` or `false` | A rocket silo. `true`: something takes the cargo out all the time. `false`: the cargo stays, also where the import found that it is taken out |
| `output_end` | `drain` or `shut` | An underground entrance with no exit, on an output belt |
| `flow_direction` | 0, 4, 8 or 12 | A belt |
| `lane_1`, `lane_2` | the fields below | A transport line of the tile. See [Belts](#belts) |
| `item` | item, or `null` for an empty lane | A lane |
| `supply_rate` | items per second | A lane that something outside the build supplies |
| `lane_end` | `dead_end`, `infinite` or `unknown` | A lane without an `export_rate` |
| `sharing` | `shared` or `per_copy` | A lane |
| `stack_size` | whole number | A lane |
| `export_rate` | items per second | A lane that machines outside the build take from |
| `circuit_set` | list of `recipe`, `filters`, `requests` and `enabled` | An entity. See [Circuits](#circuits) |
| `numbers` | a table for each of `machines`, `drills`, `inserters`, `chests` and `belts` | The number of an entity. See [Numbers](#numbers) |

The fields from `crafting_speed` to `output_end` are in `additions.entities`. The fields from `flow_direction` to
`export_rate` are in `additions.belts`.

When a section has both `entities` and a `product`, and the section makes more than one product, the engine does not use
`setpoint.item` to find the rows. If the section offers no choice, the engine uses `setpoint.item` and not `product`.

## The blueprint

The blueprint keeps all that the game or a mod wrote: tiles, tags, label, description, unknown fields and unknown entities.
The engine reports the entities that it does not read, as for a pasted blueprint.

Only circuits are not in it. `layoutBuildOfPaste` removes the combinators, the circuit wires and each `control_behavior`.
The reader ignores them if they are there.

## Circuits

A circuit can set a recipe, filters or requests. Without the circuit, the engine would calculate different rows. `circuit_set`
names these entities:

| Value | The pasted blueprint had |
| --- | --- |
| `recipe` | A circuit wire and `set_recipe` |
| `filters` | `circuit_set_filters` |
| `requests` | A circuit wire and `set_requests` |
| `enabled` | A pump with a circuit wire and `circuit_enabled`, or an `ee-infinity-loader` with any `control_behavior` |

A `set_recipe`, `set_requests` or `circuit_enabled` with no circuit wire does nothing in the game, and the build does not keep it.
There are two effects: the import gives no note for it, and copies that differ only in it count as equal.

## Where each setting is

An addition holds only what the blueprint cannot hold.

| Setting on the page | Where it is |
| --- | --- |
| Setpoint, copies, copy spacing | `setpoint` |
| Research | `research` |
| Speed, productivity, energy use and fuel of a machine | Addition. Without it, the engine calculates speed and productivity from modules, beacons and research |
| Machine type, machine quality, modules | Blueprint: `name`, `quality`, `items` |
| Recipe and its quality | Blueprint: `recipe`, `recipe_quality`. Addition only when a circuit set it |
| Inserter type and quality | Blueprint: `name`, `quality` |
| Hand size of an inserter | Blueprint: `override_stack_size` |
| Filters of an inserter | Blueprint: `use_filters`, `filters`, `filter_mode`. Addition only when a circuit set them |
| **Enable control** of an inserter or a drill | Addition |
| What an inserter takes from and drops into | Follows from the positions |
| Pickup type and near lane | Follows from the positions |
| **Front-end supply** | Addition. Without it, the import assumes `kept_fed`, unless the build itself fills the belt |
| Drill type | Blueprint: `name` |
| Ore, speed bonus and productivity of a drill | Addition |
| Target of a drill or a recycler | Follows from the positions |
| Belt type | Blueprint: `name` |
| Item, supply rate, lane end, sharing, stack size and rate of a lane | Addition |
| Flow direction of a belt | Addition |
| Strategy of a belt | Follows from `export_rate` |
| Chest type | Blueprint: `name` |
| Usable slots of a chest | Blueprint: `bar` |
| Item of a buffer chest | Follows from what goes into the chest |
| Items of an infinity chest | Blueprint: `infinity_settings` |
| Requests of a requester chest | Blueprint: `request_filters` |
| Wagon quality, slot filters of a wagon | Blueprint: `quality`, `inventory` |
| Contents of a car, a tank, a cargo wagon or a rocket silo | Addition |
| Speed and productivity of a rocket silo | Addition |
| **Cargo is taken out continuously** of a rocket silo | Addition. Without it, the import decides |

An addition replaces the value that the engine calculated. If an addition has no effect, the reader names it in `unused`.
An example is a speed for an entity that has no row.

A blueprint does not show if a belt stays full. For a pickup from the last tile of a straight belt, from in front, the import
assumes `kept_fed` and gives the note `default:front-end-supply`. It assumes nothing when the build itself fills that belt. The
engine then asks for the supply. When an addition states `front_end_supply`, the reader uses its value and removes the note.

## Belts

An addition for a belt is on one tile and applies to the whole belt. `lane_1` and `lane_2` are the two transport lines of the tile, as
in the question keys of the import. They are not the positions in `lanes` of the row: `lane_lines` of the layout line
gives those.

An addition can move to another tile of the same belt, and its meaning stays the same. An edit does this when it
removes the tile, or moves it away from its belt. See [Belts in an edit](#belts-in-an-edit).

When two belts are joined, their tiles can state different values for one field. The reader then uses none of the values. It gives a
question of the kind `belt-addition`, with each value and its tiles. There is no configuration until the additions agree.
The same value on more than one tile is not a conflict.

`item` replaces the item that the engine finds on the lane, and `null` makes the lane empty. `sharing` applies to one lane. With more
than one copy, the engine asks for the sharing of a belt until both lanes state it, unless the blueprint shows it.

A key on a splitter applies to the splitter only, because the import makes each splitter a line of its own.

### What can be on a tile

The reader gives, for each tile of a belt, the items that can be on lane 1 and on lane 2 (`lanes` of `belt_tiles`). The page draws
them. They say where an item can be, not what is there at a moment, and no row, question or clock uses them.

- **Lane that the build fills**: an inserter or a drill puts the item there. The item is on the tiles from the drop on, through
  bends, underground belts, splitters and side loads, and not before the drop.
- **Lane that something outside the build fills**: the item is on the whole belt from its start. It is also on the belts and splitters
  before and after it that have no row.
- **Lane with an addition for `item`**: only that item is on the lane. If a drop in the build brings it, it starts at the drop. If not,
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

`numbers` holds the number of each machine, drill, inserter, chest and belt, from 1 to 1,000,000, so that "Inserter 5" stays the same
inserter after a save. Each tile of a belt has the number of its belt.

The rule: a number depends only on the blueprint and the stored table, and one table numbers everything before the first question.

The reader completes the table, uses it for the rows, the picture and the questions, and gives it back to save with the build.
An open question, an answer, the section and the setpoint do not change it. An entity has its number also while it has no row.

- **First table**: when none is stored, each list counts from 1 in the order of the entity numbers. The belts that no inserter
  takes from or drops onto come after the other belts, because they never have a row. Such a belt can be a splitter between two
  belts, which is a belt of its own, or a belt that only a drill or a loader feeds. A belt that waits for an answer has a number
  and no row, so there can still be a gap between the numbers of the rows.
- **New entity**: an entity without an entry gets the highest number of its list plus 1. All entries of the table count for the
  highest number. If the highest number is 1,000,000, the entity gets the lowest free number.
- **Removed entity**: its entry is not used, and the completed table does not have it. The number is used again only if it
  was the highest. This is a limit of the format: the table does not keep the highest number of the past.
- **Entity that the list cannot have**, for example a belt among the machines: the same as a removed entity.
- **Two entities with one number**: the one with the lower entity number keeps it. The other one counts as new.
- **Joined belts**: the belt gets the lowest number that it keeps.
- **Cut belt**: the belt with the lowest entity number among the tiles with that number keeps it. Each other belt gets
  a different number of its own tiles if it keeps one. If not, it counts as new.
- **Tile that an edit moves away from its belt**: the edit removes its entry, so the number stays with the tiles that did not
  move, also where the moved tile has the lowest entity number.
- **Second read**: the completed table gives the same numbers again.

The rows are in the order of the entity numbers, as for a paste, also where their numbers are not.

The import of a paste numbers only the rows, from 1. A build can thus have other numbers than its paste: a machine with no recipe
has a number and no row, and a section has the numbers of the whole blueprint. The rows are the same but for the numbers.

The numbers can have an effect on which clock the generator finds. It puts the inserters in the order of their numbers as text, so 10
comes before 9, and in the game that order decides which of two inserters goes first. Each clock is correct for its own
blueprint. But the same layout with other numbers, for example after an inserter was added, can get another clock.

## Edits

An edit is a function that takes a build and gives a new one. It never changes the build that it gets. It runs on the main
thread of the page and calculates no rows, so the page can show the result at once. The page then reads the new build
in its worker.

An edit gives one of two results:

- `edited`, with the new build, the entity numbers of what it placed (`placed`), and what it did to the additions of belts
  (`belt_notices`)
- `refused`, with a code, one sentence for the user and the entities that it is about. For `occupied` it also has the tile.

The page gives each edit the `EditData`: the size, belt speed and module slots of each entity, the modules that it takes,
and the reach of an inserter. `editDataOf` makes it from the game data in the worker. It is plain JSON.

`inserterEndsIn` tells which entities an inserter would take from and drop into before it is placed. It uses the same rule as
the import (`endFinderOf`), so the page shows what the read finds after the edit.

`editInOneStep` makes one edit of several. They run one after the other, and each one gets the entity numbers that the earlier
ones placed. The numbers and the notices are those of the whole step, so a notice follows its value to another tile. If one is refused, nothing changes, and `edit` tells which one. The page stores one build, so it is one step of **Undo**.

A new entity gets the highest entity number of the blueprint plus 1. An entity that an edit places, moves, turns, copies or
renames must stand on free tiles of the grid. Two entities that overlap in the pasted blueprint do not block each other.
Cars, tanks and wagons are not on the grid, so their collision boxes are compared. As in the game, a car or tank can stand on belts
and rails but not on another entity, and a wagon collides only with other vehicles. An edit does not check that a wagon is on a
rail. An entity that has no size in the game data, such as a pole, counts with the
smallest size that its position allows.

A removed entity takes with it its additions, its entries in `circuit_set` and `numbers`, its wires, and its places in trains and
schedules. A copy gets the settings, additions and circuits of the original and the wires between the copied entities. It
gets no number.

### Belts in an edit

An addition stays on its tile. When the tile is removed, it goes to the nearest tile of the same belt. The other rules
are for a belt that does not stay whole:

- **Cut belt**: each belt that is left keeps all that was stated. It is stated again on the tile nearest to where it was.
- **Repeated rates**: a `supply_rate` or an `export_rate` is about one place on one belt. After a cut it is stated more than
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
- **Belt moved as a whole**: its additions stay on it, also where it joins another belt.
- **Joined belts**: each keeps what it states. A conflict is a question of the reader and never a refusal.
  `setBeltAdditions` answers it: it states a field on one tile and removes it from the other tiles of the belt.
- **Reversed belt**: `lane_1` and `lane_2` change places, because each side of the belt keeps its items. `flow_direction` turns
  around. A belt that a second belt joins has no single way back, and the edit is refused.

`flow_direction` turns with tiles that are turned as a group.

### Section and numbers in an edit

When the last entity of `section.entities` is removed, the edit removes `section` and gives `section_lost`. Without this word to
the user, a selected section would become the whole blueprint. `withWholeSection` puts all machines, drills, chests and inserters
that belong to the selected entities into the list. If the user then removes one of them, the others stay selected.

An edit gives no numbers. The next read does. The page has one duty here: it applies a read only if it is a read of its current
build. It then stores the complete table of numbers in that build and shows the rows. It drops every other read, with its rows and
its numbers. So each number that a read showed is in the build before the next edit.

One limit stays. After two quick edits, the first one has no read. **Undo** can go back to it, and an entity that is new in it can
then get another number than the user saw. An entity that was in a build with a read keeps its number.

A new entity can get the entity number of a removed one. It does not get its row number, because the edit removes that entry.

A belt keeps its number while a tile of it stays. A tile that is moved away from it gets another number. A belt that other tiles
are moved to keeps its own number.

## The build on the page

The page keeps the build itself and saves it at each edit, before it is read. The rows come from the last read. The page saves no
rows, and an edit of a row alone changes nothing. The code is in `clock-generator-ui/src/utils/configForm/layoutForm.ts`,
and the requests to the worker are in `clock-generator-ui/src/worker/layoutTypes.ts`.

- **Results**: they are out of date from the edit on, not from the read on. **Generate** waits until the read is there. When
  **Undo** gives back the build that the clocks are for, they are valid again after its read.
- **Undo and Redo**: each step is the whole build with its additions. The page keeps the last 100 steps until the build is closed or
  the page is loaded again. The numbers that a read adds are not a step.
- **Read that fails**: the page keeps the build, says that it could not read it, and offers to read it again. No answer in 30 seconds
  counts as a failure. **Generate** then also starts the read again.
- **Another tab**: the page writes a build once for each change by the user. On its own, after a load, a read or a fallback to the
  defaults, it writes only when the browser still holds the text that this tab last loaded or saved. This is the same for a
  build of format 2. The browser has no lock between tabs, so two saves in the same moment can still replace each other.
- **File**: a file is not opened over an edit or a new name that the user gave while the page read the file. The page says so.
- **Name**: the list of builds holds it, and the saved build does not. A saved file has it in `name`. When a file with a name is
  opened, the build gets that name.

## What the reader refuses

The reader never throws. It gives `refused` with one sentence, and with the path of the field if there is one, for:

- a value that is not a build, or that has an older or a newer format
- a missing field or a wrong value
- an unknown field, at each depth but inside `blueprint`
- a number of copies that is not whole. A build with a smaller last copy is pasted whole as one build
- an addition, a `circuit_set` entry or a section entry for an entity that the blueprint does not have
- a `recipe` or `filters` addition for an entity whose `circuit_set` does not have that value. The blueprint holds it there
- a blueprint that the engine cannot read, for example with an entity that has no position.

An entry of `numbers` for an unknown entity is not refused.

The reader gives `problem` when the import has a problem with the blueprint. An example is `no-entities` for an empty blueprint.

## Changes to the format

A new optional field can join format 3 if a build without it means the same as before: versions refuse fields that they
do not know, so an older version then refuses only the builds that use it. Any other change raises the number.

Every later version opens a build of format 3. A version that raises the number has a converter from format 3 to the new
format, and keeps it. The build stays the same, but its clock can differ: a later version can calculate other rows from the same
blueprint, or find another clock.
