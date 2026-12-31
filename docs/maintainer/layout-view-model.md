---
$schema: urn:oasis:names:tc:dita:xsd:reference.xsd
id: layout-view-model
---

# Model of the Layout view

The Layout view reads a build through its model, and changes it with the edits of its model. No other part of the view knows
how a build is saved. When the format of a build or its reader changes, only the model changes.

The code is in `clock-generator-ui/src/features/layout-editor/model/`. Its tests are in `contract.test.ts` there. They do not
name a key of a format, and a new format must pass them without a change to them.

## What the model gives

A part of the view gets all of this from `useBuildEditor()` or `useEditor()`.

| What | Where |
| --- | --- |
| What an entity is, and where it stands | `kind`, `prototype`, `quality`, `placed` of an entity in `entities` |
| The values that count, by the last read | `row` of the entity, `null` where the clock leaves it out |
| What the blueprint or the user states | `stated` of the entity |
| The value that counts, calculated value, stated flag, and read state of an entity or lane field | `resolvedFieldOf` in `model/resolved.ts` (reads `read.stated` and `row` / held-back / whole-build fallback) |
| What a speed, speed bonus, productivity and energy use are made of, with own modules and beacons apart | `facts.speedPartsOf(entity)` |
| The entities that a beacon reaches, and the beacons of an entity | `facts.reaches`, `facts.reached_by` |
| A whole belt, and what is stated on which of its tiles | `facts.beltOf(entity)` |
| Unpaired underground entrances ending walked output lines | `facts.unpaired_output_entrances` |
| Questions, notes, and what stops a clock | `facts.questions`, `facts.notes`, `facts.ignored`, `facts.note_context`, `facts.blockers`, `facts.circuit_recipes`, `facts.circuit_filters`, `facts.circuit_requests`, `facts.ground_inserters`, `facts.unsupplied_chests`, `facts.loader_fed_chests`, `facts.whole_rows` |
| Shared and single-item lane warnings, research bonuses | `facts.shared_lanes`, `facts.single_item_lanes`, `facts.research_bonuses` |
| Whether the current build's read is in, running or failed | `facts.read_state`, `facts.read_error` |
| Statements that change nothing | `facts.unused` |
| Sections, their groups, products, the chosen section, and whether one is stored | `facts.sections`, `facts.groups`, `facts.products`, `facts.chosen`, `facts.has_section` |

`entities` and `stated` are of the build as it is now. `row` and `facts` are of the last complete read, never edited: List, tables, picture, and everything else that shows a read result show that read whole and unchanged until the next read arrives, and then all change together. Only settings show live statements from the open build at once, with the calculated value of the last read beside them (`resolvedFieldOf`). Between an edit and its read, and after a failed read, settings may be ahead of List and picture; that is intended. List and picture take the hand size of every inserter, with a row or without one, from `readHandOf` in `model/resolved.ts`. An entity whose type changed since the last read takes nothing from it, and shows only what its own record says. In `facts`, the belt statements, `has_section`, `circuit_filters`, and `circuit_requests` are of the build as it is now. Placed chest filter rows (`chestRequestRowsOf`, `chestInfinityRowsOf`, `chestSlotFilterRowsOf`) and inserter filter rows (`inserterFilterRowsOf`) also read from the open build.

`editor.build` is there to give to an edit, or to compare with another build. Do not read its fields.

## Statements

`stated` has three states for each field. Keep them apart.

| State | In `stated` | In an edit |
| --- | --- | --- |
| Not stated: the calculated value counts | The field is absent | `undefined` takes the statement back |
| Stated | The value | The value |
| Stated as nothing | An empty list, `null`, `false` or `0` | The same value |

The fields of each kind of entity are in `statements.ts`, and the fields of a belt are in `belts.ts`. These rules apply:

- `modules` has one entry for each slot, `null` for an empty one. It is absent only where the entity has no slot.
- `filters` is an empty list only where a circuit sets the filters and the user answered that there are none. For all other
  inserters, no filter and not stated are the same.
- `item` of a lane is `null` for a lane that the user stated to be empty.
- Each field of a belt is a list of values with their tiles. More than one value means that joined belts state different ones.
  Then `facts.questions` has a `belt-conflict`.
- `at` of a lane is its place in `row.lanes`. It is `null` where the row does not show which lane is which.

## Edits

Give an edit to `editor.edit`, or to `editor.tryEdit` to see its outcome only.

| Edit | What it does |
| --- | --- |
| `stateEdit(numbers, patch)` | States fields of entities, their prototype and their quality |
| `editRequestRow(number, op)` | Adds, replaces, or removes one logistic request row by place, leaving all other rows and section metadata untouched |
| `editInfinityRow(number, op)` | Adds, replaces, or removes one infinity chest filter row by place, or toggles removal, leaving all other rows untouched |
| `editSlotFilters(number, patch)` | Sets or removes vehicle slot filters by slot number, leaving all untouched filters and non-`=` rows untouched |
| `editInserterFilterRows(targets, circuit_filters, op)` | Edits inserter filter rows by place (or by item / counting set for many), keeping untouched rows and indexes; refuses when a full inserter has no free slot |
| `stateBeltEdit(tile, patch)` | States fields of a whole belt on one tile |
| `answerEdit(question, answer)` | Answers a question with a statement |
| `recipeEdit(number, recipe, makes)` | States a recipe in the blueprint, and the item of a setpoint that has none. Where a circuit sets the recipe, use `stateEdit` |
| `chooseSectionEdit(section)` | Uses one section (keeping only entities in the open build), or the whole build for `null` |
| `addToSectionEdit(entities, facts)` | Adds entities to the open build's current chosen section, dropping removed ones and leaving product-filtered choices unchanged |

An edit is one step of Undo. The engine can refuse it as a whole. Then the outcome has `kind: 'refused'` and a `reason`, which is one
sentence for the user. `editor.edit` shows it. A caller of `tryEdit` must show it itself.

## What keeps other files out

The ESLint rule `standard/layout-model` runs in `npm run lint:types`. It refuses each read of a field of a saved build or of a
read outside the model. It also refuses a build that is written out or copied with a change, and the edits of the engine
that name those fields.

[Builds of the Layout view](layout-build.md) says what a build holds. Two helpers outside the model also know it: `utils/layoutEntityDetails.ts` for the picture, which Results uses too, and
`utils/configForm/layoutForm.ts` for the form.
