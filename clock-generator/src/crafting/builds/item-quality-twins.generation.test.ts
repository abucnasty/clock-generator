import { expect, test } from "vitest";
import { CollectingLogger } from "../../common/logger";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { ConfigSchema, type Config } from "../../config/schema";
import { FactorioDataService } from "../../data/factorio-data-service";
import { isItemRef, itemRef, type ItemRef } from "../../data/item-ref";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { planClockAlternatives } from "../alternatives/alternatives-plan";
import type { ClockAlternativesResult } from "../alternatives/alternatives-types";
import { buildRegionsOf, firstOrbitOf } from "../graph/build-regions";
import { cutRegionConfig } from "../graph/region-config";

function uncommonTwin(config: Config): Config {
    const uncommon = (item: ItemRef): ItemRef => FactorioDataService.isItem(item.name) ? itemRef(item.name, "uncommon") : item;
    return ConfigSchema.parse({
        ...config,
        setpoint: { ...config.setpoint, item: uncommon(config.setpoint.item) },
        machines: config.machines.map(machine => ({ ...machine, recipe: { ...machine.recipe, quality: "uncommon" } })),
        belts: config.belts.map(belt => ({ ...belt, lanes: belt.lanes.map(lane => ({ ...lane, ingredient: lane.ingredient === null ? null : uncommon(lane.ingredient) })) })),
        inserters: config.inserters.map(inserter => ({ ...inserter, filters: inserter.filters?.map(uncommon) })),
        chests: config.chests?.map(chest => {
            if (chest.type === "infinity-chest") {
                return { ...chest, item_filter: chest.item_filter?.map(filter => ({ ...filter, item_name: uncommon(filter.item_name) })) };
            }
            if (chest.type === "buffer-chest") return { ...chest, item_filter: uncommon(chest.item_filter) };
            if (chest.type === "rocket-silo") return { ...chest, recipe_quality: "uncommon" };
            return {
                ...chest,
                slot_filters: chest.slot_filters?.map(filter => filter.item === undefined ? filter : { ...filter, item: uncommon(filter.item) }),
            };
        }),
    });
}

function normalNames(value: unknown): unknown {
    if (isItemRef(value)) return itemRef(value.name);
    if (typeof value === "string") {
        return value
            .replace(/(^|[.!?] )Uncommon ([a-z])/g, (_, sentence_start: string, initial: string) => sentence_start + initial.toUpperCase())
            .replace(/\b[Uu]ncommon |\/uncommon|,quality=uncommon/g, "");
    }
    if (Array.isArray(value)) return value.map(normalNames);
    if (value instanceof Map) return new Map([...value].map(([key, entry]) => [normalNames(key), normalNames(entry)]));
    if (value !== null && typeof value === "object") {
        return Object.fromEntries(Reflect.ownKeys(value)
            .filter(key => Object.prototype.propertyIsEnumerable.call(value, key))
            .map(key => [normalNames(key), normalNames(Reflect.get(value, key))]));
    }
    return value;
}

type Listed = Pick<ClockAlternativesResult, "alternatives"> & Partial<ClockAlternativesResult>;
type Generate = (config: Config, options: { logger: CollectingLogger }) => Listed;

/** Only the primary clock of the build, without the searches and the other clocks */
const primaryOnly: Generate = (config, options) => ({ alternatives: planClockAlternatives(config, options).primary?.alternatives ?? [] });

function observations(config: Config, generate: Generate) {
    const logger = new CollectingLogger();
    const generated = generate(config, { logger });
    expect(generated.alternatives.length).toBeGreaterThan(0);
    return {
        proofLedgers: generated.alternatives.map(clock => clock.assessment.proof_ledger),
        clocks: generated.alternatives.map(clock => ({ id: clock.id, maker: clock.maker, verdict: clock.verdict, ranking: clock.ranking })),
        order: generated.order,
        selected: generated.selected_index,
        windows: generated.alternatives.map(clock => clock.result.clock_windows),
        insights: generated.alternatives.map(clock => clock.insights),
        warnings: logger.getMessages().filter(message => message.level === "warn" || message.level === "error").map(message => message.message),
        notMade: generated.not_made,
        regions: buildRegionsOf(config),
        lanes: generated.lanes,
        // the hash of each row's check is set apart: it hashes the judged config, item qualities included
        checkedLanes: generated.alternatives.map(clock => clock.checked_lanes && ({
            ...clock.checked_lanes,
            rows: clock.checked_lanes.rows.map(({ judged_config_sha256: _hash, ...row }) => row),
        })),
        judgedHashes: generated.alternatives.flatMap(clock => clock.checked_lanes?.rows.map(row => row.judged_config_sha256) ?? []),
        outputs: generated.alternatives.map(clock => ({
            rate: clock.assessment.items_per_second,
            stability: clock.result.stability_check,
            region: clock.result.region_layer,
        })),
    };
}

const machine = (id: number, recipe: string, crafting_speed: number) => ({ id, recipe: { name: recipe, quality: 'normal' as const }, crafting_speed, productivity: 0 });
const stock = (id: number, item_name: string) => ({ id, type: "infinity-chest", item_filter: [{ item_name: itemRef(item_name), request_count: 100 }] });
const disposal = (id: number) => ({ id, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true });
const m = (id: number) => ({ type: "machine", id });
const c = (id: number) => ({ type: "chest", id });
const arm = (source: { type: string; id: number }, sink: { type: string; id: number }) =>
    ({ source, sink, prototype: "fast-inserter", quality: "normal", stack_size: 2 });

function bacteriaConfig(): Config {
    return ConfigSchema.parse({
        setpoint: { item: { name: "iron-bacteria", quality: "normal" }, items_per_second: 3, copies: 1 },
        machines: [machine(1, "iron-bacteria-cultivation", 4)],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: ["iron-bacteria", "bioflux"].map(ingredient => ({ ingredient: itemRef(ingredient), stack_size: 4 })) }],
        chests: [disposal(2)],
        inserters: [
            ...["iron-bacteria", "bioflux"].map(item => ({ ...arm({ type: "belt", id: 1 }, m(1)), stack_size: 6, filters: [itemRef(item)] })),
            { ...arm(m(1), c(2)), stack_size: 3 },
        ],
    });
}

function siloConfig(): Config {
    return ConfigSchema.parse({
        setpoint: { item: { name: "lithium-plate", quality: "normal" }, items_per_second: 0.5, copies: 1 },
        machines: [machine(1, "lithium-plate", 4)],
        belts: [],
        chests: [stock(1, "lithium"), disposal(2), { id: 3, type: "rocket-silo", recipe_quality: "normal", crafting_speed: 13.5, productivity: 10 }],
        inserters: [arm(c(1), c(3)), arm(c(3), m(1)), arm(m(1), c(2))],
    });
}

function groupedConfig(): Config {
    return ConfigSchema.parse({
        setpoint: { item: { name: "inserter", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [machine(1, "inserter", 2), machine(2, "copper-cable", 2), machine(3, "electronic-circuit", 2),
            machine(4, "copper-cable", 2), machine(5, "electronic-circuit", 2)],
        belts: [],
        chests: [stock(1, "copper-plate"), stock(2, "copper-plate"), stock(3, "iron-plate"),
            stock(4, "iron-plate"), stock(5, "iron-plate"), stock(6, "iron-gear-wheel"), disposal(7)],
        inserters: [
            arm(c(1), m(2)), arm(m(2), m(3)), arm(c(3), m(3)), arm(m(3), m(1)),
            arm(c(2), m(4)), arm(m(4), m(5)), arm(c(4), m(5)), arm(m(5), m(1)),
            arm(c(5), m(1)), arm(c(6), m(1)), arm(m(1), c(7)),
        ],
    });
}

test.each<[string, () => Config | Promise<Config>, Generate?]>([
    ["foundries that feed an assembler", () => loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER)],
    ["circuits from a chest", () => loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END)],
    // the hands through a rocket silo of the lithium plate sample, whose recipe quality changes too, on one furnace
    ["lithium through a silo, the primary clock", siloConfig, primaryOnly],
    ["iron bacteria", bacteriaConfig],
    ["ore voider", () => loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED)],
    ["groups feeding the target", groupedConfig],
])("%s keeps generation results when all items are uncommon", async (_, load, generate = generateClockAlternatives) => {
    const normal = await load();
    const { proofLedgers: baseline_proof_ledgers, judgedHashes: baseline_hashes, ...baseline } = observations(normal, generate);
    const { proofLedgers: twin_proof_ledgers, judgedHashes: twin_hashes, ...twin } = observations(uncommonTwin(normal), generate);
    // the same rows are hashed; the twin's checks judge other items, so none of its hashes is one of the build's
    expect(twin_hashes.map(hash => hash === undefined)).toEqual(baseline_hashes.map(hash => hash === undefined));
    expect(twin_hashes.filter(hash => hash !== undefined && baseline_hashes.includes(hash))).toEqual([]);
    expect(baseline_proof_ledgers.every(ledger => ledger !== undefined && ledger.length > 0)).toBe(true);
    expect.soft(JSON.stringify(normalNames(twin_proof_ledgers)), "serialized proof ledgers").toBe(JSON.stringify(baseline_proof_ledgers));
    for (const field of Object.keys(baseline) as (keyof typeof baseline)[]) {
        expect.soft(normalNames(twin[field]), field).toEqual(baseline[field]);
    }
});

test("a target outside repeated regions prevents the cut for either item quality", () => {
    const normal = groupedConfig();
    const cut = (config: Config) => {
        const orbit = firstOrbitOf(buildRegionsOf(config));
        expect(orbit).not.toBeNull();
        return cutRegionConfig(config, orbit!, 0);
    };
    const baseline = cut(normal);
    expect(baseline).toEqual({ kind: "not_cut", reason: "target_outside_regions", detail: "machine:1" });
    expect(cut(uncommonTwin(normal))).toEqual(baseline);
});
