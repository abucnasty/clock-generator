# Factorio Clock Generator

The clock generator builds Factorio blueprints with circuit-controlled inserters. Its Rust simulator runs machine crafting cycles, inserter swings and belt movement. The TypeScript generator uses those results to choose the clock windows.

## Purpose

This tool solves the challenge of creating perfectly synchronized production setups in Factorio by:

1. **Simulating** the exact behavior of machines, inserters, and belts tick-by-tick
2. **Analyzing** when inserters should be enabled/disabled to maintain stable production
3. **Generating** blueprints with decider combinators that provide clock signals to control inserters
4. **Optimizing** for minimal inserter swings while maximizing throughput

The generated blueprints use circuit network clocks to control when inserters are enabled, preventing common issues like:
- Machine inventory overflow/underflow
- Inserter timing conflicts
- Production instability and desynchronization
- Suboptimal throughput

## Installation

```bash
npm ci   # the engine's packages only: it removes those of the page. In the root folder it installs both
npm run build:core-addon
npm run build   # compiles into dist/ and runs scripts/engine-boundaries.js
```

`tsc` is TypeScript 7 (`@typescript/native`), here and in `../clock-generator-ui`. ESLint and the scripts that use the
compiler's API load version 6 (`typescript`, which is `@typescript/typescript6`).

| Settings | Read by |
|----------|---------|
| `tsconfig.build.json` | the build: the sources without their tests, into `dist/`; Knip, to find the source of a built file |
| `tsconfig.page.json` | the production build of the page ([page-build.cjs](ci/page-build.cjs)), which compiles the engine once more, as ES modules, into `dist-page/` |
| `tsconfig.tests.json` | `npm run test:typecheck`: the sources and all tests |
| `tsconfig.json` | ESLint and editors, which look for this name: every TypeScript file of the folder |

No build empties `dist/` or `dist-page/`. The build of a source that was deleted or renamed stays there until you remove the folder;
the next build writes it anew.

The native add-on requires the Rust toolchain described in the [core build instructions](../clock-generator-core/README.md#install-rust).

## Scripts

| Script | What it does |
|--------|--------------|
| `npm run build` | Compiles `src/` into `dist/` and checks package boundaries ([engine-boundaries.js](scripts/engine-boundaries.js)) |
| `npm run compile` | Only compiles. It writes all of `dist/` when a source is newer than the build or a file of it is missing, and nothing when the build is current. The scripts that need the build start with it |
| `npm run lint` | Runs ESLint and [item-ref-guard.js](scripts/item-ref-guard.js) |
| `npm run checks` | Runs the code checks of this folder and of `../clock-generator-ui` side by side ([code-checks.js](scripts/ci/code-checks.js)); needs both installed |
| `npm test` | Compiles, then runs the `unit`, `unit-shared`, `unit-source`, `core-replay` and `core-replay-source` projects ([vitest.config.ts](vitest.config.ts)) |
| `npm run test:typecheck` | Type-check simulator and game tests without running Factorio |
| `npm run probe -- --help` | Retained raw mechanic captures using shared Lua helpers |
| `npm run test:generation` | The generation tests (`*.generation.test.ts`): the clocks of whole samples, a few minutes |
| `npm run test:all` | All Vitest projects |
| `npm run test:game -- <file>` | Selected game mechanic or clock-build checks; requires Factorio |
| `npm run test:game:watch` | Sample scaffold clock checks with the game open to watch |
| `npm run record` | Records a blueprint in a headless Factorio (see below) |
| `npm run verify` | Compares a recording with the simulator (see below) |

`record` and `verify` build first. Run either without arguments for its options.

The [contributor guide](../CONTRIBUTING.md) maps changes to relevant checks and explains where resources belong.
The [belt pickup documentation](docs/belt-pickup/README.md) groups the diagram glossary, timing reference,
experiment findings and capture rules. The [mechanics index](tests/game/mechanics/belt-pickup/README.md)
links the runnable fixtures and their detailed findings.

## Entries and the Game Data

The package has these entries (`exports` in `package.json`):

- `clock-generator` ([src/index.ts](src/index.ts)): everything in the browser entry plus Node-only
  staged generation (`generateStaged`, `resumeStaged`, `STAGED_POLICY_VERSION`), for Node. Importing it makes the game
  data be read from `resources/data-filtered.json` on first use
  ([src/data/factorio-data-file.ts](src/data/factorio-data-file.ts)). Simulation uses the native add-on built above.
- `clock-generator/browser` ([src/browser/index.ts](src/browser/index.ts)): the configuration schema and parsers, the
  generator, blueprint encoding and the types, without Node built-ins. It does not read the game data: call
  `FactorioDataService.initialize(data)` with the contents of `data-filtered.json` and install a WebAssembly simulator
  session (`installRunBackend`) before generating. The UI workers do both.
- `clock-generator/light` ([src/light/index.ts](src/light/index.ts)): the constants, status categories, clock ranking and
  ordinary search planner (`openOrdinary`, `advanceOrdinary`), the lane facts of a configuration (each lane's supply
  rate, capacity, lane end and sharing and its belt's flow direction, `beltLaneFactsOf`; whether every input lane is a
  dead end) and `Option`, without the simulation, the game data or zod. A lane's capacity comes from the engine's belt
  speeds ([src/entities/belt/belt-speed.ts](src/entities/belt/belt-speed.ts)), which a test ties to the game data. The
  UI's main thread takes its values from here and only types from `browser`, so the generator is bundled once, in its web
  worker.
- `clock-generator/worker-engine` ([src/worker-engine/index.ts](src/worker-engine/index.ts)) and
  `clock-generator/search-route` ([src/search-route/index.ts](src/search-route/index.ts)): internal to the UI, not a
  general API. The simulation worker loads the engine from `worker-engine` (which re-exports `browser` alongside search
  verification/session helpers and `admitBrowser`/`continueBrowser`); `search-route` is the simulator-free contract
  between the worker and its coordinator. Neither reaches `src/node/`, enforced at build time by
  [scripts/engine-boundaries.js](scripts/engine-boundaries.js), which also keeps private `search/` and `node/` internals
  behind their entries and ensures `assessment/` loads only its own modules and
  [item-ref.ts](src/data/item-ref.ts) at run time.
- `clock-generator/node` ([src/node/index.ts](src/node/index.ts)): the Node host: the native add-on, its sessions, the
  native search route ([src/node/route.ts](src/node/route.ts)) and the data version file beside `data-filtered.json`.
- `clock-generator/testing` ([src/testing/index.ts](src/testing/index.ts)): test support for the UI, for Node only. It
  gives the named example configurations and their file loader, the engine functions that the UI worker tests replace
  with spies, and the request text that the native add-on and the WebAssembly core both run. Product code does not import
  it.
- `clock-generator/committed-data` ([tests/committed-data.cjs](tests/committed-data.cjs)): reads and writes committed
  data, which is kept as zstd.

A file of your own under `src/` that imports modules directly, not through `index.ts`, imports
`./data/factorio-data-file` itself, as `verify-recording.ts` and `record-in-factorio.ts` do.

The Node, browser and worker-engine entries also read a pasted blueprint of a build.
`importBlueprint(text, inputs, data)` ([src/import/](src/import/)) returns the five lists of a configuration (machines, mining
drills, inserters, belts and chests) with its `research` block, the questions that the blueprint cannot answer, and
the notes on what rests on no read of the game; or it returns why the text gives no build. Its steps run in this order:
`decode.ts` reads the string; `world.ts` places each entity;
`geometry.ts` reads what each inserter takes from and drops into, and how each belt line ends; `flows.ts` finds the items
on each lane and the questions; `speeds.ts` works out the crafting speed and productivity of each machine; `ids.ts`
numbers the entities; `assemble.ts` writes the lists and puts the research of a profile on their values
(`apply-research.ts`). It is pure: the same text, inputs and game data give the same outcome, and a text it cannot read
is a problem, not an error. The site calls it again after each answer.

### Refreshing the game data

`resources/data-filtered.json` is cut from a data dump of the game by `resources/filter-raw.js`, and
`resources/data-version.json` beside it says which game made the dump (Factorio 2.1.24, build 87808; the
`npm run calls` header repeats it). To follow a new version of the game, with a locked install of that version (never
the one that is played; the install is not written to):

```bash
factorio --version                                        # the version line
factorio --config config.ini --mod-directory mods --dump-data
node resources/filter-raw.js --dump=<write-data>/script-output/data-raw-dump.json --weights=<item-weights.json> --version="Version: 2.1.24 (build 87808, linux64, full)"
```

`config.ini` names the install's `data` folder as `read-data` and a scratch folder as `write-data`, and `mods/mod-list.json`
enables the mods that ship with the game (every folder beside `base` in `data`: space-age, quality, elevated-rails,
recycler), the way the harness sets a game up (`src/harness/factorio-harness.ts`). The dump itself is not committed.
Factorio 2.1 renamed the ore melting recipes (`iron-ore-melting`, `copper-ore-melting`) and gives a recipe a list of
crafting categories; the filter writes that list for any version of the dump. After a refresh, check the recipe list of
the All template in [src/import/research-templates.ts](src/import/research-templates.ts) against the
`change-recipe-productivity` effects of the dump, because no test can see them in the filtered data.

## Usage

### Basic Usage

1. Choose or create a configuration file in `resources/config-samples/` (JSON)
2. Open it in the UI (`clock-generator-ui`), or generate its clock with the library in a file of your own under `src/`:

```typescript
import './data/factorio-data-file';
import { loadConfigFromFile } from './config/loader';
import { config_paths } from './config/config-paths';
import { generateClockForConfig } from './crafting/generate/single-clock';
import { blueprintFileFor } from './crafting/installation';
import { encodeBlueprintFile } from './blueprints/serde';

async function main() {
    const config = await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240);
    const result = generateClockForConfig(config);
    console.log(encodeBlueprintFile(blueprintFileFor(result)));
}

main().catch(console.error);
```

3. Build and run it:

```bash
npm run compile && node dist/<your file>.js
```

4. Copy the output blueprint string and import it into Factorio

### Configuration Format

Configuration files are JSON. The samples live in `resources/config-samples/`, grouped by what they make, one folder per
target item, each holding the config(s) of that item's builds and, where one exists, a build's scaffold (`<name>.scaffold`): a blueprint of one copy of the
build without a clock, for recording it in the game.

- `science/`: agricultural, automation, chemical, electromagnetic, logistic, metallurgic, military, production and utility science
- `intermediates/`: accumulator, advanced circuit, copper cable, electronic circuit, electric furnace, flying robot frame, grenade, inserter crafting, iron gear wheel, low density structure, `processing-unit/` and productivity module
- `gleba/`: rocket fuel from jelly, iron bacteria cultivation
- `smelting/`: iron plate, lithium plate, steel plate, stone bricks
- `recycling/`: iron ore

[src/config/config-paths.ts](src/config/config-paths.ts) names every sample, and
[resources/config-samples/README.md](resources/config-samples/README.md) lists their builds and recordings.

A config describes one copy of a build, and `setpoint.copies` says how many identical copies stand side by side:
the generator plans one and multiplies its rate. The copies are assumed identical, with no inserter from one to another,
and the belts shared between them. A config that itself holds several identical copies (the same machines and
inserters written out twice or more, joined by no inserter) is clocked as it is given, every inserter where it stands
(`src/config/copies-validator.ts` finds the copies). One copy with `copies` is simpler and quicker to generate: the
site's Build check notes the copies and offers to make that one copy (`src/config/repeated-unit-conversion.ts`), or says
why it cannot. An inserter that takes from a chest
and drops onto a belt, in no copy, is supply from outside the copies: the one copy leaves it and its chest out, and the
belt counts as supplied, as its lanes state. A chest that nothing refers to is left out too. When something drops into
the chest, the chest is part of the build and the site does not make the copy. A clock of a build clocks none of that
supply either (`src/config/outside-supply.ts`): such an inserter gets no enable window and no combinator, so in the game
it stays as built, always enabled, and the belt it drops onto is an input belt, supplied as its lanes state. An inserter
to which the user gives enable windows of its own (`enable_control` `CLOCKED`) is no such supply: it is part of the build,
keeps its windows and gets a combinator, and the site does not make the one copy. It must take from an infinity chest that
supplies its items: from any other chest that nothing fills, the build is refused. Its belt still counts as supplied, as
its lanes state, whatever its windows bring. Where the next copy stands
(`setpoint.copy_offset`) is read from the positions of the copies: each entity is paired with the entity of its kind at
the same place in the next copy, whatever order they are listed in. Copies that are not moved copies of each other
(one mirrored) get no gap, and a gap the configuration states is kept only where the copies agree with it.
`copies` may be fractional, such as 5.5: the build then holds a partial block, and its rate is planned as that fraction of
one block's (5.5 copies of a block of 4 assemblers making 240 a second means one block makes 480/11 a second). The unit
itself is still whole, with identical units, no inserter between them and shared belts. The number is read as an exact
fraction, so it must be a whole number or a short decimal (a reduced denominator of at most 1000); 0.3333333333333333 is
refused.

A configuration starts with the key `"format": 2`. Every writer of a configuration puts it first: the site's saved builds,
build files and share links, and the files of this repository. A configuration without it, or with a
lower number, was made before 0.34.0 and is refused. A configuration with a higher number was made by a newer version
and is refused too. The command line's file
reader and the site's doors for a file, a share link and a saved build make the check (`configFormatProblem` in
`src/config/format.ts` gives `old` or `newer`). The schema does not declare `format`, so a parsed configuration carries
none. A later breaking change to the configuration raises the number.

A configuration made from a pasted blueprint also holds a `research` block: the research that the values of the build
were made with. It holds the name of the research profile, as a label; the numbers of the profile (`bonuses`); and the
values of the entities without research (`base`, by entity number), so that the site can put another profile on the build
without its blueprint. Generation does not read it. Its fields are in
[configuration-file-fields.md](../docs/maintainer/configuration-file-fields.md).

#### Several setpoints

A build that makes several products, such as inserters and transport belts on the two lanes of one belt, states
`setpoints` in place of `setpoint`: a list of items, each with its rate for all copies. `copies` and `copy_offset` stand
once beside the list. A product without a rate is not in the list.

```json
"setpoints": [
    { "item": { "name": "inserter", "quality": "normal" }, "items_per_second": 1 },
    { "item": { "name": "transport-belt", "quality": "normal" }, "items_per_second": 2 }
],
"copies": 1
```

The schema reads the list before its other checks (`src/config/setpoint-list.ts`). The first setpoint becomes `setpoint`,
and it sets the output cycle. Each other rate becomes `consumption_per_second` on the lanes of its output belts, and these
belts become export belts. The rate of one copy is divided as the planner divides the setpoint: over the machines that make
the item, by their rates, then over their output inserters, then evenly over the lanes of a belt that carry the item. So a
parsed configuration has only `setpoint`, and the rest of the engine reads it as before. `setpointsOf`
(`src/config/setpoints-of.ts`) gives the list again from a parsed configuration, with the output belts of each product.

A clock is stable only if each product gets its rate: the sum over its output belts, less what the build takes back off
them itself ([stability.md](docs/stability.md#export-belts)). The first product is counted the same way: what its output
inserters drop, less what the build takes back. The first product of the list sets the clock, whether the build takes it
back or not, and a build may take back every product. Each listed clock has `products`: the rate it makes of each, and whether it holds. Copies that
share an output lane are not checked for a product after the first: the rate on a lane is the rate of one copy.

### Configuration Example (JSON)

Here is a complete configuration for a utility science pack build. An item and a recipe are objects with a `name` and an optional `quality`, normal when left out. Recipe names are Factorio recipe names; a machine's crafting speed comes from hovering it in Factorio and running `/c game.print(game.player.selected.crafting_speed)`.

```json
{
  "format": 2,
  "belts": [
    {
      "id": 1,
      "lanes": [
        {
          "ingredient": { "name": "low-density-structure" },
          "stack_size": 4
        },
        {
          "ingredient": { "name": "processing-unit" },
          "stack_size": 4
        }
      ],
      "type": "turbo-transport-belt"
    },
    {
      "id": 2,
      "lanes": [
        {
          "ingredient": { "name": "low-density-structure" },
          "stack_size": 4
        },
        {
          "ingredient": { "name": "flying-robot-frame" },
          "stack_size": 4
        }
      ],
      "type": "turbo-transport-belt"
    }
  ],
  "inserters": [
    {
      "filters": [
        { "name": "low-density-structure" },
        { "name": "processing-unit" }
      ],
      "sink": {
        "id": 1,
        "type": "machine"
      },
      "source": {
        "id": 1,
        "type": "belt"
      },
      "stack_size": 16
    },
    {
      "filters": [
        { "name": "low-density-structure" },
        { "name": "flying-robot-frame" }
      ],
      "sink": {
        "id": 1,
        "type": "machine"
      },
      "source": {
        "id": 2,
        "type": "belt"
      },
      "stack_size": 16
    },
    {
      "filters": [
        { "name": "utility-science-pack" }
      ],
      "sink": {
        "id": 1,
        "type": "belt"
      },
      "source": {
        "id": 1,
        "type": "machine"
      },
      "stack_size": 16
    }
  ],
  "machines": [
    {
      "crafting_speed": 68.90625,
      "id": 1,
      "productivity": 100,
      "recipe": { "name": "utility-science-pack" }
    }
  ],
  "setpoint": {
    "copies": 7,
    "items_per_second": 120,
    "item": { "name": "utility-science-pack" }
  }
}
```

## How It Works

### Three-Phase Simulation Process

The `generateClockForConfig` function executes three distinct steps:

#### 1. **Prepare Phase**
- Simulates until all machines reach output-blocked state (a machine whose recipe takes no ingredient, until its output holds a whole stack)
- Gets each inventory to its steady state
- Measures the ticks that each group of output swings in a row takes

#### 2. **Warmup Phase**
- Runs the simulation for multiple periods with clock controls enabled
- Ensures the system reaches a stable, repeating state
- Validates that the timing windows are correct

#### 3. **Simulate Phase**
- Records the exact tick ranges when each inserter moves items
- Captures a complete period
- Generates timing data for the clock signals

### Output

The tool generates a Factorio blueprint containing:
- **Decider combinators** that act as clock signals
- **Timing ranges** for each inserter (when they should be enabled)

## Advanced Configuration

### Inserter Prototype, Quality and Hand

An inserter is a legendary stack inserter with a hand of 16 unless its config says otherwise. Three optional fields
change that:

- `prototype`: the inserter's name in the game data, `"inserter"`, `"fast-inserter"`, `"long-handed-inserter"`,
  `"bulk-inserter"` or `"stack-inserter"` (the default). The burner inserter needs fuel and is refused, as is a name
  that is not an inserter of the game data.
- `quality`: `"normal"`, `"uncommon"`, `"rare"`, `"epic"` or `"legendary"` (the default). A better quality turns the arm
  faster; it does not change the hand.
- `stack_size`: the items in the hand. Without it the hand is what all the research gives the prototype: 16 for a stack
  inserter, 12 for a bulk inserter, 4 for the others. With it, it overrides that, as when a technology is not researched.

The swing comes from the game data (`inserter` and `quality` in `data-filtered.json`): the arm turns each way for
`ceil(0.5 / ω) - 2` ticks, where ω is the prototype's `rotation_speed` times 1 + 0.3 times the quality's level (normal
0, uncommon 1, rare 2, epic 3, legendary 5), and picking up from or dropping into a machine or chest takes 1 tick. The
swing from machine to machine is 8 ticks for a legendary stack inserter, 24 for a normal fast inserter and 70 for a
normal inserter. Belt pickup supports recorded combinations of electric inserter kind, quality, hand, belt tier, stack
size, pickup layout and lane use. The legendary stack inserter also keeps its earlier belt pickup support. Pickups
outside the timing measurements that the generator can run appear as warnings in the log, clock insights and the
web form's Build check. [Pickups from a belt](docs/game-data-and-scope.md#pickups-from-a-belt)

Basic, fast, long-handed and bulk inserters swing with part of a hand and drop one item at a time onto a belt.
Stack inserters wait for a full hand and can drop stacks. See the single-copy belt-to-belt samples for
[bulk inserters](resources/config-samples/intermediates/iron-gear-wheel/),
[fast inserters](resources/config-samples/intermediates/copper-cable/) and
[long-handed inserters](resources/config-samples/intermediates/electronic-circuit/).

`filters` lists the items to move when `filter_mode` is `"whitelist"`, the default.
On supported belt pickups, a static `"blacklist"` skips the listed items.
Blueprint import saves the inserter's prototype, quality and filters that are switched on.

```json
{
  "source": { "id": 1, "type": "machine" },
  "sink": { "id": 2, "type": "machine" },
  "prototype": "fast-inserter",
  "quality": "normal"
}
```

### Mining Drill Support

For direct-insertion mining setups. A drill's `speed_bonus` comes from `/c game.print(game.player.selected.speed_bonus)`
and its `productivity`, in percent (its mining productivity research and its productivity modules together), from
`/c game.print(game.player.selected.productivity_bonus * 100)`:

```json
"drills": {
  "configs": [
    {
      "id": 1,
      "type": "electric-mining-drill",
      "mined_item_name": { "name": "stone" },
      "speed_bonus": 2.5,
      "productivity": 500,
      "target": { "type": "machine", "id": 1 }
    }
  ]
}
```

### Chest Buffering Support

Chests can be used as intermediate buffers between inserters. This is useful when you want to accumulate items before an inserter picks them up, or when inserters need to partially drop items due to capacity constraints.

#### Basic Chest Configuration

A buffer chest has a number of inventory slots (`storage_size`) and the one item it takes (`item_filter`):

```json
"chests": [
  { "type": "buffer-chest", "id": 1, "storage_size": 1, "item_filter": { "name": "iron-ore" } }
]
```

#### Infinity supplies and disposal

Infinity chest filters maintain constant configured quantities. To remove all incoming items without supplying any,
leave the filters empty and enable `remove_unfiltered_items`:

```json
{ "type": "infinity-chest", "id": 1, "item_filter": [], "remove_unfiltered_items": true }
```

To remove one item only, give it a filter with a `request_count` of 0. The chest then takes this item away and supplies
none.

With filters and removal enabled, configured items with a `request_count` above 0 remain constant supplies and other
incoming items are discarded.
With removal omitted or false, the existing filtered-supply model is unchanged; unfiltered items are not accepted,
except from a belt pickup. The model does not implement Factorio's separate at-least/at-most filter modes. An empty
receiving chest with removal disabled produces a configuration error instead of a failed simulation, except where a belt
pickup drops into it. Disposal-only chests never supply ingredients.

From a belt, an infinity chest with removal off and no filters is a chest of 48 slots of the one item the belt pickup
brings, as a buffer chest of that item is. A belt pickup into an infinity chest that removes unfiltered items, or that has
any filter, is refused with a repair. If none of its belt pickups can move an item into the chest, Check names the
inserters that pick up nothing and says to remove them.

#### Using Chests with Inserters

Reference chests in inserter source/sink configurations:

```json
"inserters": [
  {
    "source": { "type": "machine", "id": 1 },
    "sink": { "type": "chest", "id": 1 },
    "stack_size": 16
  },
  {
    "source": { "type": "chest", "id": 1 },
    "sink": { "type": "machine", "id": 2 },
    "stack_size": 16
  }
]
```

### Nearest Belt Lane

An inserter that takes two items off one belt takes from the lane nearest to it first, whenever its machine takes
both. Which item that is can decide whether a clock holds: on the utility science sample it sets how the low density
structures are split between the two inserters that bring them. Name the lane with `near_lane` on the inserter's
source, 1 or 2 by its place in the belt's `lanes`.

Without `near_lane`, a legendary stack inserter tries the items it accepts in order: the order of its filters, if they
allow items, else that of the machine's ingredients. A blacklist gives no order. Every other inserter tries lane 1 first.

```json
{
  "source": { "type": "belt", "id": 2, "near_lane": 1 },
  "sink": { "type": "machine", "id": 1 },
  "stack_size": 16
}
```

The blueprint import writes it for an inserter that takes from a belt, and the inserter's panel in the UI has a
field for it.

### Output belt

`output_belt` states the belts from the output inserters of the copies to the infinite end, in tiles. A join is a belt lane
that goes onto another belt. It is a side load or the splitter. Where a config states the section, the run of the
copies moves the output stacks on it in each tick. The stacks go from each copy's side belt through the joins to the
infinite end. When a copy's side belt is full at its join, the copy holds its hand. An output blockage shuts the infinite end: the
belt lane is blocked from draining to the belt it joins, and every lane upstream backs up from there. The engine
calculates each tick from the tiles ([simulator](docs/simulator.md#the-output-belt-of-the-copies)). It does so only where the
output inserters drop onto turbo belts with stacks of 4. Any other output belt is not checked, and the result says so. A
config without the section runs as before.

- `side_belt`: the belt that the output inserter of each copy drops on. All the copies that have a side belt have the
  same one. `lane` is the lane that the inserter drops on. `tiles` is the steps from the drop tile to the side load.
  `left_curves` and `right_curves` are the curves after the drop tile. Where the drop tile is a belt curve, give
  `drop_tile: {"curve": "left"}` or `"right"`, and leave the curve out of `left_curves` and `right_curves`.
- `stretches`: each stretch is a run of belt. It starts where items come onto it. Its `points` are in the direction
  of travel. Stretch 1 is the first in the list.
- `splitter`: `input_priority` and `output_priority`, each `"left"` or `"right"`.

A point is a tile where something occurs. It states one of these:

- `side_load`: a list of the copies with a side belt onto this tile, or `{"stretch": n}` for a stretch onto it. State
  each side load one time, at the point that takes it. Give `lane`, the lane that takes the items, and
  `layout`: `side-straight` (a straight belt), `side-entrance` (an underground entrance) or `side-exit` (an underground
  exit).
- `drop`: the copy with an output inserter that drops onto this tile, with its `lane`. Where the tile is not a straight
  belt beside the inserter, `drop_tile` states it:
  - `{"underground": "entrance" or "exit", "inserter": "beside", "upstream" or "downstream"}`: an underground end, with
    `tunnel_tiles` for an entrance.
  - `{"curve": "left" or "right"}`: a belt curve, which turns in the direction of travel. The curve is the drop tile, so it
    is not in `left_curves` or `right_curves`.
  - `{"belt": "straight", "inserter": "upstream" or "downstream"}`: a straight belt with the inserter in line with it.
- `splitter_input`: the input of the splitter that the stretch ends in. `splitter_output`: the output that it starts at.
- `lane_end: {"kind": "infinite"}`: the infinite end, on the last point of its stretch.
- Only `tiles` and curves: the last point of a stretch that side-loads onto another stretch. A `side_load` names it.

`tiles` is the number of steps from the previous point to this point. `drop_capture.tiles` counts the same way. Count
the steps like this:

- One step for each belt entity: a belt, a curve or an end of an underground pair.
- The tiles between the two ends of an underground pair.
- One step for the tile that a stretch side-loads onto, one for the splitter and one for the infinite end.

After a list of copies, count from the last copy in the list. The copies of a list are `setpoint.copy_offset` apart
along the stretch.
`left_curves` and `right_curves` are the curves between the two points. The lanes are `"left"` and `"right"` in the
direction of travel.

The automation science sample of 240 per second (`AUTOMATION_SCIENCE_240`) states its output belt so:

```json
"output_belt": {
  "side_belt": { "lane": "right", "tiles": 2, "left_curves": 1 },
  "stretches": [
    { "points": [
      { "side_load": [1, 2, 3, 4], "lane": "right", "layout": "side-exit" },
      { "tiles": 2, "right_curves": 1 } ] },
    { "points": [
      { "side_load": { "stretch": 1 }, "lane": "left", "layout": "side-entrance" },
      { "tiles": 7, "drop": 5, "lane": "right" },
      { "tiles": 11, "left_curves": 1, "right_curves": 1, "side_load": [6, 7, 8], "lane": "right", "layout": "side-exit" },
      { "tiles": 16, "splitter_input": "right" } ] },
    { "points": [
      { "drop": 9, "lane": "left" },
      { "tiles": 16, "left_curves": 1, "right_curves": 3, "splitter_input": "left" } ] },
    { "points": [
      { "splitter_output": "right" },
      { "tiles": 1, "side_load": { "stretch": 5 }, "lane": "right", "layout": "side-straight" },
      { "tiles": 2, "lane_end": { "kind": "infinite" } } ] },
    { "points": [
      { "splitter_output": "left" },
      { "tiles": 12, "left_curves": 5 } ] }
  ],
  "splitter": { "input_priority": "right", "output_priority": "right" }
}
```

Copies 1 to 4 side-load onto the underground exits of stretch 1, 9 tiles apart. Stretch 1 goes onto the left lane of
stretch 2 at an underground entrance. Copy 5 drops onto stretch 2, and copies 6 to 8 side-load onto it. Copy 9 drops at
the start of stretch 3. The two stretches go into the splitter. Stretch 4, the right output, goes to the infinite end.
Stretch 5, the left output, turns back. It side-loads onto the first tile of stretch 4.

The generator does not accept these output belts. Each message tells what to state:

- A stretch that starts with nothing that supplies it: a belt that comes onto the output belt from outside the build.
- No infinite end, or more than one.
- Two side loads onto one tile.
- A side load onto the lane that the hood of an underground closes. An exit lets the lane on the side of the items go
  through. An entrance lets the other lane go through.
- A last point with only its run when no `side_load` names its stretch.
- A splitter with no priority, or with `"none"`.
- A field that the section does not have.

### Enable Control Overrides

You can override the automatic control of individual inserters and drills. This is useful when you want to manually specify when an entity should be enabled in its period.

#### Available Modes

| Mode | Description |
|------|-------------|
| `AUTO` | Use automatic control logic (default behavior) |
| `ALWAYS` | Entity is always enabled, and gets no combinator in the blueprint |
| `CLOCKED` | Entity is enabled during specified tick ranges |
| `CONDITIONAL` | Entity is enabled while a rule set (`rule_set`, with an optional `latch`) holds. Conditional rules are not supported. |

#### Inserter Override Example

Both overrides are optional; `window_cycle_ticks` defaults to the period of each clock.

```json
{
  "source": { "type": "belt", "id": 1 },
  "sink": { "type": "machine", "id": 1 },
  "stack_size": 16,
  "overrides": {
    "animation": { "pickup_duration_ticks": 15 },
    "enable_control": {
      "mode": "CLOCKED",
      "ranges": [
        { "start": 0, "end": 100 },
        { "start": 200, "end": 300 }
      ],
      "window_cycle_ticks": 500
    }
  }
}
```

#### Drill Override Example

```json
"drills": {
  "configs": [
    {
      "id": 1,
      "type": "electric-mining-drill",
      "mined_item_name": { "name": "iron-ore" },
      "speed_bonus": 0.5,
      "productivity": 500,
      "target": { "type": "machine", "id": 1 },
      "overrides": { "enable_control": { "mode": "ALWAYS" } }
    }
  ]
}
```

#### Mode Details

**AUTO (default)**: The simulation determines optimal enable windows automatically. This is the recommended mode for most setups.

**ALWAYS**: The entity is always enabled. Use this when you want the entity to operate freely without clock control. It gets no clock windows and no combinator in the blueprint, also when it only fills a fuel slot or takes a by-product away, and every clock is checked with it always enabled. An always-enabled inserter is woken at every craft of the machine it waits on, which shows in the wakeups of the clock.

**CLOCKED**: The entity is enabled only during specified tick ranges within the period. Each range has:
- `start`: The tick when the entity becomes enabled (inclusive)
- `end`: The tick when the entity becomes disabled (inclusive)
- `window_cycle_ticks` (optional): The period of these ranges, in ticks. If not specified, uses the period of each clock.

Every clock enables the entity in exactly these windows, in its checks and in its blueprint, and no search changes them. A clock that
does not hold with them is listed as unstable. A build with windows that can never open is refused.

For a moving belt input, set `pickup_length` on the inserter's `source`: `1` for the exposed line on a straight
belt or `0.5` at either underground endpoint. Sidecar exports this automatically for inserters beside those
pieces. Omitted `pickup_length` defaults to `1`, including in older configs. An underground
endpoint also needs `pickup_layout`: without it, the configuration is refused. Moving supply uses reachable-stack
timing; a dead end on each input lane (`lane_end`) selects supply with backpressure independently of the physical geometry. See [pickup timing](docs/simulator.md#picking-up-from-moving-belts-and-underground-endpoints).

### Configuration Overrides

- `terminal_swing_count`: force the output swings in a row, instead of the count the plan works out
- `search_for_fewer_wake_ups`: run the four searches for every build (default false)
- `check_start_dependence`: try every clock from other starts than the judged start too, and name the clocks that reach their target from some starts only (default false; see [docs/stability.md](docs/stability.md), "Start dependence")
- `judged_start`: the start every clock is judged from, `"backpressure"` (the part of the build that no clock controls is filled until it settles, then the clock starts) or `"cold"` (machines, buffers and hands empty); default `"backpressure"` (see [docs/stability.md](docs/stability.md), "How a clock is started")
- `kick_start_items`: items a machine that makes its own ingredient (pentapod eggs) is given once when a clock starts (default 200, the same kick start as the harness gives)

`src/config/schema.ts` (`ConfigOverridesSchema`) lists the others.

```json
"overrides": {
  "terminal_swing_count": 4,
  "search_for_fewer_wake_ups": true
}
```

#### The belt a clock is made for

The simulator assumes saturated input supply. Moving supply times the stacks within reach; backed-up supply makes one stack available each eligible pickup tick. An inserter changes its tick timing when the items on the belt are moving, and more so when the belt has gaps, so a clock that is exact on a backed-up belt can switch an inserter off holding a partial hand on a moving one.

Every clock names the belt it is made for:

- **moving**: some input lane of the build is not a dead end. The simulator times each pickup from the stacks the hand reaches on the moving lane.
- **backed-up belt**: every input lane is a dead end. The belt inserters get the windows they need with backpressure at the pickup.

Each window of an inserter that picks up from a belt gets room for one more hand, whether the lane is a dead end or not. The room is the ticks that hand takes at one lane stack a tick (`+4 ticks` for a hand of 16 from stacks of 4). A side pickup of an item that both lanes of its belt carry gets no room, because the far lane gives the hand what a gap on the near lane withholds.

The belt a clock is made for does not change how it ranks. An input lane that states no `lane_end` is a dead end; state `{"kind": "infinite"}` on a lane whose items move on past the build. A clock that does not hold the expected output is first made again with room for a hand of fuel, where the build has an inserter that takes fuel off the belt as well as an ingredient. The fuel slot asks for a hand at any tick, ahead of the hands the window is planned for. Where the windows of that inserter get no room for one more hand, each window stays open the ticks a hand of fuel takes to fill (`+4 ticks` for a hand of 16 from stacks of 4). Where they get that room and the fuel is on the lane nearest the inserter, each window stays open for the hand that the fuel delays, on top of that room: the hand cycle, less one tick, less the room for one more hand (6 ticks for a hand cycle of 11 and a room of 4). Elsewhere the room for one more hand already holds the hand of fuel, and a window gets nothing more. The description of the clock names the inserters. A clock that does not hold with the room either, or has no such inserter, is listed as unstable.

#### Searching for fewer wakeups

Four of the clocks are found by a search, which tries many clocks in the simulator: Time-Study Windows, Moved Output Swing, Phase-Shifted Batch and Pitch Pickups. Together they take most of the time of a generation. The other clocks are made without a search, such as Takt Batches, Euclidean Swings, Time-Division Windows and the other output swing counts.

By default the searches only run when none of the clocks made without one can be selected as stable: one that holds the setpoint and goes back to it after a disturbance. Then a search is the only way left to a stable clock, and all four run. Euclidean Swings waits for the searches where an inserter brings a machine an item that stacks to less than its hand, such as asteroid chunks. It is then made only when no clock before it can be selected as stable. Where a clock made without a search is stable, Pitch Pickups still runs when that clock has wakeups. It does not where the primary clock's period is a number of whole ticks so long that the long run cannot count the wakeups of a clock: there no clock can show fewer. Time-Study Windows and Phase-Shifted Batch run too when the primary clock's period is also at most 480 ticks. The others are left out, and the generator says which. Pitch Pickups runs because Coordinated Sources can take windows from its clock and then have fewer wakeups. Moved Output Swing found no clock with fewer wakeups past a stable one on any sample, with every search run on every sample as built and with backpressure (0.26.0).

A search can still find a stable clock with fewer wakeups than the one selected. Set `search_for_fewer_wake_ups: true` ("Search for fewer wakeups" in the UI) to run the searches for every build and have the clock with the fewest wakeups selected among all of them. It also tries the clock of one group of machines on every repeated group, where the build has repeated groups.

Where the build is several equal copies, with `copies` at 1, the generator also plans one copy by itself and tries its clock on every copy, whatever clock it has already found. It does not do so for a fluid setpoint, or where no other clock can be ranked.

## Troubleshooting

### Common Issues

**Issue**: Generated blueprint doesn't work in-game
- Verify your crafting speed and productivity match in-game values exactly
- Check that stack inserter capacity bonuses are correct
- Ensure belt configuration matches your actual build

**Issue**: Simulation takes too long
- Reduce the number of machines in your configuration
- Check for configuration errors causing infinite loops
- Ensure ingredients are available on belts

**Issue**: Node runs out of memory ("JavaScript heap out of memory") on a large build
- Describe the smallest repeating unit of the build and set `copies`, as above; a whole block of hundreds of inserters
  needs memory for every one of them
- A chain with no repeating unit can be given a larger heap: `NODE_OPTIONS=--max-old-space-size=8192 npm run calls -- --sample=...`
  (8 GB; the same variable works for any `node dist/...` script and the tests). The largest sample, low density
  structure with 15 inserters, peaks at the figure in the 0.14.0 pull request on the default heap

**Issue**: Unstable production in-game
- Review console output for stability warnings
- Consider adjusting configuration parameters

## Development

### Project Structure

```
src/
├── index.ts                # Node entry: the browser entry plus staged generation and data from resources/
├── browser/index.ts        # Browser entry (without Node built-ins)
├── light/index.ts          # Light entry: constants, status categories, search planner, ranking, lane facts
├── worker-engine/index.ts  # UI simulation worker entry: browser entry plus verification/session helpers
├── search-route/index.ts   # Simulator-free worker/coordinator contract
├── node/index.ts           # Node host: native add-on sessions, route.ts, data version
├── testing/index.ts        # Node-only test support for the UI
├── record-in-factorio.ts   # npm run record
├── verify-recording.ts     # npm run verify
├── common/                 # Shared constants (entity types, enable control types), logger
├── config/                 # Configuration schemas, parsers, format and lane/copy checks
│   ├── schema.ts           # Zod schemas for configuration checks
│   ├── loader.ts           # Configuration file loader (Node)
│   ├── config-browser.ts   # Configuration parsers without Node built-ins
│   └── config-paths.ts     # Path constants for sample configurations
├── data/                   # FactorioDataService, item/recipe refs and factorio-data-file.ts
├── data-types/             # Duration, Fraction, OpenRange, planner fact/graph types
├── build/                  # The format of a saved build, and the check of each entity record in it (../docs/maintainer/entity-records.md)
├── blueprint-io/           # Entities of a blueprint from and to their records
├── import/                 # Blueprint import (importBlueprint), research templates and research application
├── crafting/               # Planning, search, assessment and blueprint export (tick simulation runs in ../clock-generator-core)
│   ├── plan/               # Feasibility, cycle allocation, planning runs and core backend binding (run-backend.ts)
│   ├── search/             # Ordinary search scheduling (ordinary/), ranking, eligibility, verification and Node host bridge
│   ├── assessment/         # Clock evidence, proof ledger, return witnesses, long-run/shared-lane/target verdicts
│   ├── installation/       # Enable-window grouping, decider order and blueprint export
│   ├── candidates/         # Clocks built from another clock or search
│   ├── sequence/           # Cycle counts, transfer and state history serializers
│   ├── graph/              # Component and build-region graphs
│   └── facts/              # Planner facts
├── entities/               # Machine, inserter, belt, chest and drill models and traits; `record.ts` of a kind is its record in a saved build
├── state/                  # Entity states, status categories and the reason table of recorded histories
├── blueprints/             # Blueprint encoding/decoding
├── harness/                # Running a build in a headless Factorio (record, test:game)
└── verification/           # Comparing a recording with the simulator (verify)

resources/
├── data-filtered.json      # The game data, and under `names` the in-game English names of its items and recipes
├── filter-raw.js           # Makes data-filtered.json from `factorio --dump-data` and the game's locale (FACTORIO_DATA_DIR)
├── clock_generator_staging.zip # The save test:game builds in
└── config-samples/         # Sample configurations and scaffolds, by build
```

### Running Tests

```bash
npm test                 # the `unit` and `core-replay` projects and their `-shared` and `-source` parts: about a minute
npm run test:generation  # the `generation` project: the clocks of whole samples, a few minutes
npm run test:all         # all projects in vitest.config.ts
```

The generation tests are the files named `*.generation.test.ts` ([vitest.config.ts](vitest.config.ts)). They generate every clock of a sample and check what is selected, so they take as long as the slowest sample (most of it one test of agricultural science). Pull requests run the projects of `npm test`; pull requests to master run the generation tests too (`.github/workflows/test.yml`). Run `npm run test:all` before opening one.

The tests run the engine as tsc builds it into `dist/`, which the three commands above build first: run from the TypeScript as Vite transforms it for the tests, the generation tests take 1.8 times as long. A run of `npx vitest` stops and asks for `npm run build` when `dist/` is missing or older than `src/` or `tsconfig.build.json`. Only the projects `unit-source` and `core-replay-source` run the TypeScript of `src/`: the few tests that replace a module or load the engine again ([ci/source-tests.ts](ci/source-tests.ts)).

Vitest runs each test file in its own instance of Node, except the files of the project `unit-shared` ([ci/shared-tests.json](ci/shared-tests.json)): there one instance runs many files, since loading the engine takes longer than most of them run. Such a file must leave that instance as it found it: the environment, the working folder, the globals, the listeners and the state of the engine. It writes no file, starts no other program, thread or timer, and uses no snapshot. [tests/shared-process.setup.ts](tests/shared-process.setup.ts) fails the file that leaves something changed, and names what. The game data is frozen there. What the engine keeps on purpose from one generation to the next is listed in that file.

### Recording a Build in Factorio

`npm run record` starts a headless Factorio on a copy of a save, builds a blueprint in it, records it with the recorder mod of this repository and writes a recording that `npm run verify` reads. No game window and no player are needed.

```bash
export FACTORIO_PATH=~/Games/factorio          # executable or install folder, or --factorio=
export FACTORIO_HARNESS_SAVE=~/saves/test.zip  # or --save=
npm run record -- --blueprint=build.txt --out=recording.json --ticks=3600 --warmup=300 \
    --seed='[{"target":{"recipe":"pentapod-egg"},"item":"pentapod-egg","count":200}]' \
    --clock=clock-blueprint.txt --config=config.json
```

- `--seed` adds items right before the recording starts. `target` picks the built entities by `name`, `type`, `recipe` or `unit_number`; `inventory` is `input`, `output`, `fuel`, `modules` or `chest`, and by default wherever the entity takes the item. `count` is per entity, and per lane for belts.
- `--clock` replaces the clock the build came with: its combinators are built below the build and wired to the inserters their tags name (in a string from before the tags, their descriptions). The inserters are found by matching the build to `--config`, the config the clock was generated from. Belt inserters are matched by what lies on their belt, so give belts a `--warmup` to fill.
- `--unclocked` removes the build's clock and lets its inserters run freely. Without either, the build is recorded as it is.
- `--settle` runs the build for a number of ticks on its new clock and seeds before the recording starts, so its start-up is not counted.
- `--lua` runs a Lua chunk right before the recording starts, called with `(entities, surface, area)`, for anything a seed cannot express.
- `--watch` also opens the game with graphics, joined to the run as a spectator over the build. The game then runs at speed 1 unless `--speed` says otherwise, and the run ends when that window is closed. Whoever watches is an admin of the game, with alt mode on, and the game shows the FPS/UPS counter and the wakeup lists (`show-fps` and `show-wakeup-lists`, set to always, so debug mode need not be on).

The save is never written to; Factorio gets a temporary write-data folder (`--work-dir` keeps it). The save needs a place where the blueprint can be built and powered, such as an editor map with a global electric network. Run `npm run record` without arguments for all options.

### Recording the Samples: `npm run test:game`

Game-backed verification is organized under [`tests/game`](tests/game/README.md): isolated mechanic experiments
and generated-clock build checks have separate locations. `npm run test:game -- <file>` runs selected local Factorio
checks, while `npm run test:typecheck` checks their code without Factorio. CI runs simulator unit/generation tests
and type-checks the game tests; it does not collect new game evidence. Use `npm run probe -- ...` to retain a raw
pickup capture, with shared helpers composed automatically. The guide lists prerequisites, commands and scope.

Copy `.env.example` to `.env` and set `FACTORIO_PATH` to your Factorio executable or install folder; `vitest.game.config.ts` loads it automatically, so `npm run test:game` picks it up without exporting anything by hand. `FACTORIO_HARNESS_SAVE` already defaults to the staging save committed at `resources/clock_generator_staging.zip`. `.env` is not read by `npm run record` or `npm run verify`, which still take `FACTORIO_PATH`/`FACTORIO_HARNESS_SAVE` from the shell environment or `--factorio=`/`--save=`.

`npm run test:game:watch` runs the scaffold-recordings suite with the game also open with graphics, joined as a spectator over the build, to watch them. All builds then run in one game, each built in the place of the one before it, so there is one window and the game with graphics starts once; it closes by itself after the last build. The builds run at `WATCH_SPEED` (in `tests/game/builds/scaffold-recordings.game.test.ts`) instead of the 1000 they run at unwatched, slow enough to follow over a remote connection. That speed is only where the first build starts: whoever watches is an admin of the game, so they can set its speed (`/c game.speed = 16`), pause it or open the editor (`/editor`) for its time controls, and the builds after keep what they set. Close the window early and the builds left run unwatched at full speed. Narrow it to some builds with `npm run test:game:watch -- -t "automation science"`. Without `:watch` every build still gets a game of its own, so it starts from the save as it is.

### Verifying a Recording

`npm run verify` lays a recording against the simulator. It generates the clocks of the config, runs the one that was built on its own in the simulator, as its blueprint runs it in the game, and compares that run with the recording. The run is written in the format of the recorder, so both are read by the same functions (`src/verification/compare-recordings.ts`).

```bash
npm run verify -- --config=config.json --recording=recording.json [--alternative=planned-belt-slack]
```

- `--alternative` names the clock that was recorded, by its id, label or index in the list of clocks. Without it, the clock the generator selects is taken.
- `--overrides` merges config overrides (JSON) into the config, e.g. the swing count of the clock that was built; `--items-tolerance` and `--state-agreement` set how close the two have to be. Run `npm run verify` without arguments for the defaults.
- The report gives, game against simulator: the output of every period, the wakeups a minute, what every inserter moved and every machine finished in a period, and how much of the time each showed the same state at the same place in the period. A build that takes several periods to repeat, or a loop of machines the clock does not hold to a place in the period, shows other states at the same place without being any different, so that figure comes with how alike the two are wherever in the period.
- It exits with 1 when the two moved something else: a period off the expected output, an inserter or a machine that moves another amount in a period, or a recorded clock that is not the clock of the config. States that differ are listed and do not fail it.
- A build with fuel is also checked for the fuel its machines burned against the energy consumption of the config, and its fuel inserters against their fuel clocks.

`npm run test:game` makes the same comparison for every scaffold it records.


### Configuration Validation

Configurations are validated at runtime using [Zod](https://zod.dev/) schemas. If you provide an invalid configuration, you'll get detailed error messages:

```typescript
import { parseConfig } from './config/loader';
import { ConfigValidationError } from './config/errors';

try {
    const config = await parseConfig(jsonString);
} catch (error) {
    if (error instanceof ConfigValidationError) {
        console.error(error.getFormattedIssues());
        // Output: setpoint.items_per_second: Invalid input: expected number, received string (expected number)
    }
}
```

### Browser Compatibility

The browser entry works without Node built-ins. It does not read the game data itself and has no simulator of its own.
Initialize the data and install a simulator session before you generate.

The package has no function that opens a session in a browser. Bring your own: its method
`run(request: string): string` sends the text to the WebAssembly module and returns its answer. The example uses the
site's `openCoreJob` ([coreSession.ts](../clock-generator-ui/src/worker/coreSession.ts)), which is not in the package.
`npm run build:core` in `clock-generator-ui/` makes the module, `src/worker/core/engine_wasm_session.wasm`.
For a configuration with `output_lines`, also call `registerOutputLinesPreflight` with the module's preflight (`preflightOf`
in the same file). Without it, planning does not read the lines.

```typescript
import { FactorioDataService, generateClockForConfig, installRunBackend, parseConfigFromJson } from 'clock-generator/browser';
import { openCoreJob } from './coreSession';

const game_data = await (await fetch('/data-filtered.json')).text();
FactorioDataService.initialize(JSON.parse(game_data));
const config = parseConfigFromJson(await (await fetch('/my-config.json')).text());
const module = await WebAssembly.compile(await (await fetch('/engine_wasm_session.wasm')).arrayBuffer());

const job = openCoreJob(module, game_data);
installRunBackend({ core: job, periodic_stock: true });
try {
    const result = generateClockForConfig(config);
    console.log(result.blueprint.label);
} finally {
    installRunBackend(undefined);
    job.close();
}
```


## License

MIT, see [LICENSE](../LICENSE).
