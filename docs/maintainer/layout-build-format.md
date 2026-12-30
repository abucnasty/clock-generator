---
$schema: urn:oasis:names:tc:dita:xsd:reference.xsd
id: layout-build-format
---

# Layout build format

A saved build in format 3 has two parts: a blueprint, and what the user added to it. The rows of the configuration are not
in the file. The engine calculates them from the two parts at each read.

The code is in `clock-generator/src/layout-build/`. `readLayoutBuild` reads a build. `layoutBuildOfPaste` makes one from a
pasted text. `layoutBuildFormatProblem` tells if a value has this format, and loads no other code.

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

An addition can move to a neighbor tile of the same belt, and its meaning stays the same. An editor does this when it
removes the tile.

When two belts are joined, their tiles can state different values for one field. The reader then uses none of the values. It gives a
question of the kind `belt-addition`, with each value and its tiles. There is no configuration until the additions agree.
The same value on more than one tile is not a conflict.

`item` replaces the item that the engine finds on the lane, and `null` makes the lane empty. `sharing` applies to one lane. With more
than one copy, the engine asks for the sharing of a belt until both lanes state it, unless the blueprint shows it.

A key on a splitter applies to the splitter only, because the import makes each splitter a line of its own.

## Numbers

`numbers` holds the number of each machine, drill, inserter, chest and belt, from 1 to 1,000,000, so that "Inserter 5" stays the same
inserter after a save. Each tile of a belt has the number of its belt.

The rule: a number depends only on the blueprint and the stored table, and one table numbers everything before the first question.

The reader completes the table, uses it for the rows, the picture and the questions, and gives it back to save with the build.
An open question, an answer, the section and the setpoint do not change it. An entity has its number also while it has no row.

- **First table**: when none is stored, each list counts from 1 in the order of the entity numbers. The belts that no items can
  get onto come after the other belts. These are the belts that no inserter, drill, recycler or loader touches, and that are not
  connected to a belt that one touches.
- **New entity**: an entity without an entry gets the highest number of its list plus 1. All entries of the table count for the
  highest number. If the highest number is 1,000,000, the entity gets the lowest free number.
- **Removed entity**: its entry is not used, and the completed table does not have it. The number is used again only if it
  was the highest. This is a limit of the format: the table does not keep the highest number of the past.
- **Entity that the list cannot have**, for example a belt among the machines: the same as a removed entity.
- **Two entities with one number**: the one with the lower entity number keeps it. The other one counts as new.
- **Joined belts**: the belt gets the lowest number that it keeps.
- **Cut belt**: the belt with the lowest entity number among the tiles with that number keeps it. Each other belt gets
  a different number of its own tiles if it keeps one. If not, it counts as new.
- **Second read**: the completed table gives the same numbers again.

The rows are in the order of the entity numbers, as for a paste, also where their numbers are not.

The import of a paste numbers only the rows, from 1. A build can thus have other numbers than its paste: a machine with no recipe
has a number and no row, and a section has the numbers of the whole blueprint. The rows are the same but for the numbers.

The numbers can have an effect on which clock the generator finds. It puts the inserters in the order of their numbers as text, so 10
comes before 9, and in the game that order decides which of two inserters goes first. Each clock is correct for its own
blueprint. But the same layout with other numbers, for example after an inserter was added, can get another clock.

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
