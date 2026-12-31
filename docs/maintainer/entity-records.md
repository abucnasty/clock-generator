---
$schema: urn:oasis:names:tc:dita:xsd:reference.xsd
id: entity-records
---

# Entity records

A build in format 3.0 has one record for each placed entity, and a head for all else. A record holds what the blueprint states
about the entity and what the user added. The site saves each build of the Layout view so. [Builds of the Layout view](layout-build.md) says
what its rows are, what an edit does to it, and when the page saves it.

## Example

```json
{
  "kind": "machine", "prototype": "assembling-machine-3", "entity_number": 9, "position": { "x": 1.5, "y": 1.5 },
  "quality": "legendary", "number": 1, "recipe": "iron-gear-wheel",
  "modules": [ { "name": "productivity-module-3", "quality": "legendary" }, null ],
  "item_requests": [ { "item": { "name": "coal" }, "inventory": 1, "slot": 0, "count": 5 } ],
  "overrides": { "crafting_speed": 5 },
  "blueprint_rest": { "tags": { "from": "a mod" } }
}
```

## Rules

- A record has only stated values. Absent, `null`, `false`, `0` and an empty list are different statements. Where a schema of
  the configuration would add a value, such as the quality of an item in a rule, a saved build without that value is refused.
- A module has a `quality` and a `count` only where the blueprint states them. An item or a recipe that the user stated always has
  its quality.
- A setting of the game has the game's key and shape. Only `items` is different: a record has `modules` by slot and
  `item_requests`.
- `blueprint_rest` holds each key that the record does not own. There is one for the record and one inside each owned
  value that has keys, such as a filter row or a request. When a row moves or goes, its rest goes with it.
- A saved build with an unknown field is refused, at each depth but inside `blueprint_rest`.
- A key that the record owns cannot be in `blueprint_rest` with a correct value. The reader refuses that, since the value would have no effect.
- Circuits are not kept. `circuit_set` tells what a circuit sets on the entity. No clock is calculated yet with `enabled`, except on a
  pump and on the loader of Editor Extensions, with `filters` on a loader, with `override_stack_size` on an inserter, or with
  `input_priority` and `output_priority` on a splitter. They are kept because a saved build cannot get them back later.
- On an inserter, `circuit_set.filters` is `null` while the user has not answered, an empty list for no filter, or the list of items.
- The rule in `overrides.enable_control` of a mining drill cannot read `HAND_QUANTITY` or `INSERTER_STACK_SIZE`, because a mining drill has no hand.
- `setValues` takes `recipe_quality` on both an assembling machine and a rocket silo; clearing it restores normal quality.
- An entity that the game data does not have, such as one of a mod, is of the kind `other`. Its settings are in `blueprint_rest`, but its
  `orientation` is a field. The exception is `ee-infinity-loader`, which is a `loader` by its name: in `src/entities/record/kinds.ts`, the `names` of a kind count
  before its `types`.

### When the game data changed after the save

`readBuild` compares the stored `kind` with the kind that `kindOf` gives for the prototype now.

| Stored | Now | Result |
| --- | --- | --- |
| `other` | A known kind | The record gets this kind, and the keys that the kind owns come out of `blueprint_rest` |
| A known kind | `other` | The record stays as it is. The import calculates nothing with the entity |
| A known kind | Another known kind | The build is refused |

### A wrong value in a blueprint

If a blueprint has a value that the game does not write for an owned key, the key goes to `blueprint_rest` and counts as left out.
`recordOfEntity` also gives it in `wrong`, with its path and value. The caller must tell the user what the import tells today: it
refuses most of these blueprints. Some values in `wrong` are no fault. For example, the game writes `null` for an inventory
with nothing in it.

An edit that sets or clears an owned field must also remove that key from the `blueprint_rest` beside it. If it does not, the wrong
value comes back when the blueprint is written. The functions of `blueprint-io` do not do this. Use `withSettings` in
`src/build/edits/records.ts`, which does.

### What can differ after a blueprint was read and written

- The circuits are gone.
- `items` can have its requests in another order, and requests for the same item can be one request.

## From and to the import

`storedBuildOfPaste` in `src/stored-build/of-paste.ts` makes the build of a pasted blueprint, with the answers of the user in the records.
`readStoredBuild` in `src/stored-build/read.ts` gives the rows, the questions and the configuration of a saved build.

A paste and a saved build take one way, in `src/resolve/`:

1. `sourceOfPaste` and `sourceOfBuild` in `source.ts` give the entities. A record keeps the
   keys of the game, so `readEntity` of the decoder reads the settings of one record at a time, with the defaults and refusals of a paste.
   A wrong value comes back from `blueprint_rest`. No blueprint is made.
2. `toEntity` makes each of them a `BuildEntity`: an entity by its kind, with only what the import reads. What circuits set comes from
   `control_behavior` and the wires in a paste, and from `circuit_set` in a record.
3. `contextOf` in `resolve.ts` puts in the recipes that the user chose where a circuit sets one, and places the entities.
4. `resolve` calculates the rows with what the user stated, cuts the section, and keeps the marks that each step recorded for the stated values in `src/import/stated-marks.ts`.
5. `statedValuesOf` and `missingOf` in `src/resolve/result.ts` turn those marks into one `stated` list and into either a ready result (`status: "ready"`, with `config`) or a partial result (`status: "partial"`, with `missing` and no `config`).

`importBlueprint` and `readStoredBuild` both calculate their rows with these steps. The build of the engine fails where a step of the
import calls `src/resolve/`, or where that folder knows the reader of saved builds or the entry of the import (`checkResolve` in
`scripts/engine-boundaries.js`). It does not stop the reader of saved builds from calling a step directly: do not do that for rows. `src/layout-build/read.ts` gives `resolve` what the records state and returns the ready or partial read. `storedBuildOfPaste` uses `isPasteAnswerUsed` on the same marks so only answers that count go into the records. The rules are in [Builds of the Layout view](layout-build.md).

A saved build gives what its paste gave, but for these:

- The combinators, and the notes on them and on removed circuits.
- The notes `circuit:recipe` on a machine and `circuit:filters` on a loader where the flag has no circuit wire. Such a flag does nothing in the game.
  Where only one of two copies has such a recipe flag, the note `unread:copy-offset` is gone too, because the copies are equal then.
- The notes on what a circuit sets on an entity that the game data does not have. A machine with such a recipe is then among
  the entities that the import ignores.
- The second of two entities with one number, and the note on it.
- The import asks again where an answer contradicts what an inserter drops. The belt row that waits for this question then has the item that
  the user stated, and in the import of the paste it has none.

`src/stored-build/samples.test.ts` compares the two for each sample blueprint. Its expected side is the import of the paste alone.

The steps of the import take `BuildEntity` of `src/import/build-entity.ts`. `world.ts` has no import, because the light entry loads it.
It reads `name` or `prototype` itself.

A step reads a setting with `ofKind`, which names the kinds that have it. If the import has to read one more setting of a kind, add it to
`OF_KIND` there and to the record of the kind. Else the step finds nothing, and no error says so. A key that the game does not write
for a kind, such as `recipe` on a chest, is not read.

## Head

`readHead` in `src/build/head.ts` checks the root of a saved build, and `referenceProblemOf` checks it against the records.

| Field | What it holds |
| --- | --- |
| `format`, `name` | The format, and the name that the user gave |
| `setpoint`, `research`, `advanced`, `section` | What the user stated for the whole build. `advanced.setpoint_swing_count` is `overrides.terminal_swing_count` in a configuration |
| `entities` | The records |
| `tiles`, `wires`, `stock_connections`, `schedules` | The game's lists |
| `blueprint_version` | The game's key `version` |
| `blueprint_rest` | All other keys of the blueprint, such as its label and icons |

- Each entity has a number of its own. Wires, couplings of wagons, schedules and the section name only entities that the build has.
- A combinator or a circuit wire is refused.

`readBlueprint` in `src/blueprint-io/blueprint.ts` makes the head from a blueprint, and `writtenHead` is the way back. A wrong row
of a list goes to `blueprint_rest`, and the good rows stay in the head. A reference to an entity that is not there is left out, also in a
wrong row, because a new entity could get its number later. `wrong` names each of these, and `repeated` has each entity with the number of
an earlier one.

## Edits

`src/build/edits/` has the edits of a build. Each edit is a function of the build and the
game data in `EditData`. It gives a new build with what the page must tell the user, or a refusal, and it never changes the build that it gets.

| File | Edits |
| --- | --- |
| `values.ts`, `modules.ts` | What the blueprint holds: `setValues` and `setModules` |
| `additions.ts` | What only the user states: `setEntityAdditions` and `setBeltAdditions`. `places.ts` says where a record has each field |
| `belt-line.ts`, `draw-belt.ts` | Whole belts and dragged belts: `setBeltLine`, `removeBeltLine` and `drawBelt`. `belt-changes.ts` holds what they share |
| `entities.ts` | `placeEntities`, `removeEntities`, `moveEntities`, `turnEntities` and `copyEntities` |
| `head.ts` | `setAdvanced` and `withWholeSection` |
| `of-read.ts` | `withReadRecords`: what a read gives back to the records, which is no edit |
| `one-step.ts` | `editInOneStep`: several edits as one step of Undo |
| `inserter-ends.ts` | `inserterEndsIn`, the ends of an inserter that is not placed yet |

- After every edit `readBuild` opens the build, and its records are those of a new paste of the same entities with the same statements.
- What the user clears leaves no key behind. Only an answer in `circuit_set` becomes `null` again, because the circuit still sets it.
- An edit that places, moves or removes entities ends in `editedBuild`. It checks that the entities have room, carries what is stated for a belt
  to the parts of the belt, and takes a removed entity out of the lists of the head and the section.
- The edits load no Zod. `takers.ts` says which values a field can have, and `takers.test.ts` compares each of them with the schema of the
  record. When you change the schema of a field that an edit sets, change its taker too.
- A wrong value is refused as `wrong-value`, with a sentence that says what to enter where the general one does not help.

## Format

`buildFormatOf` in `src/build/format.ts` is the one decision on `format` for the page, the command line and the reader. The format is a text
of two whole numbers, and they are compared as numbers: `"3.10"` is newer than `"3.9"`.

| `format` | Result |
| --- | --- |
| `"3.0"` up to the format of the version | `open` |
| A higher text, or a number above 3 | refused as `newer` |
| Any other text, such as `"3"`, `"03.0"` or `"2.0"` | refused as `wrong` |
| The number 3 | refused as `draft`: a preview of the Layout view saved it |
| The number 2 | `configuration`, which has its own reader |
| Anything else | refused as `old` |

The page and its worker ask through `formatProblemOf` in `clock-generator-ui/src/utils/formatProblem.ts`, which also has the sentences
for the user. A build whose format is `open` is a build of the Layout view. A refused build stays in the list of builds with the text that
was saved, to download or remove.

A new optional field, value or kind raises the second number if a build without it means the same as before. Every other change raises
the first number. If a new version starts to own a key, its reader must take the key out of the `blueprint_rest` of an older
build before it checks the record.

## Where the code is

Each layer can import the layers above it in this table, `src/config/`, `src/data/`, `src/common/` and packages. The build of the engine fails on
any other import, also of a type (`checkRecords` in `scripts/engine-boundaries.js`).

| Layer | What it holds |
| --- | --- |
| `src/entities/record/` | What all kinds share: the common fields, the words to describe a kind, and the refusals |
| `src/entities/<kind>/record.ts` | One kind |
| `src/entities/record/kinds.ts`, `all.ts` | Which entity is of which kind, without Zod, and the records of all kinds |
| `src/blueprint-io/` | `recordOfEntity` and `entityOfRecord`, the way from and to an entity of a blueprint, and `readBlueprint` and `writtenHead` for all else. No code here reads a setting of one kind |
| `src/build/` | The format, and `readBuild` for a whole saved build. Its JSON is the build itself. `readHead` checks the head, and `readRecord` one record |
| `src/build/edits/` | The edits. They can also import four files of `src/import/`: `belt-lines.ts`, `inserter-ends.ts`, `outcome.ts` and `world.ts` |

The main thread of the page loads `src/light/`, which must stay without Zod and game data. From these layers it can take
`src/build/format.ts` and `src/build/edits/`. Take the types of the records with `import type`.

## Compare the values with the core

The import gives the speed, productivity and fuel of a machine, and the stack size, lane end and supply of each lane. It also gives the hand
size of an inserter, the time of its drop onto a belt and the steps of a drill. Two tests make sure that the simulator runs with the same values:

- [`core-values.test.ts`](../../clock-generator/tests/import/core-values.test.ts) writes `tests/import/core-values.json`. The file has four small builds, each with the text that the
  simulator gets for a run and with what the import gives. The first build has only values from the import's rules. In the second one the user states them.
  In the other two an inserter and a drill fill a lane.
- [`import_values_tests.rs`](../../clock-generator-core/crates/core/src/build/import_values_tests.rs) makes the world and the plan of each run from that file. It compares the values there with those of the
  import. If the core has no use of a value, as of the speed of a rocket silo, the test names the reason and compares nothing.

If the import gives other values now, the first test fails. Run it with `-u`, read the change in `core-values.json`, and run the second one.

`CLOCK_CORE_VALUES` names a folder for more builds. Use a new one. The first test writes a file for each sample blueprint and each sample configuration there, and the second one compares them all:

```sh
export CLOCK_CORE_VALUES=$(mktemp -d)
(cd clock-generator && npm test -- tests/import/core-values.test.ts)
(cd clock-generator-core && cargo test --locked -p engine --lib import_values -- --include-ignored --nocapture)
```

The output counts what was compared, by value and by place in the core, and names each build that the import or the core refuses. The test fails
for a difference, for an empty folder and for a refused build that `REFUSED` in `core-values.test.ts` does not name.

## Add a kind

1. Make `src/entities/<kind>/record.ts` with one constant and one type. Copy
   [the machine](../../clock-generator/src/entities/machine/record.ts):

   ```ts
   export const FLUID = recordKind({
       kind: "fluid",
       blueprint: { infinity_settings: object({}, { name: value(z.string()) }) },
       circuit_set: ENABLED_BY_CIRCUIT,
       stated: {},
   });
   export type FluidRecord = RecordOfKind<typeof FLUID>;
   ```

2. Put the kind into the two tables: `src/entities/record/kinds.ts` with the types in the game data that are of this kind, and with the
   `names` of prototypes that the data does not have, and `src/entities/record/all.ts` with the constant.
3. Fill in the parts:

   | Part | What goes in |
   | --- | --- |
   | `blueprint` | The game's keys that the kind owns, all optional. `value(schema)` for a plain value, `object(needed, optional)` for a value with keys, `rows(needed, optional)` for a list of them |
   | `items` | `{ module_inventory }` for a kind with modules, `{}` for a kind with other requests only. Leave it out if nothing reads the requests |
   | `circuit_set` | What a circuit sets, and `of`, which reads it from `control_behavior`. `wired` tells if a circuit wire is on the entity |
   | `stated` | What only the user states, all optional. Use the schemas of the configuration, and `StatedItemSchema` and `StatedRecipeSchema` for an item and a recipe |

   `src/entities/record/` has parts for more than one kind: `FILTER` and `FILTER_ROWS` for filters, `REQUEST_FILTERS` for what
   robots bring, and `ENABLED_BY_CIRCUIT` for an entity that a circuit can stop. `STATED_ON_BELT` in `src/entities/belt/record.ts` is what the user states on any belt, underground belt, splitter or loader.

   Values from a blueprint are as wide as the import takes them: a quality or a name is text, also of a mod. Values from the user are
   strict. A kind has one `circuit_set` and cannot use the name of a common field.
4. If two correct fields can contradict each other, give `recordKind` a function as second argument that returns the path and a
   sentence for the user.
5. Write `record.test.ts` beside it. `tests/import/entity-records.ts` has `samplesOf` and a function for each check, such as `expectOwned` and `refusedAt`.
   Test all samples of the kind, each field with a correct and a wrong value, and each `circuit_set`.
6. Add the test to `ci/shared-tests.json`, which is sorted.

If a kind does not fit into `recordKind`, it can have functions of its own with the parameters and results of `recordOfEntity`,
`entityOfRecord` and `readRecord`.
