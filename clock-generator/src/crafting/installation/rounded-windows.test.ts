import { beforeAll, describe, expect, it } from "vitest";
import type { FactorioBlueprint } from "../../blueprints/blueprint";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { ConfigSchema, type Config } from "../../config/schema";
import { itemRef } from "../../data/item-ref";
import { Duration, OpenRange } from "../../data-types";
import { fraction } from "../../data-types/fraction";
import { Entity, EntityId, type EntityRegistry } from "../../entities";
import { ratioOf } from "../../entities/traits/ratio";
import { CircuitReplay } from "../clock/circuit-replay";
import { TargetProductionRate } from "../generate/target-production-rate";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { EntityTransferCountMap } from "../sequence/cycle/swing-counts";
import { InventoryTransferHistory } from "../sequence/inventory-transfer-history";
import { createSignalPerInserterBlueprint } from "./blueprint";
import { windowsRoundedTo } from "./rounded-windows";

type Window = { start: number; end: number };

/** The ticks the blueprint of the rounded clock counts */
const WHOLE_TICKS = 76;
const arm = EntityId.forInserter(1);
const other_arm = EntityId.forInserter(5);
const drill = EntityId.forDrill(1);

let config: Config;
let registry: EntityRegistry;
beforeAll(async () => {
    config = ConfigSchema.parse({
        ...await loadConfigFromFile(config_paths.ROCKET_FUEL_60),
        chests: [{ id: 1, type: "car" }],
        drills: { configs: [{
            id: 1, type: "big-mining-drill", mined_item_name: itemRef("iron-ore"),
            speed_bonus: 0, productivity: 0, target: { type: "chest", id: 1 },
        }] },
    });
    registry = createEntityRegistryFromConfig(config);
});

/** The export of a clock of 76.769292 ticks, which has no subtick clock */
function exported(windows: [EntityId, Window[]][]) {
    const ticks = fraction(76_769_292).divide(1_000_000);
    const total_duration = Duration.ofTicks(ticks.toDecimal(), ratioOf(ticks));
    const entity_transfer_map = EntityTransferCountMap.fromEntries([arm, other_arm].map(id => {
        const entity = registry.getEntityByIdOrThrow(id);
        if (!Entity.isInserter(entity)) throw new Error("Expected a planned inserter");
        return [id, { entity, item_transfers: [], total_transfer_count: fraction(1), items_per_count: 1 }];
    }));
    const history = new InventoryTransferHistory(new Map(windows.map(([id, ranges]) => [id, ranges.map(({ start, end }) => ({
        item_name: itemRef(EntityId.isDrill(id) ? "iron-ore" : "bioflux"), amount: 1, tick_range: OpenRange.from(start, end) }))])));
    return createSignalPerInserterBlueprint(config.setpoint.item, {
        total_duration, total_duration_ticks: ticks, entity_transfer_map, production_rate: TargetProductionRate.fromConfig(config.setpoint),
        fractional_swings_enabled: false, terminal_swing_count_overridden: false,
    }, total_duration, 1, history, registry);
}

function deciderOf(blueprint: FactorioBlueprint, id: EntityId) {
    const decider = blueprint.entities.find(entity => entity.tags?.clock_generator[EntityId.isDrill(id) ? "drills" : "inserters"]?.includes(id.number));
    if (!decider) throw new Error(`Expected a decider for ${id}`);
    return decider;
}

const conditionsOf = (blueprint: FactorioBlueprint, id: EntityId) => deciderOf(blueprint, id).control_behavior!.decider_conditions!.conditions!
    .map(({ comparator, constant }) => [comparator, constant]);

/** The ticks 0 to 75 of the count on which the exported circuit enables the entity, over the third repeat: a decider shows a count 2 ticks later */
function exportedTicks(blueprint: FactorioBlueprint, id: EntityId): number[] {
    const { entity_number } = deciderOf(blueprint, id);
    const replay = new CircuitReplay(blueprint);
    const ticks: number[] = [];
    for (let step = 0; step < 3 * WHOLE_TICKS; step++) {
        replay.step();
        if (step >= 2 * WHOLE_TICKS && replay.output(entity_number).size > 0) ticks.push((step - 2 + WHOLE_TICKS) % WHOLE_TICKS);
    }
    return ticks.sort((a, b) => a - b);
}

const ticksOf = (windows: Window[]) => Array.from({ length: WHOLE_TICKS }, (_, tick) => tick).filter(tick => windows.some(({ start, end }) => start <= tick && tick <= end));
const roundedOf = (windows: Window[]) => windowsRoundedTo({ [arm.id]: windows }, WHOLE_TICKS)[arm.id];

it("starts a window from 6 ticks before the end of a clock of 76.769292 ticks at tick 71", () => {
    expect(roundedOf([{ start: 70.769292, end: 76.769292 }])).toEqual([{ start: 71, end: 75 }]);
});

describe("the rounded windows enable the ticks that the blueprint does", () => {
    it.each<[string, Window[], number[]]>([
        ["the last 6 ticks", [{ start: 70.769292, end: 76.769292 }], [71, 72, 73, 74, 75]],
        ["a start of 0.5", [{ start: 0.5, end: 4.25 }], [1, 2, 3, 4]],
        ["an end of x.99999", [{ start: 10, end: 13.99999 }], [10, 11, 12, 13]],
        ["a start and an end of x.99999", [{ start: 9.99999, end: 13.99999 }], [10, 11, 12, 13]],
        ["bounds within the tolerance of a whole tick", [{ start: 5.0000000001, end: 7.9999999999 }], [5, 6, 7, 8]],
        ["one whole tick inside", [{ start: 20.3, end: 21.6 }], [21]],
        ["no whole tick inside", [{ start: 20.3, end: 20.6 }, { start: 30, end: 31 }], [30, 31]],
        ["an end after the last tick", [{ start: 73, end: 79 }], [73, 74, 75]],
        ["a fractional end after the last tick", [{ start: 73.2, end: 78.4 }], [74, 75]],
        ["a start after the last tick", [{ start: 2, end: 3 }, { start: 76, end: 78 }], [2, 3]],
        ["a fractional start after the last tick", [{ start: 2, end: 3 }, { start: 75.2, end: 76.7 }], [2, 3]],
        ["two windows that meet once rounded", [{ start: 0, end: 4.5 }, { start: 4.6, end: 8 }], [0, 1, 2, 3, 4, 5, 6, 7, 8]],
        ["the last ticks and the first", [{ start: 74.269292, end: 76.769292 }, { start: 0, end: 1.5 }], [0, 1, 75]],
    ])("%s", (_, windows, enabled) => {
        const { blueprint, schedule } = exported([[arm, windows]]);
        expect(schedule.counted_ticks).toBe(WHOLE_TICKS);
        expect(exportedTicks(blueprint, arm)).toEqual(enabled);
        expect(ticksOf(roundedOf(windows))).toEqual(enabled);
    });
});

it("keeps every whole window exactly as it is", () => {
    const windows = [{ start: 0, end: 0 }, { start: 0, end: 75 }, { start: 1, end: 13 }, { start: 40, end: 40 }, { start: 74, end: 75 }, { start: 75, end: 75 }];
    for (const window of windows) expect(roundedOf([window])).toStrictEqual([window]);
    expect(roundedOf(windows)).toStrictEqual(windows);
});

describe("the export of an inserter and a drill that lose all their windows", () => {
    it.each<[string, Window, [string, number][], string]>([
        // the clock counts 1 to 76, so it never comes to 77
        ["after the last tick", { start: 76, end: 76.7 }, [["=", 77]], ": open 77"],
        ["with no whole tick inside", { start: 20.3, end: 20.6 }, [], ""],
    ])("has a combinator for each, which never enables them: %s", (_, window, conditions, open) => {
        const { blueprint, schedule } = exported([[arm, [window]], [other_arm, [{ start: 2, end: 9 }]], [drill, [window]]]);
        for (const id of [arm, drill]) {
            const decider = deciderOf(blueprint, id);
            expect(decider.name).toBe("decider-combinator");
            expect(conditionsOf(blueprint, id)).toEqual(conditions);
            expect(decider.control_behavior!.decider_conditions).not.toHaveProperty("else_outputs");
            expect(decider.player_description).toContain(open);
            // it reads the clock on a wire of its own, and it puts nothing out on any tick
            expect(blueprint.wires.some(([from, , to]) => from === decider.entity_number || to === decider.entity_number)).toBe(true);
            expect(exportedTicks(blueprint, id)).toEqual([]);
        }
        // the inserter's wire comes from that combinator
        expect(schedule.inserter_combinators).toContainEqual({ entity_number: deciderOf(blueprint, arm).entity_number, inserter_ids: [arm.number] });
        expect(exportedTicks(blueprint, other_arm)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
        expect(windowsRoundedTo({ [arm.id]: [window], [drill.id]: [window] }, WHOLE_TICKS)).toEqual({ [arm.id]: [], [drill.id]: [] });
    });
});
