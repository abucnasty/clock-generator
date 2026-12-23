import { askCorePart, type PartDrill, type PartStep } from "../../../core/core-part";
import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {Config, ConfigSchema} from "../../../../src/config";
import {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {composeProbeSource} from "../../helpers/probe-source";

/**
 * A big mining drill into a legendary steel chest, one build a research level, from 0.425 to 25,000 items a tick, against
 * the simulator tick by tick (chest-probe.lua): the chest filled from empty by the drill always enabled, and refilled
 * from full after takes by the drill enabled 1, 2 or 3 ticks at a time. The scrap cases mine 0.98, 1 and 1.54 items a tick
 * with the mining bar alone. See README.md, "A drill into a chest".
 */
interface ChestCase {
    name: string;
    /** Mining productivity 3's level, 1 and 2 researched: (level - 1) x 10% */
    level: number;
    mode: "fill" | "gated";
    ticks: number;
    drill_last?: boolean;
    position?: {x: number; y: number};
    /** Mines scrap beside 4 legendary beacons, which take its mining bar to about an item a tick or over */
    scrap?: ScrapSpeed;
}
/** The items a second of the mining bar on scrap, and the 8 modules of the beacons as [name, quality, count] */
interface ScrapSpeed {rate: number; modules: [string, string, number][]}

/** 4 legendary beacons give half of 2.5 times their modules' bonus: +575%, +600% and +1250% on the drill's own +500% */
const SCRAP: ScrapSpeed[] = [
    {rate: 58.75, modules: [["speed-module-3", "rare", 5], ["speed-module-2", "normal", 2]]},
    {rate: 60, modules: [["speed-module-3", "rare", 5], ["speed-module-2", "normal", 2], ["speed-module", "normal", 1]]},
    {rate: 92.5, modules: [["speed-module-3", "legendary", 8]]},
];
/** The lowest level the probe can set: its bonus bar makes an item every few ticks */
const SCRAP_LEVEL = 3;
const LEVELS = [8, 45, 400, 4000, 7999, 40000, 100000, 1000000];
/** The drill's items a tick: 4 legendary speed modules 3 move its bar 0.25 a tick */
const rateOf = (level: number, scrap?: ScrapSpeed) => (scrap ? scrap.rate / 60 : 0.25) * (1 + (level - 1) * 0.1);
const fillTicks = (level: number, scrap?: ScrapSpeed) => Math.min(18000, Math.ceil(6000 / rateOf(level, scrap)) + 60);
/** Every 30 ticks a take of all, 1,000, 100 or 10 ore, and from tick 5 a window of 1, 2 or 3 ticks: 24 of each kind */
const GATED = {period: 30, takes: [-1, 1000, 100, 10], open: 5, windows: [1, 2, 3]};
const GATED_TICKS = 24 * GATED.period;

export function chestCases(): ChestCase[] {
    return [
        ...LEVELS.map((level): ChestCase => ({name: `fill-l${level}`, level, mode: "fill", ticks: fillTicks(level)})),
        ...LEVELS.map((level): ChestCase => ({name: `gated-l${level}`, level, mode: "gated", ticks: GATED_TICKS})),
        // the rule check's variants, at levels where one mining tick fills the chest or nearly does
        {name: "fill-l40000-drill-last", level: 40000, mode: "fill", ticks: fillTicks(40000), drill_last: true},
        {name: "gated-l100000-drill-last", level: 100000, mode: "gated", ticks: GATED_TICKS, drill_last: true},
        {name: "gated-l100000-moved", level: 100000, mode: "gated", ticks: GATED_TICKS, position: {x: 203, y: -141}},
        ...SCRAP.flatMap((scrap): ChestCase[] => [
            {name: `fill-scrap-${scrap.rate}`, level: SCRAP_LEVEL, mode: "fill", ticks: fillTicks(SCRAP_LEVEL, scrap), scrap},
            {name: `gated-scrap-${scrap.rate}`, level: SCRAP_LEVEL, mode: "gated", ticks: GATED_TICKS, scrap},
        ]),
    ];
}

/** 4 legendary beacons in a row above the drill, each with the next two modules */
function beaconsOf(scrap: ScrapSpeed) {
    const modules = scrap.modules.flatMap(([name, quality, count]) => Array.from({length: count}, () => ({name, quality})));
    return [-3.5, -0.5, 2.5, 5.5].map((x, beacon) => ({name: "beacon", quality: "legendary", position: {x, y: -3.5},
        items: modules.slice(2 * beacon, 2 * beacon + 2).map((id, stack) => ({id, items: {in_inventory: [{inventory: 1, stack}]}}))}));
}

function chestBlueprint(variant: ChestCase): string {
    const drill = {name: "big-mining-drill", position: {x: 0.5, y: 0.5}, direction: 4, items: [{id: {name: "speed-module-3", quality: "legendary"},
        items: {in_inventory: Array.from({length: 4}, (_, stack) => ({inventory: 2, stack}))}}]};
    const chest = {name: "steel-chest", quality: "legendary", position: {x: 3.5, y: 0.5}};
    // the recorder starts only with a machine or an inserter in the build: an idle assembler away from the drill
    const idle = {name: "assembling-machine-1", position: {x: 0.5, y: 9.5}, recipe: "rail"};
    const entities = [...(variant.drill_last ? [chest, idle, drill] : [drill, chest, idle]), ...(variant.scrap ? beaconsOf(variant.scrap) : [])];
    return encodeBlueprintFile({blueprint: {item: "blueprint", label: `Drill chest ${variant.name}`, version: 562949955649536,
        entities: entities.map((entity, index) => ({entity_number: index + 1, ...entity}))}} as unknown as FactorioBlueprintFile);
}

/** The build as a config: the steel chest as a buffer chest of the ore with its slots, the drill as the game has it */
export function chestConfig(slots: number, productivity: number, speed_bonus: number, ore = "iron-ore"): Config {
    const item = {name: ore, quality: "normal"};
    return ConfigSchema.parse({
        setpoint: {item: { name: "iron-plate", quality: "normal" }, items_per_second: 1, copies: 1}, belts: [], inserters: [],
        machines: [{id: 1, recipe: { name: "iron-plate", quality: 'normal' as const }, crafting_speed: 1, productivity: 0, prototype: "electric-furnace"}],
        drills: {configs: [{id: 1, type: "big-mining-drill", mined_item_name: item, speed_bonus, productivity, target: {type: "chest", id: 1}}]},
        chests: [{id: 1, type: "buffer-chest", storage_size: slots, item_filter: item}],
    });
}

interface Row {t: number; n: number; p: number; b: number; d: boolean; r?: number; g?: number}
interface Tick {n: number; p: number; b: number; hold: number; enabled: boolean; room_before: number; hold_before: number}

/**
 * The simulator's drill driven by the game's probe, tick by tick: the probe takes and switches the gate after the
 * tick's entities, so in tick k the chest has lost row k - 1's take before the drill, and the drill is enabled when it
 * was not disabled in row k - 1. Game row k is the simulator's k-th tick.
 */
export function replayChest(config: Config, log: Row[], room: number): Tick[] {
    const drill = "drill:1", container = "chest:1", item = config.drills!.configs[0].mined_item_name;
    const steps: PartStep[] = [];
    if (log[0].n > 0) steps.push({container_add: {container, item, quantity: log[0].n}});
    const reads = log.slice(1).map((_, i) => {
        const prior = log[i], enabled = !prior.d;
        if (prior.r) steps.push({container_take: {container, item, quantity: prior.r}});
        const before = steps.push({container: {container, item}}) - 1;
        steps.push({drill_tick: {drill, tick: i + 1, enabled, bonus_progress: true}}, {container: {container, item}});
        return {before, enabled};
    });
    const {answers} = askCorePart(config, steps);
    const ticks: Tick[] = [{n: log[0].n, p: 0, b: 0, hold: 0, enabled: true, room_before: room - log[0].n, hold_before: 0}];
    for (const {before, enabled} of reads) {
        const after = answers[before + 1] as PartDrill & {bonus: number};
        ticks.push({n: answers[before + 2] as number, p: after.progress, b: after.bonus, hold: after.held, enabled,
            room_before: room - (answers[before] as number), hold_before: ticks.at(-1)!.hold});
    }
    return ticks;
}

for (const variant of chestCases()) test(`drill into a chest: ${variant.name}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.DRILLS_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, variant.name) : fs.mkdtempSync(path.join(os.tmpdir(), "drills-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty DRILLS_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    const ore = variant.scrap ? "scrap" : "iron-ore";
    try {
        const blueprint = chestBlueprint(variant);
        const lua = composeProbeSource(path.join(__dirname, "chest-probe.lua"),
            {mode: variant.mode, item: ore, level: variant.level, ticks: variant.ticks, ...(variant.mode === "gated" && GATED)});
        fs.writeFileSync(path.join(scratch, "blueprint.txt"), blueprint + "\n");
        await recordInFactorio({factorio: factorio!, save: save!, blueprint, lua, out: path.join(scratch, "recording.json"),
            work_dir: path.join(scratch, "game"), drill_resource: ore, ...(variant.position && {position: variant.position}),
            ticks: variant.ticks + 30, warmup_ticks: 1, settle_ticks: 0, seed: [], unclocked: true, game_speed: 1000, watch: false,
            timeout_seconds: 600, log() {}});
        const report = JSON.parse(fs.readFileSync(path.join(scratch, "game/script-output/chest-probe.json"), "utf8"));
        const log = Object.values(report.log) as Row[];
        const {room, slots, productivity_bonus, speed_bonus, mining_speed} = report.info;
        expect(room, "a legendary steel chest's room for the ore").toBe(6000);
        const rate = mining_speed * (1 + speed_bonus) / 60 / (variant.scrap ? 0.5 : 1) * (1 + productivity_bonus);
        expect(rate, "the drill's items a tick").toBeCloseTo(rateOf(variant.level, variant.scrap), 6);

        const replay = replayChest(chestConfig(slots, productivity_bonus * 100, speed_bonus, ore), log, room);
        fs.writeFileSync(path.join(scratch, "comparison.json"), JSON.stringify({info: report.info, game: log, replay}) + "\n");
        for (let k = 1; k < log.length; k++) {
            expect(replay[k].n, `the chest's count at tick ${k}`).toBe(log[k].n);
            expect(Math.abs(replay[k].p - log[k].p), `the mining bar at tick ${k}: ${replay[k].p} against ${log[k].p}`).toBeLessThan(1e-6);
            expect(Math.abs(replay[k].b - log[k].b), `the bonus bar at tick ${k}: ${replay[k].b} against ${log[k].b}`).toBeLessThan(1e-6);
        }
        if (variant.mode === "fill") {
            // the chest is full a tick after the mining ticks its room takes: what a tick mines drops in the next
            const full = log.findIndex(row => row.n >= room);
            expect(full, "the chest fills").toBeGreaterThan(0);
            if (rate >= 10) expect(full, "the tick the chest is full").toBe(Math.ceil(room / rate) + 1);
            // no cap on a tick's drop: a hold of more than the chest's room drops as far as the room in one tick
            if (rate >= room) expect(log[2].n, "the chest's count in the drill's second tick").toBe(room);
        } else {
            // a window whose first tick finds the drill holding the chest's room fills it in that tick
            const covered = replay.filter((tick, k) => k > GATED.period && tick.enabled && !replay[k - 1].enabled && tick.hold_before >= tick.room_before);
            for (const tick of covered) expect(tick.n, "a window whose hold covers the room").toBe(room);
            if (rate >= room) expect(covered.length, "windows whose hold covers the room").toBeGreaterThan(0);
        }
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 700_000);
