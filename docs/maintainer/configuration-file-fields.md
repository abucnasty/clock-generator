---
$schema: urn:oasis:names:tc:dita:xsd:reference.xsd
id: configuration-file-fields
---

# Configuration file fields

The fields of a configuration file, as the engine reads it. This topic is generated from `ConfigSchema` in
`clock-generator/src/config/schema.ts`: do not edit it. To change a field or its description, change the schema, then
run `npm run docs:fields` in `clock-generator/`. CI fails when this topic is not current.

There is one table for each top-level field. A field below another has the path from the top-level field:

- `[]` is an item of an array, and `[0]` the first item of an array of a fixed length.
- `{type=belt}` is the variant of a union whose `type` is `belt`.
- `{2}` is the second variant of a union that has no such field.

The type comes from the JSON Schema that zod makes of `ConfigSchema`. The type of a field that JSON Schema cannot
show, such as a custom check or a transform, is "any, see schema.ts". "Required" is yes when the field must be in the file.
A file states `setpoint` or, in its place, `setpoints` with `copies` and `copy_offset` beside it.
The engine supplies the value of an omitted field with a default.

## setpoint

| Field | Type | Required | Description |
|---|---|---|---|
| `setpoint` | object | without setpoints | The setpoint: the product that the build must make, and the rate it must hold. The clock never changes it. |
| `setpoint.item` | object | yes | The item or fluid that the setpoint counts. |
| `setpoint.item.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `setpoint.item.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `setpoint.items_per_second` | number > 0 or object | yes | The rate of the setpoint for all copies together, in items per second, as a positive number or a reduced fraction. For a fluid, the rate is fluid units per second across all copies. |
| `setpoint.items_per_second.numerator` | integer > 0 | yes | A positive whole number, in lowest terms with the denominator. |
| `setpoint.items_per_second.denominator` | integer > 0 | yes | The positive whole number that divides the numerator. |
| `setpoint.copies` | number > 0 | yes | The number of identical builds in the game, which can be partial, for example 2.25. The fraction is a part copy: on each lane that the copies share, it holds that fraction of a copy's inserters, with the machines that they feed. In the check of the shared lanes, a machine of the part copy is held to its share of a whole copy's target ([stability](../../clock-generator/docs/stability.md#copies-that-share-a-lane)). |
| `setpoint.copy_offset` | object | no | The distance from this build to the next copy, in tiles. |
| `setpoint.copy_offset.x` | number | yes | The x coordinate, in tiles. |
| `setpoint.copy_offset.y` | number | yes | The y coordinate, in tiles. |
| `setpoint.counts` | one of `made`, `destroyed` | no | What the rate counts: "made" (default) for items that the build makes, or "destroyed" for items that it destroys. |

## machines

| Field | Type | Required | Description |
|---|---|---|---|
| `machines` | array of objects | yes | The machines of the build. |
| `machines[].id` | integer > 0 | yes | The number that identifies the machine in the configuration. |
| `machines[].recipe` | object | yes | The recipe and quality that the machine makes. |
| `machines[].recipe.name` | string, not empty | yes | The prototype name of the recipe in the game data, for example "iron-gear-wheel". It cannot contain "/". |
| `machines[].recipe.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the recipe; "normal" when left out. |
| `machines[].productivity` | number ≥ 0 | yes | The productivity bonus of the machine, in percent. |
| `machines[].crafting_speed` | number > 0 | yes | The crafting speed of the machine, with its modules and beacons. |
| `machines[].energy_consumption_bonus` | number ≥ -80 | no | The change in energy consumption of the machine from modules and beacons, in percent. |
| `machines[].fuel` | object | no | The fuel item that the machine burns. Without it, the machine burns the first fuel, in the game data's order, that the build brings to it. It burns fuel of a higher quality only when the build brings it no fuel of a lower quality. |
| `machines[].fuel.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `machines[].fuel.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `machines[].prototype` | string | no | The prototype name of the machine in the game data, for example "assembling-machine-3". |
| `machines[].quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary` | no | The quality of the machine, for labels, and to look for an exact speed of the game that rounds to the crafting speed. The crafting speed already includes the quality. |
| `machines[].position` | object | no | Where the machine is in the game, in tiles, from the blueprint. |
| `machines[].position.x` | number | yes | The x coordinate, in tiles. |
| `machines[].position.y` | number | yes | The y coordinate, in tiles. |
| `machines[].direction` | integer 0 to 15 | no | The direction the machine faces in the blueprint (0 north, 4 east, 8 south, 12 west). |
| `machines[].mirror` | boolean | no | Whether the machine is mirrored in the blueprint. |
| `machines[].entity_number` | integer > 0 | no | The number of the machine in the blueprint of pasted_build. |
| `machines[].result_target` | one of 2 objects, by `type`: `chest`, `machine` | no | The machine or chest into which a machine that puts its own results, such as a recycler, puts them. |
| `machines[].result_target{type=chest}.id` | integer > 0 | yes | The id of the chest that receives the results. |
| `machines[].result_target{type=machine}.id` | integer > 0 | yes | The id of the machine that receives the results. |

## drills

| Field | Type | Required | Description |
|---|---|---|---|
| `drills` | object | no | The mining drills of the build. |
| `drills.configs` | array of objects | yes | The mining drills of the build. |
| `drills.configs[].id` | integer > 0 | yes | The number that identifies the drill in the configuration. |
| `drills.configs[].type` | one of `electric-mining-drill`, `burner-mining-drill`, `big-mining-drill` | yes | The prototype name of the drill. |
| `drills.configs[].mined_item_name` | object | yes | The name of the item that the drill mines. |
| `drills.configs[].mined_item_name.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `drills.configs[].mined_item_name.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `drills.configs[].speed_bonus` | number | yes | The mining speed bonus of the drill, as the game gives it. |
| `drills.configs[].productivity` | number ≥ 0 | yes | The mining productivity of the drill from research and modules, in percent. |
| `drills.configs[].target` | one of 3 objects, by `type`: `machine`, `chest`, `belt` | yes | The machine, chest or belt that receives the drill's items. |
| `drills.configs[].target{type=machine}.id` | integer > 0 | yes | The id of the machine. |
| `drills.configs[].target{type=machine}.stop_margin` | integer ≥ 0 | no | Items added to the larger of the item's stack size and the machine's automated insertion limit. Defaults to 64, including when a research block is present. |
| `drills.configs[].target{type=chest}.id` | integer > 0 | yes | The id of the chest. |
| `drills.configs[].target{type=chest}.stop_margin` | not allowed | no | Machine targets only. |
| `drills.configs[].target{type=belt}.id` | integer > 0 | yes | The id of the turbo belt that receives the stone. |
| `drills.configs[].target{type=belt}.drop` | object | yes | Where the drill puts stone onto the belt. |
| `drills.configs[].target{type=belt}.drop.kind` | `side-straight` | yes | A drill beside a straight belt. |
| `drills.configs[].target{type=belt}.drop.lane` | `2` | yes | The right lane in the direction of travel. |
| `drills.configs[].target{type=belt}.drop.tile` | `2` | yes | The result tile, numbered from 1 along the belt. |
| `drills.configs[].target{type=belt}.drop.front_end_position` | `6` | yes | The downstream edge of the last tile in lane coordinates. Tile k spans k minus 1 up to k. |
| `drills.configs[].target{type=belt}.stop_margin` | not allowed | no | Machine targets only. |
| `drills.configs[].overrides` | object | no | Settings that replace what the generator chooses for this drill. |
| `drills.configs[].overrides.enable_control` | one of 4 objects, by `mode`: `AUTO`, `ALWAYS`, `CLOCKED`, `CONDITIONAL` | no | The Enable Control Strategy override of the drill. |
| `drills.configs[].overrides.enable_control{mode=CLOCKED}.ranges` | array (at least 1) of objects | yes | The enable windows of the entity, as tick ranges of the period. |
| `drills.configs[].overrides.enable_control{mode=CLOCKED}.ranges[].start` | integer ≥ 0 | yes | First enabled tick in the period, counting from 0. |
| `drills.configs[].overrides.enable_control{mode=CLOCKED}.ranges[].end` | integer ≥ 0 | yes | Last enabled tick, inclusive. An end of 0 requires a start of 0. Older format 2 readers reject this one-tick window. |
| `drills.configs[].overrides.enable_control{mode=CLOCKED}.window_cycle_ticks` | integer > 0 | no | The period of these enable windows, in ticks; the default is the period of each clock. |
| `drills.configs[].overrides.enable_control{mode=CLOCKED}.decider_build_order` | integer ≥ 0 | no | The position, from 0, of the entity in the order in which the entities of the clock are wired to their decider combinators. |
| `drills.configs[].overrides.enable_control{mode=CLOCKED}.latency_ticks` | integer ≥ 0 | no | The circuit latency of these enable windows, in ticks. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set` | object | yes | The rule set that enables the entity when it is true. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.operator` | one of `AND`, `OR` | yes | AND: all rules must be true. OR: one rule must be true. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules` | array (at least 1) of object or the same as `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set` | yes | The conditions and the rule sets that this rule set combines. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left` | one of 9 objects, by `type`: `CONSTANT`, `INVENTORY_ITEM`, `AUTOMATED_INSERTION_LIMIT`, `OUTPUT_BLOCK`, `CRAFTING_PROGRESS`, `BONUS_PROGRESS`, `HAND_QUANTITY`, `MACHINE_STATUS`, `INSERTER_STACK_SIZE` | yes | The value on the left side of the comparison. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=CONSTANT}.value` | number | yes | The number. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=INVENTORY_ITEM}.entity` | one of `SOURCE`, `SINK` | yes | The end that the value comes from: SOURCE or SINK. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=INVENTORY_ITEM}.item_name` | object | yes | The name of the item to count. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=INVENTORY_ITEM}.item_name.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=INVENTORY_ITEM}.item_name.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=AUTOMATED_INSERTION_LIMIT}.entity` | one of `SOURCE`, `SINK` | yes | The end that the value comes from: SOURCE or SINK. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=AUTOMATED_INSERTION_LIMIT}.item_name` | object | yes | The name of the item. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=AUTOMATED_INSERTION_LIMIT}.item_name.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=AUTOMATED_INSERTION_LIMIT}.item_name.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=OUTPUT_BLOCK}.entity` | one of `SOURCE`, `SINK` | yes | The end that the value comes from: SOURCE or SINK. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=CRAFTING_PROGRESS}.entity` | one of `SOURCE`, `SINK` | yes | The end that the value comes from: SOURCE or SINK. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=BONUS_PROGRESS}.entity` | one of `SOURCE`, `SINK` | yes | The end that the value comes from: SOURCE or SINK. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=HAND_QUANTITY}.item_name` | object | no | The name of the item to count; without it, all items in the hand count. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=HAND_QUANTITY}.item_name.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=HAND_QUANTITY}.item_name.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=MACHINE_STATUS}.entity` | one of `SOURCE`, `SINK` | yes | The end that the value comes from: SOURCE or SINK. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].left{type=MACHINE_STATUS}.status` | one of `INGREDIENT_SHORTAGE`, `WORKING`, `OUTPUT_FULL`, `NO_FUEL` | yes | The machine status to compare with. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].operator` | one of `>`, `<`, `>=`, `<=`, `==`, `!=` | yes | The comparison operator. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right` | one of 9 objects, by `type`: `CONSTANT`, `INVENTORY_ITEM`, `AUTOMATED_INSERTION_LIMIT`, `OUTPUT_BLOCK`, `CRAFTING_PROGRESS`, `BONUS_PROGRESS`, `HAND_QUANTITY`, `MACHINE_STATUS`, `INSERTER_STACK_SIZE` | yes | The value on the right side of the comparison. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=CONSTANT}.value` | number | yes | The number. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=INVENTORY_ITEM}.entity` | one of `SOURCE`, `SINK` | yes | The end that the value comes from: SOURCE or SINK. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=INVENTORY_ITEM}.item_name` | object | yes | The name of the item to count. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=INVENTORY_ITEM}.item_name.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=INVENTORY_ITEM}.item_name.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=AUTOMATED_INSERTION_LIMIT}.entity` | one of `SOURCE`, `SINK` | yes | The end that the value comes from: SOURCE or SINK. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=AUTOMATED_INSERTION_LIMIT}.item_name` | object | yes | The name of the item. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=AUTOMATED_INSERTION_LIMIT}.item_name.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=AUTOMATED_INSERTION_LIMIT}.item_name.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=OUTPUT_BLOCK}.entity` | one of `SOURCE`, `SINK` | yes | The end that the value comes from: SOURCE or SINK. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=CRAFTING_PROGRESS}.entity` | one of `SOURCE`, `SINK` | yes | The end that the value comes from: SOURCE or SINK. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=BONUS_PROGRESS}.entity` | one of `SOURCE`, `SINK` | yes | The end that the value comes from: SOURCE or SINK. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=HAND_QUANTITY}.item_name` | object | no | The name of the item to count; without it, all items in the hand count. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=HAND_QUANTITY}.item_name.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=HAND_QUANTITY}.item_name.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=MACHINE_STATUS}.entity` | one of `SOURCE`, `SINK` | yes | The end that the value comes from: SOURCE or SINK. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set.rules[].right{type=MACHINE_STATUS}.status` | one of `INGREDIENT_SHORTAGE`, `WORKING`, `OUTPUT_FULL`, `NO_FUEL` | yes | The machine status to compare with. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.latch` | object | no | Keeps the entity enabled after its rule set is true, until the release rule set is true. |
| `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.latch.release` | the same as `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set` | yes | The rule set that disables the entity again when it is true. |
| `drills.configs[].overrides.extra_window_ticks` | integer ≥ 0 | no | Extra ticks at the start of each enable window that the generator makes for a drill into a chest. |
| `drills.configs[].position` | object | no | Where the drill is in the game, in tiles, from the blueprint. |
| `drills.configs[].position.x` | number | yes | The x coordinate, in tiles. |
| `drills.configs[].position.y` | number | yes | The y coordinate, in tiles. |
| `drills.configs[].direction` | integer 0 to 15 | no | The direction that the drill faces: 0 north, 4 east, 8 south, 12 west. |
| `drills.configs[].entity_number` | integer > 0 | no | The number of the drill in the blueprint of pasted_build. |

## inserters

| Field | Type | Required | Description |
|---|---|---|---|
| `inserters` | array of objects | yes | The inserters of the build. |
| `inserters[].id` | integer > 0 | no | The number that identifies the inserter in the configuration. |
| `inserters[].source` | one of 3 objects, by `type`: `belt`, `machine`, `chest` | yes | The belt, machine or chest from which the inserter takes items. |
| `inserters[].source{type=belt}.id` | integer > 0 | yes | The id of the belt. |
| `inserters[].source{type=belt}.near_lane` | `1` or `2` | no | The lane, 1 or 2, from which the inserter takes items first. |
| `inserters[].source{type=belt}.pickup_length` | `0.5` or `1`, default `1` | no | The length of belt from which the inserter can take items, in tiles. It is 1 on a straight belt or a bend, 0.5 at an underground belt end. |
| `inserters[].source{type=belt}.pickup_layout` | one of `side-straight`, `side-entrance`, `side-exit`, `front-entrance`, `front-exit`, `over-hood-exit`, `bend-right-upstream`, `front-straight-end`, `bend-right-open-side`, `bend-right-terminal`, `bend-left-upstream`, `bend-left-open-side`, `bend-left-terminal` | no | The layout of the belt at the pickup, which a manual underground pickup must have. |
| `inserters[].source{type=belt}.path_position` | object | no | Pickup midpoints in tiles along the belt path, by configured lane. A position on one of two lanes says that the other lane ends before the pickup and gives it no items. |
| `inserters[].source{type=belt}.path_position.1` | number ≥ 0 | no |  |
| `inserters[].source{type=belt}.path_position.2` | number ≥ 0 | no |  |
| `inserters[].source{type=belt}.pickup_lane_lines` | array of `1` or `2` | no | The physical lines of the bend, in the configured lanes’ order. |
| `inserters[].source{type=belt}.splitter_feeds` | array of objects | no | Inserters whose drops on an upstream belt can reach this pickup lane through splitters. |
| `inserters[].source{type=belt}.splitter_feeds[].inserter` | integer > 0 | yes |  |
| `inserters[].source{type=belt}.splitter_feeds[].belt` | integer > 0 | yes |  |
| `inserters[].source{type=belt}.splitter_feeds[].lane` | `1` or `2` | yes |  |
| `inserters[].source{type=belt}.splitter_feeds[].item` | object | yes | The item that can reach this pickup through the splitter. |
| `inserters[].source{type=belt}.splitter_feeds[].item.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `inserters[].source{type=belt}.splitter_feeds[].item.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `inserters[].source{type=belt}.front_end_supply` | one of `kept_fed`, `moving`, `drained` | no | Supply at a straight front pickup: both lanes are full and standing at opening and stay fed (kept_fed), are under-fed and moving (moving), or drain (drained). |
| `inserters[].source{type=belt}.pickup_supply` | any, see schema.ts | no | Not supported: the generator refuses a side-loaded pickup. |
| `inserters[].source{type=belt}.pickup_merge` | any, see schema.ts | no | Not supported: the generator refuses a side-loaded pickup. |
| `inserters[].source{type=belt}.pickup_capture` | one of 2 objects | no | What the blueprint import recorded about the belt at the pickup; a manual configuration does not have it. |
| `inserters[].source{type=belt}.pickup_capture{1}.status` | `supported` | yes | The generator supports this pickup. |
| `inserters[].source{type=belt}.pickup_capture{1}.model` | `belt` | yes | The model of the pickup: belt. |
| `inserters[].source{type=belt}.pickup_capture{1}.model_version` | `1` or `2` or `4` | yes | The version of the pickup model. |
| `inserters[].source{type=belt}.pickup_capture{1}.entity_type` | one of `transport-belt`, `underground-belt` | yes | The type of the belt at the pickup. |
| `inserters[].source{type=belt}.pickup_capture{1}.entity_name` | string | no | The prototype name of the belt at the pickup. |
| `inserters[].source{type=belt}.pickup_capture{1}.mirrored` | `true` | no | The inserter that takes from the upstream side of a right bend is mirrored. |
| `inserters[].source{type=belt}.pickup_capture{2}.status` | one of `unsupported`, `unclassified` | yes | The generator does not support this pickup, or the capture did not classify it. |
| `inserters[].source{type=belt}.pickup_capture{2}.entity_type` | string | no | The type of the entity at the pickup. |
| `inserters[].source{type=belt}.pickup_capture{2}.entity_name` | string | no | The prototype name of the entity at the pickup. |
| `inserters[].source{type=belt}.pickup_capture{2}.reason` | string | yes | Why the generator does not support the pickup. |
| `inserters[].source{type=belt}.drop` | object | no | Not used on a source: the generator refuses it, because a drop belongs on the sink. |
| `inserters[].source{type=belt}.drop.lane` | `1` or `2` | no | The lane on which the inserter drops items: 1 or 2, by its place in the belt's lanes. Without it the drop may land on either lane; then no drop onto the belt names a lane, and the belt lists the item on lane 1 and leaves lane 2 empty. |
| `inserters[].source{type=belt}.drop.position` | number | yes | Where the inserter drops along the belt, in tiles in the direction of travel. |
| `inserters[].source{type=belt}.drop.front_end_position` | number | no | The downstream edge of a straight turbo belt's last tile. The drop position must be 179 units of 1/256 tile before the edge after rounding each position to the nearest unit, with ties away from zero. An output_lines component claiming this drop falls back to the local lane. |
| `inserters[].source{type=machine}.path_position` | not allowed | no |  |
| `inserters[].source{type=machine}.id` | integer > 0 | yes | The id of the machine. |
| `inserters[].source{type=chest}.path_position` | not allowed | no |  |
| `inserters[].source{type=chest}.id` | integer > 0 | yes | The id of the chest. |
| `inserters[].sink` | one of 3 objects, by `type`: `belt`, `machine`, `chest` | yes | The belt, machine or chest into which the inserter puts items. |
| `inserters[].sink{type=belt}.path_position` | not allowed | no |  |
| `inserters[].sink{type=belt}.id` | integer > 0 | yes | The id of the belt. |
| `inserters[].sink{type=belt}.drop` | object | no | Where the inserter drops on a shared lane; give it to all inserters that drop on the belt, or to none. |
| `inserters[].sink{type=belt}.drop.lane` | `1` or `2` | no | The lane on which the inserter drops items: 1 or 2, by its place in the belt's lanes. Without it the drop may land on either lane; then no drop onto the belt names a lane, and the belt lists the item on lane 1 and leaves lane 2 empty. |
| `inserters[].sink{type=belt}.drop.position` | number | yes | Where the inserter drops along the belt, in tiles in the direction of travel. |
| `inserters[].sink{type=belt}.drop.front_end_position` | number | no | The downstream edge of a straight turbo belt's last tile. The drop position must be 179 units of 1/256 tile before the edge after rounding each position to the nearest unit, with ties away from zero. An output_lines component claiming this drop falls back to the local lane. |
| `inserters[].sink{type=belt}.drop_capture` | object | no | A note from the blueprint import that the drop side-loads onto another belt; it does not change the clock. |
| `inserters[].sink{type=belt}.drop_capture.status` | `side-loaded` | yes | The items that the inserter drops side-load onto another belt. |
| `inserters[].sink{type=belt}.drop_capture.tiles` | integer > 0 | yes | The number of belt tiles from the drop tile to the belt that the items side-load onto. |
| `inserters[].sink{type=belt}.belt_direction` | integer 0 to 15 | no | The direction in which the belt moves at the drop tile. |
| `inserters[].sink{type=machine}.path_position` | not allowed | no |  |
| `inserters[].sink{type=machine}.id` | integer > 0 | yes | The id of the machine. |
| `inserters[].sink{type=chest}.path_position` | not allowed | no |  |
| `inserters[].sink{type=chest}.id` | integer > 0 | yes | The id of the chest. |
| `inserters[].prototype` | string | no | The prototype name of the inserter in the game data; the default is "stack-inserter". |
| `inserters[].quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary` | no | The quality of the inserter, which sets how fast its arm turns; the default is "legendary". |
| `inserters[].stack_size` | integer > 0 | no | The number of items that the hand holds; the default is what all research gives. |
| `inserters[].filters` | array of objects | no | The items selected for a whitelist or excluded by a blacklist. |
| `inserters[].filters[].name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `inserters[].filters[].quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `inserters[].filter_mode` | one of `whitelist`, `blacklist` | no | A whitelist (default) selects the listed items. On supported belt pickups, a static blacklist skips the listed items. An empty blacklist skips none. |
| `inserters[].overrides` | object | no | Settings that replace what the generator chooses for this inserter. |
| `inserters[].overrides.animation` | object | no | Settings that replace the movement times of the inserter. |
| `inserters[].overrides.animation.pickup_duration_ticks` | integer > 0 | no | The number of ticks that the inserter takes to pick up items. |
| `inserters[].overrides.enable_control` | one of 4 objects, by `mode`: `AUTO`, `ALWAYS`, `CLOCKED`, `CONDITIONAL` | no | The Enable Control Strategy override of the inserter. |
| `inserters[].overrides.enable_control{mode=CLOCKED}.ranges` | array (at least 1) of objects | yes | The enable windows of the entity, as tick ranges of the period. |
| `inserters[].overrides.enable_control{mode=CLOCKED}.ranges[].start` | integer ≥ 0 | yes | First enabled tick in the period, counting from 0. |
| `inserters[].overrides.enable_control{mode=CLOCKED}.ranges[].end` | integer ≥ 0 | yes | Last enabled tick, inclusive. An end of 0 requires a start of 0. Older format 2 readers reject this one-tick window. |
| `inserters[].overrides.enable_control{mode=CLOCKED}.window_cycle_ticks` | integer > 0 | no | The period of these enable windows, in ticks; the default is the period of each clock. |
| `inserters[].overrides.enable_control{mode=CLOCKED}.decider_build_order` | integer ≥ 0 | no | The position, from 0, of the entity in the order in which the entities of the clock are wired to their decider combinators. |
| `inserters[].overrides.enable_control{mode=CLOCKED}.latency_ticks` | integer ≥ 0 | no | The circuit latency of these enable windows, in ticks. |
| `inserters[].overrides.enable_control{mode=CONDITIONAL}.rule_set` | the same as `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set` | yes | The rule set that enables the entity when it is true. |
| `inserters[].overrides.enable_control{mode=CONDITIONAL}.latch` | object | no | Keeps the entity enabled after its rule set is true, until the release rule set is true. |
| `inserters[].overrides.enable_control{mode=CONDITIONAL}.latch.release` | the same as `drills.configs[].overrides.enable_control{mode=CONDITIONAL}.rule_set` | yes | The rule set that disables the entity again when it is true. |
| `inserters[].position` | object | no | Where the inserter is in the game, in tiles, from the blueprint. |
| `inserters[].position.x` | number | yes | The x coordinate, in tiles. |
| `inserters[].position.y` | number | yes | The y coordinate, in tiles. |
| `inserters[].direction` | integer 0 to 15 | no | The direction that the inserter faces: 0 north, 4 east, 8 south, 12 west. |
| `inserters[].entity_number` | integer > 0 | no | The number of the inserter in the blueprint of pasted_build. |

## belts

| Field | Type | Required | Description |
|---|---|---|---|
| `belts` | array of one of 2 objects, by `strategy`: `normal`, `export` | yes | The belts of the build. |
| `belts[]{strategy=normal}.id` | integer > 0 | yes | The number that identifies the belt in the configuration. |
| `belts[]{strategy=normal}.type` | one of `transport-belt`, `fast-transport-belt`, `express-transport-belt`, `turbo-transport-belt` | yes | The prototype name of the belt. |
| `belts[]{strategy=normal}.flow_direction` | `0` or `4` or `8` or `12` | no | The direction in which the belt flows along the row of copies: 0 north, 4 east, 8 south, 12 west. Without it, the check runs the items in the two directions along the copies. A direction across copy_offset, on a lane that the copies share, is refused. |
| `belts[]{strategy=normal}.entity_number` | integer > 0 | no | The lowest number of the belt's pieces in the blueprint of pasted_build. |
| `belts[]{strategy=normal}.lanes` | array of exactly 2 | yes | The two lanes of the belt, the left lane in the direction of travel first. A lane with no item has a null ingredient. |
| `belts[]{strategy=normal}.lanes[0]` | object | yes |  |
| `belts[]{strategy=normal}.lanes[0].ingredient` | object or null, default `null` | no | The item on the lane. Null or omitted when the lane is empty. |
| `belts[]{strategy=normal}.lanes[0].ingredient.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `belts[]{strategy=normal}.lanes[0].ingredient.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `belts[]{strategy=normal}.lanes[0].stack_size` | integer > 0 | yes | The number of items in each stack on the lane. |
| `belts[]{strategy=normal}.lanes[0].supply_rate` | number > 0 | no | The items per second that come onto the lane where it starts. Outside supply defaults to the lane's capacity. A drill-fed lane omits this field and gets all its stone from the drill. |
| `belts[]{strategy=normal}.lanes[0].lane_end` | one of 3 objects, by `kind`: `dead_end`, `infinite`, `unknown` | no | The end of the lane. Without it, the role of the lane sets the end: an input or a buffer lane is a dead end, an output lane is an infinite end. |
| `belts[]{strategy=normal}.lanes[0].sharing` | one of `shared`, `per_copy` | no | shared (default): all copies take from or drop onto this lane. per_copy: each copy has a lane of its own. |
| `belts[]{strategy=normal}.lanes[0].supply_tiles` | number > 0 | no | The belt before copy 1's pickup, in tiles: from the middle of the first tile where the items come onto the lane to the middle of copy 1's pickup tile, along the flow. Without it, the items come onto the lane 1 tile before copy 1's pickup. |
| `belts[]{strategy=normal}.lanes[0].underground_entrances` | array of number | no | The underground entrances of a lane that the copies share: the middle of each entrance that has an exit after it, in tiles along the lane from the middle of copy 1's pickup tile, upstream negative, from upstream to downstream. A stack waits one tick at an entrance as in the game. Read only on a shared lane with a dead end. Without it, the lane runs as one line. |
| `belts[]{strategy=normal}.lanes[1]` | object | yes |  |
| `belts[]{strategy=normal}.lanes[1].ingredient` | object or null, default `null` | no | The item on the lane. Null or omitted when the lane is empty. |
| `belts[]{strategy=normal}.lanes[1].ingredient.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `belts[]{strategy=normal}.lanes[1].ingredient.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `belts[]{strategy=normal}.lanes[1].stack_size` | integer > 0 | yes | The number of items in each stack on the lane. |
| `belts[]{strategy=normal}.lanes[1].supply_rate` | number > 0 | no | The items per second that come onto the lane where it starts. Outside supply defaults to the lane's capacity. A drill-fed lane omits this field and gets all its stone from the drill. |
| `belts[]{strategy=normal}.lanes[1].lane_end` | one of 3 objects, by `kind`: `dead_end`, `infinite`, `unknown` | no | The end of the lane. Without it, the role of the lane sets the end: an input or a buffer lane is a dead end, an output lane is an infinite end. |
| `belts[]{strategy=normal}.lanes[1].sharing` | one of `shared`, `per_copy` | no | shared (default): all copies take from or drop onto this lane. per_copy: each copy has a lane of its own. |
| `belts[]{strategy=normal}.lanes[1].supply_tiles` | number > 0 | no | The belt before copy 1's pickup, in tiles: from the middle of the first tile where the items come onto the lane to the middle of copy 1's pickup tile, along the flow. Without it, the items come onto the lane 1 tile before copy 1's pickup. |
| `belts[]{strategy=normal}.lanes[1].underground_entrances` | array of number | no | The underground entrances of a lane that the copies share: the middle of each entrance that has an exit after it, in tiles along the lane from the middle of copy 1's pickup tile, upstream negative, from upstream to downstream. A stack waits one tick at an entrance as in the game. Read only on a shared lane with a dead end. Without it, the lane runs as one line. |
| `belts[]{strategy=export}.id` | integer > 0 | yes | The number that identifies the belt in the configuration. |
| `belts[]{strategy=export}.type` | one of `transport-belt`, `fast-transport-belt`, `express-transport-belt`, `turbo-transport-belt` | yes | The prototype name of the belt. |
| `belts[]{strategy=export}.flow_direction` | `0` or `4` or `8` or `12` | no | The direction in which the belt flows along the row of copies: 0 north, 4 east, 8 south, 12 west. Without it, the check runs the items in the two directions along the copies. A direction across copy_offset, on a lane that the copies share, is refused. |
| `belts[]{strategy=export}.entity_number` | integer > 0 | no | The lowest number of the belt's pieces in the blueprint of pasted_build. |
| `belts[]{strategy=export}.lanes` | array of exactly 2 | yes | The two lanes of the belt, the left lane in the direction of travel first. A lane with no item has a null ingredient. |
| `belts[]{strategy=export}.lanes[0]` | object | yes |  |
| `belts[]{strategy=export}.lanes[0].ingredient` | object or null, default `null` | no | The item on the lane. Null or omitted when the lane is empty. |
| `belts[]{strategy=export}.lanes[0].ingredient.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `belts[]{strategy=export}.lanes[0].ingredient.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `belts[]{strategy=export}.lanes[0].stack_size` | integer > 0 | yes | The number of items in each stack on the lane. |
| `belts[]{strategy=export}.lanes[0].supply_rate` | number > 0 | no | The items per second that come onto the lane where it starts. Outside supply defaults to the lane's capacity. A drill-fed lane omits this field and gets all its stone from the drill. |
| `belts[]{strategy=export}.lanes[0].lane_end` | one of 3 objects, by `kind`: `dead_end`, `infinite`, `unknown` | no | The end of the lane. Without it, the role of the lane sets the end: an input or a buffer lane is a dead end, an output lane is an infinite end. |
| `belts[]{strategy=export}.lanes[0].sharing` | one of `shared`, `per_copy` | no | shared (default): all copies take from or drop onto this lane. per_copy: each copy has a lane of its own. |
| `belts[]{strategy=export}.lanes[0].supply_tiles` | number > 0 | no | The belt before copy 1's pickup, in tiles: from the middle of the first tile where the items come onto the lane to the middle of copy 1's pickup tile, along the flow. Without it, the items come onto the lane 1 tile before copy 1's pickup. |
| `belts[]{strategy=export}.lanes[0].underground_entrances` | array of number | no | The underground entrances of a lane that the copies share: the middle of each entrance that has an exit after it, in tiles along the lane from the middle of copy 1's pickup tile, upstream negative, from upstream to downstream. A stack waits one tick at an entrance as in the game. Read only on a shared lane with a dead end. Without it, the lane runs as one line. |
| `belts[]{strategy=export}.lanes[0].consumption_per_second` | number > 0 | no | The items per second that entities outside the configuration take off this lane. |
| `belts[]{strategy=export}.lanes[1]` | object | yes |  |
| `belts[]{strategy=export}.lanes[1].ingredient` | object or null, default `null` | no | The item on the lane. Null or omitted when the lane is empty. |
| `belts[]{strategy=export}.lanes[1].ingredient.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `belts[]{strategy=export}.lanes[1].ingredient.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `belts[]{strategy=export}.lanes[1].stack_size` | integer > 0 | yes | The number of items in each stack on the lane. |
| `belts[]{strategy=export}.lanes[1].supply_rate` | number > 0 | no | The items per second that come onto the lane where it starts. Outside supply defaults to the lane's capacity. A drill-fed lane omits this field and gets all its stone from the drill. |
| `belts[]{strategy=export}.lanes[1].lane_end` | one of 3 objects, by `kind`: `dead_end`, `infinite`, `unknown` | no | The end of the lane. Without it, the role of the lane sets the end: an input or a buffer lane is a dead end, an output lane is an infinite end. |
| `belts[]{strategy=export}.lanes[1].sharing` | one of `shared`, `per_copy` | no | shared (default): all copies take from or drop onto this lane. per_copy: each copy has a lane of its own. |
| `belts[]{strategy=export}.lanes[1].supply_tiles` | number > 0 | no | The belt before copy 1's pickup, in tiles: from the middle of the first tile where the items come onto the lane to the middle of copy 1's pickup tile, along the flow. Without it, the items come onto the lane 1 tile before copy 1's pickup. |
| `belts[]{strategy=export}.lanes[1].underground_entrances` | array of number | no | The underground entrances of a lane that the copies share: the middle of each entrance that has an exit after it, in tiles along the lane from the middle of copy 1's pickup tile, upstream negative, from upstream to downstream. A stack waits one tick at an entrance as in the game. Read only on a shared lane with a dead end. Without it, the lane runs as one line. |
| `belts[]{strategy=export}.lanes[1].consumption_per_second` | number > 0 | no | The items per second that entities outside the configuration take off this lane. |

## chests

| Field | Type | Required | Description |
|---|---|---|---|
| `chests` | array of one of 6 objects, by `type`: `buffer-chest`, `infinity-chest`, `car`, `tank`, `cargo-wagon`, `rocket-silo` | no | The chests of the build, and the cars, tanks, cargo wagons and rocket silos that it uses as chests. |
| `chests[]{type=buffer-chest}.id` | integer > 0 | yes | The number that identifies the chest in the configuration. |
| `chests[]{type=buffer-chest}.storage_size` | integer > 0 | yes | The number of slots of the chest. |
| `chests[]{type=buffer-chest}.item_filter` | object | yes | The name of the one item that the chest holds. |
| `chests[]{type=buffer-chest}.item_filter.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `chests[]{type=buffer-chest}.item_filter.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `chests[]{type=buffer-chest}.prototype` | string | no | The prototype name of the chest in the game data, for example "steel-chest". |
| `chests[]{type=buffer-chest}.position` | object | no | Where the chest is in the game, in tiles, from the blueprint. |
| `chests[]{type=buffer-chest}.position.x` | number | yes | The x coordinate, in tiles. |
| `chests[]{type=buffer-chest}.position.y` | number | yes | The y coordinate, in tiles. |
| `chests[]{type=buffer-chest}.entity_number` | integer > 0 | no | The number of the chest in the blueprint of pasted_build. |
| `chests[]{type=infinity-chest}.id` | integer > 0 | yes | The number that identifies the chest in the configuration. |
| `chests[]{type=infinity-chest}.item_filter` | array of objects, default `[]` | no | The items that the chest supplies or, with a request_count of 0, removes. |
| `chests[]{type=infinity-chest}.item_filter[].item_name` | object | yes | The name of the item that the filter is for. |
| `chests[]{type=infinity-chest}.item_filter[].item_name.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `chests[]{type=infinity-chest}.item_filter[].item_name.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `chests[]{type=infinity-chest}.item_filter[].request_count` | integer ≥ 0 | yes | The number of items that the chest keeps. With 0 the chest removes the item. |
| `chests[]{type=infinity-chest}.remove_unfiltered_items` | boolean | no | Whether the chest removes the items that are not in its filters. |
| `chests[]{type=infinity-chest}.position` | object | no | Where the chest is in the game, in tiles, from the blueprint. |
| `chests[]{type=infinity-chest}.position.x` | number | yes | The x coordinate, in tiles. |
| `chests[]{type=infinity-chest}.position.y` | number | yes | The y coordinate, in tiles. |
| `chests[]{type=infinity-chest}.entity_number` | integer > 0 | no | The number of the chest in the blueprint of pasted_build. |
| `chests[]{type=car}.id` | integer > 0 | yes | The number that identifies the entity in the configuration. |
| `chests[]{type=car}.slot_filters` | array of one of 2 objects | no | The slots that take one item only, or no item. |
| `chests[]{type=car}.slot_filters[]{1}.slot` | integer > 0 | yes | The slot number, from 1. |
| `chests[]{type=car}.slot_filters[]{1}.item` | object | yes | The only item that the slot takes. |
| `chests[]{type=car}.slot_filters[]{1}.item.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `chests[]{type=car}.slot_filters[]{1}.item.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `chests[]{type=car}.slot_filters[]{1}.blocked` | not allowed | no | Not used with item. |
| `chests[]{type=car}.slot_filters[]{2}.slot` | integer > 0 | yes | The slot number, from 1. |
| `chests[]{type=car}.slot_filters[]{2}.blocked` | `true` | yes | The slot takes no item. |
| `chests[]{type=car}.slot_filters[]{2}.item` | not allowed | no | Not used with blocked. |
| `chests[]{type=car}.contents` | array of objects | no | The items that the entity holds when the build starts. |
| `chests[]{type=car}.contents[].slot` | integer > 0 | yes | The slot number, from 1. |
| `chests[]{type=car}.contents[].item` | object | yes | The name of the item in the slot. |
| `chests[]{type=car}.contents[].item.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `chests[]{type=car}.contents[].item.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `chests[]{type=car}.contents[].count` | integer > 0 | yes | The number of items in the slot, at most one stack. |
| `chests[]{type=car}.storage_size` | any, see schema.ts | no | Not used: the game data gives the slots, and the generator refuses a configuration with this field. |
| `chests[]{type=car}.position` | object | no | Where the entity is in the game, in tiles, from the blueprint. |
| `chests[]{type=car}.position.x` | number | yes | The x coordinate, in tiles. |
| `chests[]{type=car}.position.y` | number | yes | The y coordinate, in tiles. |
| `chests[]{type=car}.entity_number` | integer > 0 | no | The number of the entity in the blueprint of pasted_build. |
| `chests[]{type=tank}.id` | integer > 0 | yes | The number that identifies the entity in the configuration. |
| `chests[]{type=tank}.slot_filters` | array of one of 2 objects | no | The slots that take one item only, or no item. |
| `chests[]{type=tank}.slot_filters[]{1}.slot` | integer > 0 | yes | The slot number, from 1. |
| `chests[]{type=tank}.slot_filters[]{1}.item` | object | yes | The only item that the slot takes. |
| `chests[]{type=tank}.slot_filters[]{1}.item.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `chests[]{type=tank}.slot_filters[]{1}.item.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `chests[]{type=tank}.slot_filters[]{1}.blocked` | not allowed | no | Not used with item. |
| `chests[]{type=tank}.slot_filters[]{2}.slot` | integer > 0 | yes | The slot number, from 1. |
| `chests[]{type=tank}.slot_filters[]{2}.blocked` | `true` | yes | The slot takes no item. |
| `chests[]{type=tank}.slot_filters[]{2}.item` | not allowed | no | Not used with blocked. |
| `chests[]{type=tank}.contents` | array of objects | no | The items that the entity holds when the build starts. |
| `chests[]{type=tank}.contents[].slot` | integer > 0 | yes | The slot number, from 1. |
| `chests[]{type=tank}.contents[].item` | object | yes | The name of the item in the slot. |
| `chests[]{type=tank}.contents[].item.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `chests[]{type=tank}.contents[].item.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `chests[]{type=tank}.contents[].count` | integer > 0 | yes | The number of items in the slot, at most one stack. |
| `chests[]{type=tank}.storage_size` | any, see schema.ts | no | Not used: the game data gives the slots, and the generator refuses a configuration with this field. |
| `chests[]{type=tank}.position` | object | no | Where the entity is in the game, in tiles, from the blueprint. |
| `chests[]{type=tank}.position.x` | number | yes | The x coordinate, in tiles. |
| `chests[]{type=tank}.position.y` | number | yes | The y coordinate, in tiles. |
| `chests[]{type=tank}.entity_number` | integer > 0 | no | The number of the entity in the blueprint of pasted_build. |
| `chests[]{type=cargo-wagon}.id` | integer > 0 | yes | The number that identifies the entity in the configuration. |
| `chests[]{type=cargo-wagon}.slot_filters` | array of one of 2 objects | no | The slots that take one item only, or no item. |
| `chests[]{type=cargo-wagon}.slot_filters[]{1}.slot` | integer > 0 | yes | The slot number, from 1. |
| `chests[]{type=cargo-wagon}.slot_filters[]{1}.item` | object | yes | The only item that the slot takes. |
| `chests[]{type=cargo-wagon}.slot_filters[]{1}.item.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `chests[]{type=cargo-wagon}.slot_filters[]{1}.item.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `chests[]{type=cargo-wagon}.slot_filters[]{1}.blocked` | not allowed | no | Not used with item. |
| `chests[]{type=cargo-wagon}.slot_filters[]{2}.slot` | integer > 0 | yes | The slot number, from 1. |
| `chests[]{type=cargo-wagon}.slot_filters[]{2}.blocked` | `true` | yes | The slot takes no item. |
| `chests[]{type=cargo-wagon}.slot_filters[]{2}.item` | not allowed | no | Not used with blocked. |
| `chests[]{type=cargo-wagon}.contents` | array of objects | no | The items that the entity holds when the build starts. |
| `chests[]{type=cargo-wagon}.contents[].slot` | integer > 0 | yes | The slot number, from 1. |
| `chests[]{type=cargo-wagon}.contents[].item` | object | yes | The name of the item in the slot. |
| `chests[]{type=cargo-wagon}.contents[].item.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `chests[]{type=cargo-wagon}.contents[].item.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `chests[]{type=cargo-wagon}.contents[].count` | integer > 0 | yes | The number of items in the slot, at most one stack. |
| `chests[]{type=cargo-wagon}.storage_size` | any, see schema.ts | no | Not used: the game data gives the slots, and the generator refuses a configuration with this field. |
| `chests[]{type=cargo-wagon}.position` | object | no | Where the entity is in the game, in tiles, from the blueprint. |
| `chests[]{type=cargo-wagon}.position.x` | number | yes | The x coordinate, in tiles. |
| `chests[]{type=cargo-wagon}.position.y` | number | yes | The y coordinate, in tiles. |
| `chests[]{type=cargo-wagon}.entity_number` | integer > 0 | no | The number of the entity in the blueprint of pasted_build. |
| `chests[]{type=cargo-wagon}.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary` | no | The quality of the wagon, which sets its slots; the default is "normal". |
| `chests[]{type=rocket-silo}.id` | integer > 0 | yes | The number that identifies the rocket silo in the configuration. |
| `chests[]{type=rocket-silo}.recipe_quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary` | no | The quality of the rocket part recipe; the default is "normal". |
| `chests[]{type=rocket-silo}.crafting_speed` | number > 0 | no | The crafting speed of the rocket silo, which sets its automated insertion limit. |
| `chests[]{type=rocket-silo}.productivity` | number ≥ 0 | no | The productivity bonus of the rocket silo, which changes nothing at this time. |
| `chests[]{type=rocket-silo}.contents` | array of objects | no | The items that the rocket silo holds when the build starts. The simulator does not support it yet and refuses it. |
| `chests[]{type=rocket-silo}.contents[].item` | object | yes | The name of the item. |
| `chests[]{type=rocket-silo}.contents[].item.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `chests[]{type=rocket-silo}.contents[].item.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `chests[]{type=rocket-silo}.contents[].count` | integer > 0 | yes | The number of items. |
| `chests[]{type=rocket-silo}.remove_cargo` | boolean | no | Whether the cargo is taken out of the rocket silo continuously, so that the silo does not fill. No launch is modelled. |
| `chests[]{type=rocket-silo}.storage_size` | any, see schema.ts | no | Not used: the game data gives the slots, and the generator refuses a configuration with this field. |
| `chests[]{type=rocket-silo}.position` | object | no | Where the rocket silo is in the game, in tiles, from the blueprint. |
| `chests[]{type=rocket-silo}.position.x` | number | yes | The x coordinate, in tiles. |
| `chests[]{type=rocket-silo}.position.y` | number | yes | The y coordinate, in tiles. |
| `chests[]{type=rocket-silo}.entity_number` | integer > 0 | no | The number of the rocket silo in the blueprint of pasted_build. |

## overrides

| Field | Type | Required | Description |
|---|---|---|---|
| `overrides` | object | no | Settings that replace what the generator chooses for the configuration. |
| `overrides.terminal_swing_count` | integer > 0 | no | The number of output swings in a row of each output machine, or the average where output machines of unequal speed can get unequal shares; where a container stands between the machines and their output inserters, the machines can make another number; for an item to destroy, the number of input swings in a row of each machine that destroys it; without it, the generator chooses the number. |
| `overrides.search_for_fewer_wake_ups` | boolean | no | Whether the generator always tries all searches that apply, the search for repeated groups included, to find a clock with fewer wakeups. |
| `overrides.check_start_dependence` | boolean | no | Whether the generator tests each clock from more starts than the one it is judged from (judged_start). |
| `overrides.judged_start` | one of `cold`, `backpressure` | no | The start every clock is judged from: the backpressure start (the default: the unclocked part of the build filled until it settles, then the clock), or the cold start. |
| `overrides.disturbance_trials_on_copies` | boolean | no | Whether the generator makes the disturbance trials again on the copies that share a lane. |
| `overrides.kick_start_items` | integer ≥ 0 | no | The kick start: the number of its own product that a machine gets before its clock starts, when its recipe uses that product. |
| `overrides.derive_clock_windows` | boolean | no | Whether the generator finds the enable windows of other inserters from a run in which only the output inserters have a clock. |

## output_belt

| Field | Type | Required | Description |
|---|---|---|---|
| `output_belt` | object | no | The output belt: the side belt that each copy's output inserter drops on, and the stretches of belt from the copies to the infinite end, in tiles. Where the output inserters that it names drop onto turbo belts with stacks of 4, the run of the copies moves the output on it, and an output blockage shuts its infinite end. Any other output belt is not checked. |
| `output_belt.side_belt` | object | no | The side belt that each copy's output inserter drops on, the same for every copy that has one. An output inserter that `side_belts` names has the side belt of its entry instead. |
| `output_belt.side_belt.lane` | one of `left`, `right` | yes | The lane of the side belt that the output inserter drops on: "left" or "right" in the direction of travel. |
| `output_belt.side_belt.tiles` | integer > 0 | yes | The steps from the drop tile to the tile that the side belt side-loads onto: one step for each belt entity, and the tiles between its ends for an underground pair. This is the number that `drop_capture.tiles` holds. On a drop tile and one curve, it is 2. |
| `output_belt.side_belt.left_curves` | integer ≥ 0 | no | The left curves of the side belt after its drop tile. |
| `output_belt.side_belt.right_curves` | integer ≥ 0 | no | The right curves of the side belt after its drop tile. |
| `output_belt.side_belt.drop_tile` | object | no | The belt curve that the output inserter drops onto. Leave it out where the drop tile is a straight belt. |
| `output_belt.side_belt.drop_tile.curve` | one of `left`, `right` | yes | The output inserter drops onto a belt curve that turns left or right in the direction of travel. The curve is the drop tile itself: do not count it in `left_curves` or `right_curves`. |
| `output_belt.side_belts` | array (at least 1) of objects | no | Side belts of some output inserters, each by their numbers, for a copy whose output inserters do not drop on side belts of one shape. An output inserter that no entry names has `side_belt`. |
| `output_belt.side_belts[].lane` | one of `left`, `right` | yes | The lane of the side belt that the output inserter drops on: "left" or "right" in the direction of travel. |
| `output_belt.side_belts[].tiles` | integer > 0 | yes | The steps from the drop tile to the tile that the side belt side-loads onto: one step for each belt entity, and the tiles between its ends for an underground pair. This is the number that `drop_capture.tiles` holds. On a drop tile and one curve, it is 2. |
| `output_belt.side_belts[].left_curves` | integer ≥ 0 | no | The left curves of the side belt after its drop tile. |
| `output_belt.side_belts[].right_curves` | integer ≥ 0 | no | The right curves of the side belt after its drop tile. |
| `output_belt.side_belts[].drop_tile` | object | no | The belt curve that the output inserter drops onto. Leave it out where the drop tile is a straight belt. |
| `output_belt.side_belts[].drop_tile.curve` | one of `left`, `right` | yes | The output inserter drops onto a belt curve that turns left or right in the direction of travel. The curve is the drop tile itself: do not count it in `left_curves` or `right_curves`. |
| `output_belt.side_belts[].outputs` | array (at least 1) of integer > 0 | yes | The numbers of the output inserters that drop on this side belt (see `drop`). Each number is in one entry. |
| `output_belt.stretch_groups` | array (at least 1) of array (at least 1) of integer > 0 | no | The groups of stretches that join: a side load of a stretch or the splitter joins stretches of one group only. Each group has exactly one infinite end. State it where the output belt has several infinite ends that do not join. Without it, all stretches are one group, with one infinite end. |
| `output_belt.stretches` | array (at least 1) of objects | yes | The stretches of the output belt, each from where items first come onto it to where it ends. Stretch 1 is the first. |
| `output_belt.stretches[].points` | array (at least 1) of objects | yes | The points of the stretch, upstream first. |
| `output_belt.stretches[].points[].tiles` | integer > 0 | no | The steps from the previous point to this point. Each belt entity is one step. An underground pair is the tiles between its ends. The tile that a stretch side-loads onto, the splitter and the infinite end are one step each. After a point that lists copies, count from the last copy of the list. The first point of a stretch has no tiles. |
| `output_belt.stretches[].points[].left_curves` | integer ≥ 0 | no | The left curves between the previous point and this point. |
| `output_belt.stretches[].points[].right_curves` | integer ≥ 0 | no | The right curves between the previous point and this point. |
| `output_belt.stretches[].points[].side_load` | array (at least 1) of integer > 0 or object | no | What side-loads onto this point: a list of copies, or another stretch. A side load is stated once, at the point that takes it. The first copy of a list side-loads at this point, and each next copy `setpoint.copy_offset` further along the stretch. |
| `output_belt.stretches[].points[].side_load.stretch` | integer > 0 | yes | The stretch, from 1, that side-loads onto this point from its last point. |
| `output_belt.stretches[].points[].lane` | one of `left`, `right` | no | The lane that takes the side load or the drop: "left" or "right" in the direction of travel. |
| `output_belt.stretches[].points[].layout` | one of `side-straight`, `side-entrance`, `side-exit` | no | The belt piece that takes the side load, as `pickup_layout` names it: side-straight (a straight belt), side-entrance (an underground entrance) or side-exit (an underground exit). |
| `output_belt.stretches[].points[].drop` | integer > 0 | no | The copy, from 1, with the output inserter that drops onto this point. Where a copy has k output inserters, number (c - 1) k + j is the j-th of them in the config of copy c. |
| `output_belt.stretches[].points[].drop_tile` | one of 3 objects | no | With `drop`: the tile that the output inserter drops onto, where it is not a straight belt beside the inserter. It is an underground entrance or exit, a belt curve, or a straight belt in line with the inserter. |
| `output_belt.stretches[].points[].drop_tile{1}.underground` | one of `entrance`, `exit` | yes | The underground belt entity the output inserter drops onto: entrance or exit. |
| `output_belt.stretches[].points[].drop_tile{1}.inserter` | one of `beside`, `upstream`, `downstream` | yes | Where the output inserter stands: beside the entity, or in line with the belt, upstream or downstream of it. |
| `output_belt.stretches[].points[].drop_tile{1}.tunnel_tiles` | integer ≥ 0 | no | The tiles between the underground entrance and its exit, 0 where they stand next to each other. With 2 tiles or more, a hand that drops from beside or from upstream onto an empty lane puts its first four stacks down after 0, 1, 3 and 5 ticks. With fewer tiles, or without this value, the ticks are 0, 1, 2 and 4. |
| `output_belt.stretches[].points[].drop_tile{2}.curve` | one of `left`, `right` | yes | The output inserter drops onto a belt curve that turns left or right in the direction of travel. The curve is the drop tile itself: do not count it in `left_curves` or `right_curves`. |
| `output_belt.stretches[].points[].drop_tile{3}.belt` | `straight` | yes | The output inserter stands in line with a straight belt. Beside a straight belt, leave out `drop_tile`. |
| `output_belt.stretches[].points[].drop_tile{3}.inserter` | one of `upstream`, `downstream` | yes | Where the output inserter stands: upstream or downstream of the belt. |
| `output_belt.stretches[].points[].splitter_input` | one of `left`, `right` | no | The splitter's input that this stretch ends in: "left" or "right" in the direction of travel. |
| `output_belt.stretches[].points[].splitter_output` | one of `left`, `right` | no | The splitter's output that this stretch starts at: "left" or "right" in the direction of travel. |
| `output_belt.stretches[].points[].lane_end` | object | no | The infinite end of the output belt, on the last point of its stretch. |
| `output_belt.stretches[].points[].lane_end.kind` | `infinite` | yes | infinite: the items leave the build here, at the capacity of the lane. |
| `output_belt.splitter` | object | no | The splitter of the output belt, with its priorities. Its inputs and outputs are the points that name them. |
| `output_belt.splitter.input_priority` | one of `left`, `right` | yes | The input priority of the splitter: "left" or "right". The generator does not accept "none". |
| `output_belt.splitter.output_priority` | one of `left`, `right` | yes | The output priority of the splitter: "left" or "right". The generator does not accept "none". |

## output_lines

| Field | Type | Required | Description |
|---|---|---|---|
| `output_lines` | one of 2 objects | no | The output lines: the belt lines from the output inserters to where the items leave the build, as the import reads them from the blueprint. The import writes this section; a config written by hand states output_belt instead. A config states output_belt or output_lines, not both. |
| `output_lines{1}.lines` | array of objects | yes | The lines, each one transport line of one belt entity. |
| `output_lines{1}.lines[].id` | string, not empty | yes | The id of the line. The import writes `<entity number>/<transport line index>`; a drain it adds is `drain/<entity number>/<transport line index>`. |
| `output_lines{1}.lines[].length` | integer > 0 | yes | The length of the line, in 1/256 tile, as the game has it: 256 for a straight belt. |
| `output_lines{1}.lines[].feeds` | string, not empty | no | The line that this line feeds in-line. |
| `output_lines{1}.lines[].end` | one of `shut`, `loader` | no | The end of the line: shut (a dead end, which holds the items) or loader (a loader that takes the items off the belt). |
| `output_lines{1}.lines[].entity` | integer > 0 | no | The entity number of the belt piece in the blueprint. |
| `output_lines{1}.lines[].line` | integer > 0 | no | The index of the transport line on that belt piece. |
| `output_lines{1}.side_loads` | array of objects | yes | The side loads: a sender lane that goes onto a receiving lane from the side. |
| `output_lines{1}.side_loads[].sender` | string, not empty | yes | The last line of the sender lane. |
| `output_lines{1}.side_loads[].receiver` | string, not empty | yes | The line of the receiving lane that the sender lane goes onto. |
| `output_lines{1}.side_loads[].side` | one of `downstream`, `upstream` | yes | The side of the receiving belt that the sender lane comes from: downstream or upstream. |
| `output_lines{1}.side_loads[].onto` | one of `belt`, `underground-exit`, `underground-entrance` | yes | The belt entity of the receiving lane: belt, underground-exit or underground-entrance. |
| `output_lines{1}.splitters` | array of objects | yes | The splitters, by their lines. |
| `output_lines{1}.splitters[].inputs` | object | yes | The input lines of the splitter. |
| `output_lines{1}.splitters[].inputs.left` | array of exactly 2 | yes | The left input. |
| `output_lines{1}.splitters[].inputs.left[0]` | string, not empty | yes | The line of lane 1. |
| `output_lines{1}.splitters[].inputs.left[1]` | string, not empty | yes | The line of lane 2. |
| `output_lines{1}.splitters[].inputs.right` | array of exactly 2 | yes | The right input. |
| `output_lines{1}.splitters[].inputs.right[0]` | string, not empty | yes | The line of lane 1. |
| `output_lines{1}.splitters[].inputs.right[1]` | string, not empty | yes | The line of lane 2. |
| `output_lines{1}.splitters[].outputs` | object | yes | The output lines of the splitter. |
| `output_lines{1}.splitters[].outputs.left` | array of exactly 2 | yes | The left output. |
| `output_lines{1}.splitters[].outputs.left[0]` | string, not empty | yes | The line of lane 1. |
| `output_lines{1}.splitters[].outputs.left[1]` | string, not empty | yes | The line of lane 2. |
| `output_lines{1}.splitters[].outputs.right` | array of exactly 2 | yes | The right output. |
| `output_lines{1}.splitters[].outputs.right[0]` | string, not empty | yes | The line of lane 1. |
| `output_lines{1}.splitters[].outputs.right[1]` | string, not empty | yes | The line of lane 2. |
| `output_lines{1}.splitters[].input_priority` | one of `left`, `right`, `none` | yes | The input priority, as it is set in the game: left, right or none. |
| `output_lines{1}.splitters[].output_priority` | one of `left`, `right`, `none` | yes | The output priority, as it is set in the game: left, right or none. |
| `output_lines{1}.drops` | array of objects | yes | Where each output inserter of each copy drops onto the lines. |
| `output_lines{1}.drops[].inserter` | integer > 0 | yes | The id of the inserter in the config (its place in `inserters`, from 1, where it has no id). |
| `output_lines{1}.drops[].copy` | integer > 0 | yes | The copy of the inserter, from 1. |
| `output_lines{1}.drops[].entity` | integer > 0 or null | yes | The entity number of the inserter in the blueprint, or null. |
| `output_lines{1}.drops[].line` | string, not empty | yes | The line that the inserter drops on. |
| `output_lines{1}.drops[].spot` | integer ≥ 0 | yes | Where the inserter puts its stacks down, in 1/256 tile from the end of the line. |
| `output_lines{1}.terminal_lanes` | array of objects | yes | The config belt and lane of each line with an end. |
| `output_lines{1}.terminal_lanes[].line` | string, not empty | yes | A line with an end. |
| `output_lines{1}.terminal_lanes[].belt` | integer > 0 | yes | The id of the config belt that the line is a lane of. |
| `output_lines{1}.terminal_lanes[].lane` | integer > 0 | yes | The entry of that belt's `lanes`, from 1, whose item the line carries. |
| `output_lines{1}.terminal_lanes[].physical` | one of `1`, `2` | yes | The transport line of the belt, 1 or 2. |
| `output_lines{1}.copies` | integer > 0 | yes | The copies that the lines hold. |
| `output_lines{1}.fallbacks` | array of objects | yes | The inserters whose drops are not on the lines, each with its rule. |
| `output_lines{1}.fallbacks[].inserter` | integer > 0 | yes | The id of the inserter in the config. |
| `output_lines{1}.fallbacks[].copy` | integer > 0 | yes | The copy of the inserter, from 1. |
| `output_lines{1}.fallbacks[].entity` | integer > 0 or null | yes | The entity number of the inserter in the blueprint, or null. |
| `output_lines{1}.fallbacks[].rule` | one of `drop-no-rule`, `loader-end-not-modelled`, `splitter-priority-none`, `splitter-several`, `splitter-filtered`, `belt-not-modelled`, `pickup-from-line`, `other-feed`, `cycle-no-end`, `graph-refused`, `runtime-refused` | yes | Why the drop is not on the output lines. |
| `output_lines{1}.fallbacks[].reason` | string | yes | The words of the note. |
| `output_lines{1}.fallbacks[].cause` | one of `unmapped-drop`, `item-mismatch`, `copies-mismatch`, `belts-kept`, `belts-replaced`, `shut-lane`, `other-item`, `drop-placement`, `missing-exit`, `belt-stack-size`, `splitter-or-loader-drop` | no | The specific cause where more than one shares a rule. |
| `output_lines{2}.fallbacks` | array of objects | yes | The inserters whose drops are not on the lines, each with its rule. |
| `output_lines{2}.fallbacks[].inserter` | integer > 0 | yes | The id of the inserter in the config. |
| `output_lines{2}.fallbacks[].copy` | integer > 0 | yes | The copy of the inserter, from 1. |
| `output_lines{2}.fallbacks[].entity` | integer > 0 or null | yes | The entity number of the inserter in the blueprint, or null. |
| `output_lines{2}.fallbacks[].rule` | one of `drop-no-rule`, `loader-end-not-modelled`, `splitter-priority-none`, `splitter-several`, `splitter-filtered`, `belt-not-modelled`, `pickup-from-line`, `other-feed`, `cycle-no-end`, `graph-refused`, `runtime-refused` | yes | Why the drop is not on the output lines. |
| `output_lines{2}.fallbacks[].reason` | string | yes | The words of the note. |
| `output_lines{2}.fallbacks[].cause` | one of `unmapped-drop`, `item-mismatch`, `copies-mismatch`, `belts-kept`, `belts-replaced`, `shut-lane`, `other-item`, `drop-placement`, `missing-exit`, `belt-stack-size`, `splitter-or-loader-drop` | no | The specific cause where more than one shares a rule. |

## fluid_topology

| Field | Type | Required | Description |
|---|---|---|---|
| `fluid_topology` | object | no |  |
| `fluid_topology.prototype_version` | string | yes |  |
| `fluid_topology.prototype_build` | integer > 0 | yes |  |
| `fluid_topology.blueprint_version` | string or null | yes |  |
| `fluid_topology.machines` | array of objects | yes |  |
| `fluid_topology.machines[].entity_number` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.machines[].machine_id` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.machines[].prototype` | string | yes |  |
| `fluid_topology.machines[].recipe` | string | yes |  |
| `fluid_topology.machines[].quality` | string | yes |  |
| `fluid_topology.machines[].recipe_quality` | string | yes |  |
| `fluid_topology.machines[].crafting_speed` | number > 0 | yes |  |
| `fluid_topology.machines[].productivity` | number | yes |  |
| `fluid_topology.machines[].position` | object | yes |  |
| `fluid_topology.machines[].position.x` | number | yes |  |
| `fluid_topology.machines[].position.y` | number | yes |  |
| `fluid_topology.machines[].direction` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.machines[].mirror` | boolean | yes |  |
| `fluid_topology.machines[].boxes` | array of objects | yes |  |
| `fluid_topology.machines[].boxes[].id` | string, not empty | yes |  |
| `fluid_topology.machines[].boxes[].index` | integer > 0 | yes |  |
| `fluid_topology.machines[].boxes[].role` | one of `input`, `output` | yes |  |
| `fluid_topology.machines[].boxes[].fluid` | string | yes |  |
| `fluid_topology.machines[].boxes[].amount` | number or null | yes |  |
| `fluid_topology.machines[].boxes[].multiplier` | number > 0 | yes |  |
| `fluid_topology.machines[].boxes[].prototype_volumes` | array of number > 0 or null | yes |  |
| `fluid_topology.machines[].boxes[].live_ports` | integer ≥ 0 | yes |  |
| `fluid_topology.machines[].boxes[].system` | string, not empty | yes |  |
| `fluid_topology.machines[].boxes[].segments` | array of string, not empty | yes |  |
| `fluid_topology.machines[].boxes[].ports` | array of objects | yes |  |
| `fluid_topology.machines[].boxes[].ports[].id` | string, not empty | yes |  |
| `fluid_topology.machines[].boxes[].ports[].position` | object | yes |  |
| `fluid_topology.machines[].boxes[].ports[].position.x` | number | yes |  |
| `fluid_topology.machines[].boxes[].ports[].position.y` | number | yes |  |
| `fluid_topology.machines[].boxes[].ports[].direction` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.machines[].boxes[].ports[].flow` | one of `input`, `output`, `input-output` | yes |  |
| `fluid_topology.machines[].boxes[].ports[].kind` | one of `surface`, `underground` | yes |  |
| `fluid_topology.machines[].boxes[].ports[].prototype_box` | integer > 0 | yes |  |
| `fluid_topology.machines[].boxes[].capacity` | one of 2 objects, by `kind`: `known`, `unresolved` | yes |  |
| `fluid_topology.machines[].boxes[].capacity{kind=known}.volume` | number ≥ 0 | yes |  |
| `fluid_topology.machines[].boxes[].capacity{kind=known}.source` | one of `prototype`, `measured` | yes |  |
| `fluid_topology.machines[].boxes[].capacity{kind=known}.version` | string | no |  |
| `fluid_topology.machines[].boxes[].capacity{kind=known}.build` | integer > 0 | no |  |
| `fluid_topology.machines[].boxes[].capacity{kind=known}.observation` | string | no |  |
| `fluid_topology.machines[].boxes[].capacity{kind=known}.ticks` | array of exactly 2 | no |  |
| `fluid_topology.machines[].boxes[].capacity{kind=known}.ticks[0]` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.machines[].boxes[].capacity{kind=known}.ticks[1]` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.machines[].boxes[].capacity{kind=unresolved}.reason` | one of `effective-machine-volume`, `storage-volume` | yes |  |
| `fluid_topology.systems` | array of objects | yes |  |
| `fluid_topology.systems[].id` | string, not empty | yes |  |
| `fluid_topology.systems[].fluid` | string or null | yes |  |
| `fluid_topology.systems[].segments` | array of string, not empty | yes |  |
| `fluid_topology.segments` | array of objects | yes |  |
| `fluid_topology.segments[].id` | string, not empty | yes |  |
| `fluid_topology.segments[].system` | string, not empty | yes |  |
| `fluid_topology.segments[].fluid` | string or null | yes |  |
| `fluid_topology.segments[].boxes` | array of string, not empty | yes |  |
| `fluid_topology.segments[].storage` | array of objects | yes |  |
| `fluid_topology.segments[].storage[].id` | string, not empty | yes |  |
| `fluid_topology.segments[].storage[].entity_number` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.segments[].storage[].prototype` | string | yes |  |
| `fluid_topology.segments[].storage[].quality` | string | yes |  |
| `fluid_topology.segments[].storage[].capacity` | one of 2 objects, by `kind`: `known`, `unresolved` | yes |  |
| `fluid_topology.segments[].storage[].capacity{kind=known}.volume` | number ≥ 0 | yes |  |
| `fluid_topology.segments[].storage[].capacity{kind=known}.source` | one of `prototype`, `measured` | yes |  |
| `fluid_topology.segments[].storage[].capacity{kind=known}.version` | string | no |  |
| `fluid_topology.segments[].storage[].capacity{kind=known}.build` | integer > 0 | no |  |
| `fluid_topology.segments[].storage[].capacity{kind=known}.observation` | string | no |  |
| `fluid_topology.segments[].storage[].capacity{kind=known}.ticks` | array of exactly 2 | no |  |
| `fluid_topology.segments[].storage[].capacity{kind=known}.ticks[0]` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.segments[].storage[].capacity{kind=known}.ticks[1]` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.segments[].storage[].capacity{kind=unresolved}.reason` | one of `effective-machine-volume`, `storage-volume` | yes |  |
| `fluid_topology.segments[].capacity` | one of 2 objects, by `kind`: `known`, `unresolved` | yes |  |
| `fluid_topology.segments[].capacity{kind=known}.volume` | number ≥ 0 | yes |  |
| `fluid_topology.segments[].capacity{kind=known}.source` | one of `prototype`, `measured` | yes |  |
| `fluid_topology.segments[].capacity{kind=known}.version` | string | no |  |
| `fluid_topology.segments[].capacity{kind=known}.build` | integer > 0 | no |  |
| `fluid_topology.segments[].capacity{kind=known}.observation` | string | no |  |
| `fluid_topology.segments[].capacity{kind=known}.ticks` | array of exactly 2 | no |  |
| `fluid_topology.segments[].capacity{kind=known}.ticks[0]` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.segments[].capacity{kind=known}.ticks[1]` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.segments[].capacity{kind=unresolved}.reason` | one of `effective-machine-volume`, `storage-volume` | yes |  |
| `fluid_topology.connections` | array of objects | yes |  |
| `fluid_topology.connections[].a` | string, not empty | yes |  |
| `fluid_topology.connections[].b` | string, not empty | yes |  |
| `fluid_topology.connections[].kind` | one of `surface`, `underground` | yes |  |
| `fluid_topology.connections[].segment` | string, not empty | yes |  |
| `fluid_topology.connections[].terrain_unverified` | `true` | no |  |
| `fluid_topology.pumps` | array of objects | yes |  |
| `fluid_topology.pumps[].entity_number` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.pumps[].system` | string, not empty or null | yes |  |
| `fluid_topology.pumps[].from` | string, not empty or null | yes |  |
| `fluid_topology.pumps[].to` | string, not empty or null | yes |  |
| `fluid_topology.pumps[].control` | one of `always-on`, `circuit-dependent` | yes |  |
| `fluid_topology.pumps[].capacity` | one of 2 objects, by `kind`: `known`, `unresolved` | yes |  |
| `fluid_topology.pumps[].capacity{kind=known}.volume` | number ≥ 0 | yes |  |
| `fluid_topology.pumps[].capacity{kind=known}.source` | one of `prototype`, `measured` | yes |  |
| `fluid_topology.pumps[].capacity{kind=known}.version` | string | no |  |
| `fluid_topology.pumps[].capacity{kind=known}.build` | integer > 0 | no |  |
| `fluid_topology.pumps[].capacity{kind=known}.observation` | string | no |  |
| `fluid_topology.pumps[].capacity{kind=known}.ticks` | array of exactly 2 | no |  |
| `fluid_topology.pumps[].capacity{kind=known}.ticks[0]` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.pumps[].capacity{kind=known}.ticks[1]` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.pumps[].capacity{kind=unresolved}.reason` | one of `effective-machine-volume`, `storage-volume` | yes |  |
| `fluid_topology.boundaries` | array of objects | yes |  |
| `fluid_topology.boundaries[].entity_number` | integer ≥ -9007199254740991 | yes |  |
| `fluid_topology.boundaries[].kind` | `infinity-pipe` | yes |  |
| `fluid_topology.boundaries[].segment` | string, not empty | yes |  |
| `fluid_topology.boundaries[].filter` | object | no |  |
| `fluid_topology.boundaries[].filter.name` | string | yes |  |
| `fluid_topology.boundaries[].filter.mode` | string | no |  |
| `fluid_topology.boundaries[].filter.percentage` | number ≥ 0 | no |  |
| `fluid_topology.boundaries[].filter.temperature` | number | no |  |
| `fluid_topology.declared_boundaries` | array of objects | no |  |
| `fluid_topology.declared_boundaries[].id` | string, not empty | yes |  |
| `fluid_topology.declared_boundaries[].pool` | string, not empty | yes |  |
| `fluid_topology.declared_boundaries[].direction` | one of `input`, `output` | yes |  |
| `fluid_topology.declared_boundaries[].units_per_second` | number ≥ 0 or object | yes |  |
| `fluid_topology.declared_boundaries[].units_per_second.numerator` | integer > 0 | yes |  |
| `fluid_topology.declared_boundaries[].units_per_second.denominator` | integer > 0 | yes |  |
| `fluid_topology.diagnostics` | array of objects | yes |  |
| `fluid_topology.diagnostics[].reason` | one of `missing-geometry`, `ambiguous-port`, `incompatible-fluid`, `unconnected-box`, `open-end`, `selection-cut`, `unpaired-underground`, `underground-tile-blocked`, `underground-tiles-unknown`, `pipeline-extent`, `machine-capacity-unknown`, `storage-capacity-unknown`, `external-rate-unknown`, `pump-transfer-unverified`, `prototype-version-mismatch` | yes |  |
| `fluid_topology.diagnostics[].entity_number` | integer ≥ -9007199254740991 | no |  |
| `fluid_topology.diagnostics[].other_entity_number` | integer ≥ -9007199254740991 | no |  |
| `fluid_topology.diagnostics[].port` | string, not empty | no |  |
| `fluid_topology.diagnostics[].box` | string, not empty | no |  |
| `fluid_topology.diagnostics[].segment` | string, not empty | no |  |

## research

| Field | Type | Required | Description |
|---|---|---|---|
| `research` | object | no | The research that the values of the build were made with. Nothing reads it when the clock is made. |
| `research.profile` | string, not empty | yes | The name of the research profile, for labels only. |
| `research.template` | one of `no-research`, `all-finite-research` or null | yes | The template that the profile was made from, or null. |
| `research.bonuses` | object | yes | The research numbers that the values of the build were made with. |
| `research.bonuses.mining_drill_productivity_bonus` | number ≥ 0 | yes | The mining productivity that research gives every mining drill, in percent. |
| `research.bonuses.inserter_stack_size_bonus` | integer ≥ 0 | yes | The items that research adds to the hand of an inserter that is not a bulk inserter. |
| `research.bonuses.bulk_inserter_capacity_bonus` | integer 0 to 254 | yes | The items that research adds to the hand of a bulk inserter and of a stack inserter, 0 to 254. |
| `research.bonuses.belt_stack_size_bonus` | integer ≥ 0 | yes | The items that research adds to a stack on a belt lane. A stack holds at most 4 whatever it is. |
| `research.bonuses.recipes` | object of object by key | yes | The productivity that research gives each recipe, by the name of the recipe. A recipe that is not here has 0. |
| `research.base` | object | yes | The values of the build without research, by entity number. |
| `research.base.machines` | array of objects | yes | The machines that research gives productivity. |
| `research.base.machines[].id` | integer > 0 | yes | The number of the machine. |
| `research.base.machines[].recipe` | string | yes | The recipe that the machine made when the base was taken. |
| `research.base.machines[].productivity` | number ≥ 0 | yes | The productivity of the machine without research, in percent. |
| `research.base.drills` | array of objects | yes | The mining drills that research gives productivity. |
| `research.base.drills[].id` | integer > 0 | yes | The number of the drill. |
| `research.base.drills[].productivity` | number ≥ 0 | yes | The productivity of the drill without research, in percent. |
| `research.base.silos` | array of objects | yes | The rocket silos that research gives productivity. |
| `research.base.silos[].id` | integer > 0 | yes | The number of the rocket silo. |
| `research.base.silos[].recipe` | string | yes | The recipe of the rocket silo. |
| `research.base.silos[].productivity` | number ≥ 0 | yes | The productivity of the rocket silo without research, in percent. |
| `research.base.inserters` | array of objects | yes | The inserters that research gives a hand. |
| `research.base.inserters[].id` | integer > 0 | yes | The number of the inserter. |
| `research.base.inserters[].stack_size` | integer > 0 | no | The stack size that the blueprint sets for the inserter. The hand is never larger than research allows. |
| `research.base.belts` | array of objects | yes | The belts whose lanes research gives a stack size. |
| `research.base.belts[].id` | integer > 0 | yes | The number of the belt. |
| `research.base.belts[].single_item_lanes` | array of integer 1 to 2 | no | The lanes, 1 or 2, that only entities laying single items feed in the blueprint. Research gives them no stacks. |

## pasted_build

| Field | Type | Required | Description |
|---|---|---|---|
| `pasted_build` | object | no | The blueprint from which the build was pasted. Nothing reads it when the clock is made. A blueprint that cannot be read is ignored. |
| `pasted_build.blueprint` | string | yes | The blueprint string, without circuits. |
| `pasted_build.changed` | `true` | no | true when the build is not the same as the blueprint. |

## setpoints

| Field | Type | Required | Description |
|---|---|---|---|
| `setpoints` | array (at least 1) of objects | with setpoints | In place of setpoint: the products that the build must make, each with the rate it must hold. The first one sets the output cycle, as setpoint does. Each other one is a rate on the lanes of its output belts. A product without a rate is left out. |
| `setpoints[].item` | object | yes | The item that the setpoint counts. |
| `setpoints[].item.name` | string, not empty | yes | The prototype name of the item or fluid in the game data, for example "iron-plate". |
| `setpoints[].item.quality` | one of `normal`, `uncommon`, `rare`, `epic`, `legendary`, default `normal` | no | The quality of the item; "normal" when left out. |
| `setpoints[].items_per_second` | number > 0 or object | yes | The rate of the item for all copies together, in items per second, as a positive number or a reduced fraction. |
| `setpoints[].items_per_second.numerator` | integer > 0 | yes | A positive whole number, in lowest terms with the denominator. |
| `setpoints[].items_per_second.denominator` | integer > 0 | yes | The positive whole number that divides the numerator. |
| `setpoints[].counts` | one of `made`, `destroyed` | no | What the rate counts: "made" (default) or "destroyed". With more than one setpoint, every one counts an item made. |

## copies

| Field | Type | Required | Description |
|---|---|---|---|
| `copies` | number > 0 | with setpoints | With setpoints: the number of identical builds in the game, as in setpoint. Every rate of setpoints is for all copies together. |

## copy_offset

| Field | Type | Required | Description |
|---|---|---|---|
| `copy_offset` | object | no | With setpoints: the distance from this build to the next copy, in tiles, as in setpoint. |
| `copy_offset.x` | number | yes | The x coordinate, in tiles. |
| `copy_offset.y` | number | yes | The y coordinate, in tiles. |
