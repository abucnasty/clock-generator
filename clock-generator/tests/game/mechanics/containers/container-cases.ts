import { ItemSet, itemRef as fixtureItem, type ItemRef } from '../../../../src/data/item-ref';
import { strict as assert } from "node:assert";
import path from "node:path";
import type { Config } from "../../../../src/config";
import type { FactorioBlueprintFile } from "../../../../src/blueprints/blueprint";
import { encodeBlueprintFile } from "../../../../src/blueprints/serde";
import { askCorePart, type PartHand, type PartStep } from "../../../core/core-part";
import { readCommittedJson } from "../../../committed-data.cjs";

/**
 * Containers as chests in the game against the simulator, inserter by inserter: the hands each inserter carried, what
 * it holds at the end, and the container's slots or the silo's rocket inventory and input slots. No clock: every
 * inserter is enabled. The silo never crafts: its sinks lack rocket fuel, or its recipe is of another quality than the
 * items brought, and its source holds no rocket fuel.
 */
interface ContainerMechanicCase {
    name: string;
    ticks: number;
    entities: Record<string, unknown>[];
    config: Record<string, unknown>;
    probe: Record<string, unknown>;
    /** Ticks before the recording: 1 unless an empty chest would be left out of the export (the sidecar exports a chest with items) */
    warmup_ticks?: number;
}

const supply = (id: number, item: string) => ({type: "infinity-chest", id, item_filter: [{item_name: fixtureItem(item), request_count: 100}]});
const disposal = (id: number) => ({type: "infinity-chest", id, item_filter: [], remove_unfiltered_items: true});
const chestEntity = (x: number, y: number, item?: string) => ({name: "infinity-chest", position: {x, y}, infinity_settings: item
    ? {remove_unfiltered_items: true, filters: [{name: item, count: 100, mode: "exactly", index: 1}]} : {remove_unfiltered_items: true, filters: []}});
const inserterEntity = (x: number, y: number, direction: number, filter?: string) => ({name: "stack-inserter", position: {x, y}, direction,
    quality: "legendary", ...(filter ? {use_filters: true, filters: [{index: 1, name: filter}]} : {})});
/** A machine for the config to have; it is not built and nothing feeds it */
const idle = {setpoint: {item: fixtureItem('iron-gear-wheel'), items_per_second: 1, copies: 1},
    machines: [{id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0}], belts: []};

/** Inserters into a silo stand on its north edge (the silo spans -4 to 5), their supplies north of them */
function siloSink(name: string, items: string[], recipe_quality?: string): ContainerMechanicCase {
    const xs = [-2.5, -0.5, 1.5, 3.5];
    return {
        name, ticks: 900,
        entities: [{name: "rocket-silo", position: {x: 0.5, y: 0.5}, ...(recipe_quality ? {recipe_quality} : {})},
            ...items.flatMap((item, index) => [chestEntity(xs[index], -5.5, item), inserterEntity(xs[index], -4.5, 0)])],
        config: {...idle, chests: [{type: "rocket-silo", id: 1, ...(recipe_quality ? {recipe_quality} : {})}, ...items.map((item, index) => supply(10 + index, item))],
            inserters: items.map((item, index) => ({id: index + 1, source: {type: "chest", id: 10 + index}, sink: {type: "chest", id: 1}, stack_size: 16}))},
        probe: {},
    };
}

/**
 * A big mining drill with 4 legendary speed modules 3 on iron ore, facing east (direction 4) and dropping into
 * `container`, which an unfiltered stack inserter at `taker_x` east of it empties into a disposal chest (the recorder
 * records a build only with an inserter or a machine)
 */
function drillInto(name: string, container: Record<string, unknown>, chest: Record<string, unknown>, taker_x: number): ContainerMechanicCase {
    const modules = [{id: {name: "speed-module-3", quality: "legendary"}, items: {in_inventory: [0, 1, 2, 3].map(stack => ({inventory: 2, stack}))}}];
    return {
        name, ticks: 400,
        entities: [{name: "big-mining-drill", position: {x: 0.5, y: 0.5}, direction: 4, items: modules}, container,
            inserterEntity(taker_x, 0.5, 12), chestEntity(taker_x + 1, 0.5)],
        // the harness save's research: mining productivity 3 at level 8000 is 7,999 levels, +79,990%
        config: {...idle, drills: {configs: [{id: 1, type: "big-mining-drill", mined_item_name: fixtureItem('iron-ore'),
            speed_bonus: 5, productivity: 79990, target: {type: "chest", id: 1}}]},
            chests: [chest, disposal(10)],
            inserters: [{id: 1, source: {type: "chest", id: 1}, sink: {type: "chest", id: 10}, stack_size: 16}]},
        probe: {fill_ticks: 30},
    };
}

/** An infinity chest of `items`, in that filter order, north of a stack inserter into an assembling machine 3 of advanced circuits */
function infinitySource(name: string, items: string[]): ContainerMechanicCase {
    return {
        name, ticks: 150,
        entities: [{name: "infinity-chest", position: {x: 0.5, y: -2.5}, infinity_settings: {remove_unfiltered_items: false,
            filters: items.map((item, index) => ({name: item, count: 100, mode: "exactly", index: index + 1}))}},
        inserterEntity(0.5, -1.5, 0), {name: "assembling-machine-3", position: {x: 0.5, y: 0.5}, recipe: "advanced-circuit"}],
        config: {setpoint: {item: fixtureItem('advanced-circuit'), items_per_second: 1, copies: 1}, belts: [],
            machines: [{id: 1, recipe: { name: "advanced-circuit", quality: 'normal' as const }, crafting_speed: 1.25, productivity: 0}],
            chests: [{type: "infinity-chest", id: 10, item_filter: items.map(name => ({item_name: fixtureItem(name), request_count: 100}))}],
            inserters: [{id: 1, source: {type: "chest", id: 10}, sink: {type: "machine", id: 1}, stack_size: 16}]},
        probe: {infinity: true},
    };
}

export function containerMechanicCases(): ContainerMechanicCase[] {
    const silo_contents = {rocket: [["iron-plate", 100], ["copper-plate", 40], ["iron-gear-wheel", 20]], input: [["processing-unit", 10], ["low-density-structure", 10]]} as const;
    const car_contents = [[1, "iron-plate", 40], [2, "copper-plate", 100], [5, "iron-gear-wheel", 30], [9, "iron-plate", 100]] as const;
    // the game blocks a slot with a no-item or deconstruction planner filter; the config marks it blocked
    const blocked_markers = Array.from({length: 39}, (_, index) => ({index: index + 2, name: index % 2 ? "no-item" : "deconstruction-planner"}));
    return [
        // the ingredients stop at the insertion limit, a whole hand in; iron plates fill the rocket to its lift weight
        siloSink("silo-sink-normal", ["processing-unit", "low-density-structure", "iron-plate"]),
        // a recipe of another quality: the normal ingredients go into the rocket inventory with the plates
        siloSink("silo-sink-rare", ["processing-unit", "low-density-structure", "rocket-fuel", "iron-plate"], "rare"),
        {
            // an inserter takes from the rocket inventory, the last slot first; one filtered to processing units takes none
            name: "silo-source", ticks: 400,
            entities: [{name: "rocket-silo", position: {x: 0.5, y: 0.5}}, chestEntity(-0.5, -5.5), inserterEntity(-0.5, -4.5, 8),
                chestEntity(1.5, -5.5), inserterEntity(1.5, -4.5, 8, "processing-unit")],
            config: {...idle, chests: [{type: "rocket-silo", id: 1, contents: [...silo_contents.rocket, ...silo_contents.input].map(([item, count]) => ({item: fixtureItem(item), count}))},
                disposal(10), disposal(11)],
                inserters: [{id: 1, source: {type: "chest", id: 1}, sink: {type: "chest", id: 10}, stack_size: 16},
                    {id: 2, source: {type: "chest", id: 1}, sink: {type: "chest", id: 11}, stack_size: 16, filters: [fixtureItem('processing-unit')]}]},
            probe: {silo: silo_contents},
        },
        {
            // a wagon at the end of the line, five slots filtered to copper: two feeders fill it to the last slot
            name: "wagon-sink", ticks: 3000,
            entities: [...Array.from({length: 9}, (_, index) => ({name: "straight-rail", position: {x: 1, y: -7 + 2 * index}, direction: 0})),
                {name: "cargo-wagon", position: {x: 1, y: 0.5}, orientation: 0,
                    inventory: {filters: [1, 2, 3, 4, 5].map(index => ({index, name: "copper-plate"}))}},
                chestEntity(-1.5, 0.5, "iron-plate"), inserterEntity(-0.5, 0.5, 12), chestEntity(-1.5, 1.5, "copper-plate"), inserterEntity(-0.5, 1.5, 12)],
            config: {...idle, chests: [{type: "cargo-wagon", id: 1, slot_filters: [1, 2, 3, 4, 5].map(slot => ({slot, item: fixtureItem('copper-plate')}))},
                supply(10, "iron-plate"), supply(11, "copper-plate")],
                inserters: [{id: 1, source: {type: "chest", id: 10}, sink: {type: "chest", id: 1}, stack_size: 16},
                    {id: 2, source: {type: "chest", id: 11}, sink: {type: "chest", id: 1}, stack_size: 16}]},
            probe: {},
        },
        // a big mining drill drops iron ore into a chest of each kind, as the car build has it (the drill faces
        // east; the car stands 4.168 east and 0.508 south of the drill's centre, at orientation 0.25). The harness puts
        // the ore under the drill (the config's `mined_item_name`). At the harness's research the drill mines about 617
        // ore a tick, so each container fills within ticks and the drill then waits for room.
        drillInto("drill-into-car", {name: "car", position: {x: 4.668, y: 1.008}, orientation: 0.25}, {type: "car", id: 1}, 6.5),
        // free slots only: the five slots filtered to copper plates stay empty
        drillInto("drill-into-filtered-car", {name: "car", position: {x: 4.668, y: 1.008}, orientation: 0.25,
            trunk_inventory: {filters: [1, 2, 3, 4, 5].map(index => ({index, name: "copper-plate"}))}},
        {type: "car", id: 1, slot_filters: [1, 2, 3, 4, 5].map(slot => ({slot, item: fixtureItem('copper-plate')}))}, 6.5),
        // a steel chest of 48 slots, the config's buffer chest of iron ore; an empty chest is not exported, so its
        // recording starts once the drill has filled it, and its first ticks are not followed
        {...drillInto("drill-into-chest", {name: "steel-chest", position: {x: 3.5, y: 0.5}},
            {type: "buffer-chest", id: 1, storage_size: 48, item_filter: fixtureItem('iron-ore')}, 4.5), warmup_ticks: 60, probe: {}},
        // a rocket silo east of the drill: what the drill gives it, by weight into the rocket inventory if anything
        drillInto("drill-into-silo", {name: "rocket-silo", position: {x: 7.5, y: 0.5}}, {type: "rocket-silo", id: 1}, 12.5),
        {
            name: "wagon-blocked-slots", ticks: 500,
            entities: [...Array.from({length: 9}, (_, index) => ({name: "straight-rail", position: {x: 1, y: -7 + 2 * index}, direction: 0})),
                {name: "cargo-wagon", position: {x: 1, y: 0.5}, orientation: 0,
                    inventory: {filters: blocked_markers}},
                chestEntity(-1.5, 0.5, "iron-plate"), inserterEntity(-0.5, 0.5, 12)],
            config: {...idle, chests: [{type: "cargo-wagon", id: 1, slot_filters: blocked_markers.map(({index}) => ({slot: index, blocked: true as const}))}, supply(10, "iron-plate")],
                inserters: [{id: 1, source: {type: "chest", id: 10}, sink: {type: "chest", id: 1}, stack_size: 16}]},
            probe: {sidecar: true},
        },
        // an infinity chest of four items feeding an advanced circuit machine (ingredients electronic circuit, plastic, cable):
        // the hand takes the item of the chest's last slot the machine takes, its slots in the game's inventory order whatever
        // the filters say (plastic, cable, electronic circuit, processing unit), so electronic circuits, cable, then plastic;
        // filled in turn, the machine takes no more before its first craft ends (the run stops before it)
        infinitySource("infinity-source", ["electronic-circuit", "copper-cable", "plastic-bar", "processing-unit"]),
        infinitySource("infinity-source-reversed", ["processing-unit", "plastic-bar", "copper-cable", "electronic-circuit"]),
        {
            // a car of mixed items emptied by an unfiltered inserter: the last slot's item first, a hand across stacks
            name: "car-source", ticks: 400,
            entities: [{name: "car", position: {x: 0, y: 0.5}, orientation: 0}, inserterEntity(1.5, 0.5, 12), chestEntity(2.5, 0.5)],
            config: {...idle, chests: [{type: "car", id: 1, contents: car_contents.map(([slot, item, count]) => ({slot, item: fixtureItem(item), count}))}, disposal(10)],
                inserters: [{id: 1, source: {type: "chest", id: 1}, sink: {type: "chest", id: 10}, stack_size: 16}]},
            probe: {car: car_contents},
        },
    ];
}

/**
 * The blueprint, its inserters (listed in config id order) built last: by default in descending config id, so the game
 * serves inserter 1 first among inserters that act in one tick, as the simulator does (the game updates the last built
 * first); `ascending` builds them the other way, the build order variant of the rule checks.
 */
export function containerMechanicBlueprint(variant: ContainerMechanicCase, order: "descending" | "ascending" = "descending"): string {
    const inserters = variant.entities.filter(entity => entity.name === "stack-inserter");
    const others = variant.entities.filter(entity => entity.name !== "stack-inserter");
    const entities = [...others, ...(order === "descending" ? [...inserters].reverse() : inserters)];
    return encodeBlueprintFile({blueprint: {item: "blueprint", label: `Containers ${variant.name}`, version: 562949955649536,
        entities: entities.map((entity, index) => ({entity_number: index + 1, ...entity}))}} as unknown as FactorioBlueprintFile);
}

/** The hand each time it was at its fullest, before items left it */
export function handsOf(changes: string[]): string[] {
    const count = (hand: string) => hand === "" ? 0 : Number(hand.split(":")[1]);
    const hands: string[] = [];
    let previous = "";
    for (const hand of changes) {
        if (previous !== "" && count(hand) < count(previous)) hands.push(previous);
        previous = hand;
    }
    return hands;
}

export interface Observed {hands: string[][]; held: string[]; slots?: string[]; rocket?: Record<string, number>; input?: Record<string, number>;
    /** What a drill-fed container holds of its items in all at the end of each of the first ticks */
    fill?: number[]; chest?: Record<string, number>}

/** Every measured input for a historical expectation, including both observed build-order variants. */
export function containerProbeInput(variant: ContainerMechanicCase, config: Config) {
    return {name: variant.name, raw_config: variant.config, config, entities: variant.entities,
        blueprints: {ascending: containerMechanicBlueprint(variant, "ascending"), descending: containerMechanicBlueprint(variant, "descending")},
        probe: variant.probe, seed: [], warmup_ticks: variant.warmup_ticks ?? 1, settle_ticks: 0,
        recording_ticks: variant.ticks + 60, ticks: variant.ticks, fill_ticks: Number(variant.probe.fill_ticks ?? 0)};
}

const historical_names = new Set(["silo-sink-normal", "silo-source"]);
export const usesHistoricalSilo = (name: string) => historical_names.has(name);

/** Source 35a53566's fixed comparison: for the two silo configurations beyond native support, and for the drill into a silo, which runs again. */
export function historicalSilo(input: ReturnType<typeof containerProbeInput>): Observed {
    const source = readCommittedJson<{source: string; cases: Record<string, {input: unknown; observed: Observed} | undefined>}>(path.join(__dirname, "historical-silo-observations.json.zst"));
    assert.equal(source.source, "35a53566ed59862627622ba24fae5f9d9e3e568c");
    const fixed = source.cases[input.name];
    assert.ok(fixed, `No historical silo observation for ${input.name}`);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(input)), fixed.input);
    return fixed.observed;
}

/** The input, hands and stock of a supported build in the native probe's machines/inserters/drills order. */
export function simulateContainerMechanic(config: Config, ticks: number, fill_ticks = 0): Observed {
    const ids = config.inserters.map((ins, i) => ins.id ?? i + 1).sort((a, b) => a - b).map(id => `inserter:${id}`);
    const drill = config.drills?.configs[0];
    const steps: PartStep[] = [];
    const reads = Array.from({length: ticks}, (_, i) => {
        steps.push({probe_tick: {tick: i + 1, drills: true}});
        const hands = ids.map(inserter => steps.push({hand: {inserter}}) - 1);
        const fill = drill?.target.type === "chest" && i < fill_ticks ?
            steps.push({container: {container: `chest:${drill.target.id}`, item: drill.mined_item_name}}) - 1 : undefined;
        return {hands, fill};
    });
    const chests = config.chests ?? [];
    const slots = chests.find(c => c.type === "car" || c.type === "tank" || c.type === "cargo-wagon");
    const buffer = chests.find(c => c.type === "buffer-chest");
    const silo = chests.find(c => c.type === "rocket-silo");
    const slot_read = slots ? steps.push({slots: {container: `chest:${slots.id}`}}) - 1 : undefined;
    const buffer_read = buffer ? steps.push({container: {container: `chest:${buffer.id}`, item: buffer.item_filter}}) - 1 : undefined;
    // The supported weight-only silo has no recipe input inventory. Read every item its supplies and its drills can deliver.
    const supplied = new ItemSet([...chests.flatMap(c => c.type === "infinity-chest" ? c.item_filter.map(i => i.item_name) : []),
        ...(config.drills?.configs ?? []).map(d => d.mined_item_name)]);
    const rocket_reads = silo ? [...supplied].map(item => ({item, read: steps.push({container: {container: `chest:${silo.id}`, item}}) - 1})) : undefined;
    const {answers} = askCorePart(config, steps);
    const changes = ids.map(() => [] as string[]), held = ids.map(() => ""), fill: number[] = [];
    for (const row of reads) {
        row.hands.forEach((at, i) => {
            const hand = answers[at] as PartHand;
            const now = hand.item === null ? "" : `${hand.item.name}:${hand.quantity}`;
            if (held[i] !== now) changes[i].push(now);
            held[i] = now;
        });
        if (row.fill !== undefined) fill.push(answers[row.fill] as number);
    }
    return {hands: changes.map(handsOf), held, ...(fill_ticks > 0 && {fill}),
        ...(buffer && buffer_read !== undefined && {chest: answers[buffer_read] ? {[buffer.item_filter.name]: answers[buffer_read] as number} : {}}),
        ...(slot_read !== undefined && {slots: (answers[slot_read] as [ItemRef | null, number][]).map(([item, count]) => item === null ? "" : `${item.name}:${count}`)}),
        ...(rocket_reads && {rocket: Object.fromEntries(rocket_reads.filter(({read}) => Number(answers[read]) > 0).map(({item, read}) => [item.name, answers[read] as number])), input: {}})};
}
