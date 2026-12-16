import fs from "node:fs";
import path from "node:path";
import {expect, test} from "vitest";
import {type FactorioBlueprintFile} from "../../../src/blueprints/blueprint";
import {Direction} from "../../../src/blueprints/components";
import {encodeBlueprintFile} from "../../../src/blueprints/serde";
import {loadConfigFromFile} from "../../../src/config/loader";
import {rateDecimal} from "../../../src/config/setpoint-rate";
import {type GeneratedClock, type HarnessOptions, recordInFactorio} from "../../../src/harness/factorio-harness";
import {writeCommitted} from "../../committed-data.cjs";
import {composeProbeSource} from "../helpers/probe-source";
import {type ClockSample, judgeShortClock} from "./lpd-short-period-judgement";
import {shortClockFixture, shortClockInputs, shortClockReference, shortClockRule} from "./lpd-short-period-reference";

const fixture = path.join(shortClockFixture, "two-stage-short-clock");
const minute = 3600;
const steadyBound = 10 * minute;

function scaffold(hands: readonly number[]): string {
    const placed = (name: string, x: number, y: number) => ({name, position: {x, y}});
    const modules = (name: string, quality: string, inventory: number, ...slots: number[]) => ({
        id: {name, quality}, items: {in_inventory: slots.map(stack => ({inventory, stack}))},
    });
    const plant = (x: number, recipe: string) => ({
        ...placed("electromagnetic-plant", x, 0), quality: "legendary", recipe,
        items: [modules("productivity-module-3", "legendary", 4, 0, 1, 2, 3, 4)],
    });
    const beacon = (x: number, y: number, items: ReturnType<typeof modules>[]) => ({
        ...placed("beacon", x, y), quality: "legendary", items,
    });
    const speedPair = (quality: string) => [modules("speed-module-3", quality, 1, 0, 1)];
    const supply = (x: number, y: number, item: string) => ({
        ...placed("infinity-chest", x, y),
        infinity_settings: {filters: [{name: item, count: 200, mode: "exactly", index: 1}]},
    });
    const arm = (id: number, x: number, y: number, direction: Direction, name: string) => ({
        ...placed("stack-inserter", x, y), direction, quality: "legendary", override_stack_size: hands[id - 1],
        use_filters: true, filters: [{index: 1, name}],
    });

    const poles = [
        {...placed("substation", -3, 0), entity_number: 101},
        {...placed("substation", 10, 0), entity_number: 102},
        {...placed("substation", 3, 7), entity_number: 103},
    ];
    const copper = 5;
    const entities = [
        plant(0, "electronic-circuit"), plant(7, "advanced-circuit"),
        // Four legendary beacons per plant transmit at 2.5 × 0.5. The module speed sums
        // are 4.60 and 9.40, giving 5 × (1 − 0.75 + 1.25 × sum) = 30 and 60.
        beacon(-5.5, -4.5, speedPair("rare")),
        ...[-1.5, 1.5, 4.5].map(y => beacon(-5.5, y, speedPair("normal"))),
        ...[-4.5, -1.5, 1.5].map(y => beacon(12.5, y, speedPair("legendary"))),
        beacon(12.5, 4.5, [modules("speed-module-3", "legendary", 1, 0), modules("speed-module-3", "uncommon", 1, 1)]),
        supply(-1.5, -3.5, "iron-plate"),
        // Independent access to the same inexhaustible copper supply at three pickup tiles.
        supply(0.5, -3.5, "copper-cable"), supply(0.5, 3.5, "copper-cable"), supply(6.5, -3.5, "copper-cable"),
        supply(8.5, -3.5, "plastic-bar"),
        {...placed("buffer-chest", 3.5, 0.5), bar: 2},
        {...placed("infinity-chest", 7.5, 3.5), infinity_settings: {remove_unfiltered_items: true}},
        arm(1, -1.5, -2.5, Direction.NORTH, "iron-plate"),
        arm(2, 0.5, -2.5, Direction.NORTH, "copper-cable"),
        arm(3, 6.5, -2.5, Direction.NORTH, "copper-cable"),
        arm(4, 8.5, -2.5, Direction.NORTH, "plastic-bar"),
        arm(5, 0.5, 2.5, Direction.SOUTH, "copper-cable"),
        arm(6, 2.5, 0.5, Direction.WEST, "electronic-circuit"),
        arm(7, 4.5, 0.5, Direction.WEST, "electronic-circuit"),
        arm(8, 7.5, 2.5, Direction.NORTH, "advanced-circuit"),
        placed("electric-energy-interface", 3, 5),
    ];
    return encodeBlueprintFile({blueprint: {
        item: "blueprint", label: "Short-period circuit chain", version: 562954248388608,
        entities: [...entities.map((entry, index) => ({entity_number: index + 1, ...entry})), ...poles],
        wires: [[101, copper, 103, copper], [102, copper, 103, copper]],
    }} as unknown as FactorioBlueprintFile);
}

interface Capture {
    protocol: {steady?: number; ended: number; result: string};
    firstTick?: number;
    samples: ClockSample[];
    plants: {recipe: string; speed: number; productivity: number}[];
    arms: {unit: number; capacity: number}[];
    bufferSlots: number;
    pickup: Record<1 | 4 | 7, {x: number; y: number}>;
}

test("short-period circuit chain matches one settled repeat", async context => {
    const config = await loadConfigFromFile(fixture + ".config.json");
    const clock: GeneratedClock = {
        blueprint: fs.readFileSync(fixture + ".blueprint.txt", "utf8").trim(),
        schedule: JSON.parse(fs.readFileSync(fixture + ".schedule.json", "utf8")),
    };
    const feeds = shortClockInputs(config);
    const reference = shortClockReference(config, feeds);
    const {period, recordTicks} = reference;
    expect(clock.schedule.counted_ticks).toBe(period);
    const cap = steadyBound + period + recordTicks;
    const lua = composeProbeSource(path.join(__dirname, "lpd-short-period-probe.lua"), {
        inputs: Object.values(feeds), period, minute, expected: rateDecimal(config.setpoint.items_per_second) * minute / 60,
        steady_bound: steadyBound, cap, record_ticks: recordTicks,
    });
    const hands = config.inserters.map(arm => arm.stack_size!);
    const blueprint = scaffold(hands);
    const factorio = process.env.FACTORIO_PATH ?? "", save = process.env.FACTORIO_HARNESS_SAVE ?? "";
    // Validate the fixture, scaffold and probe before skipping a run without the harness.
    if (!factorio || !save || !fs.existsSync(save)) {
        return context.skip("Host setup completed. Factorio harness is not configured");
    }
    const captureRoot = path.resolve(process.env.LPD_SHORT_CLOCK_CAPTURE_DIR ?? ".scratch/lpd-short-period-clock");
    fs.mkdirSync(captureRoot, {recursive: true});
    const directory = fs.mkdtempSync(path.join(captureRoot, "run-"));
    const work = path.join(directory, "game");
    const options: HarnessOptions = {
        factorio, save, config, clock, lua, blueprint,
        warmup_ticks: 1, settle_ticks: cap, ticks: 2, record_at_once: true, seed: [], unclocked: false,
        game_speed: 1000, watch: false, timeout_seconds: 900, cache: false,
        out: path.join(directory, "recording.json"), work_dir: work, log() {},
    };
    const result = await recordInFactorio(options);

    const raw = path.join(work, "script-output", "short-period-clock.json");
    const json = fs.readFileSync(raw, "utf8");
    const trace = JSON.parse(json) as Capture;
    writeCommitted(path.join(directory, "short-period-clock.json.zst"), json);
    fs.unlinkSync(raw);
    const wiring = result.start.clock as {wired: {inserter: number}[]};
    const wires = Object.values(wiring.wired);
    expect(wires.map(wire => wire.inserter).sort((a, b) => a - b), directory).toEqual(config.inserters.map(arm => arm.id));
    expect(trace.plants).toEqual(config.machines.map(machine => ({
        recipe: machine.recipe.name, speed: machine.crafting_speed, productivity: machine.productivity! / 100,
    })));
    expect(trace.arms.map(arm => arm.capacity)).toEqual(hands);
    expect(trace.bufferSlots).toBe(2);
    expect(trace.protocol.steady, `${trace.protocol.result} · ${directory}`).toBeDefined();
    expect(trace.protocol.ended).toBeLessThanOrEqual(cap);
    expect(trace.firstTick).toBeGreaterThan(trace.protocol.steady!);
    expect(trace.samples).toHaveLength(recordTicks + 1);

    const rule = shortClockRule(feeds, trace.pickup, reference);
    const verdict = judgeShortClock(trace.samples, rule);
    fs.writeFileSync(path.join(directory, "judgement.json"), JSON.stringify({rule, ...verdict}, null, 2) + "\n");
    expect(verdict.passes, JSON.stringify({directory, repeats: verdict.repeats})).toBe(true);
}, 1_000_000);
