/**
 * Marks of what the user stated (or answered in a paste) for one assembly run, recorded from the decisions the import
 * makes as it builds the rows, plus the calculated value of each override from that same single read.
 *
 * Every assembly run creates and returns its own fresh `AssemblyMarks`, so retries (rejected flow solves, second try
 * without refused belt drills, discovery or product cuts, section retries) discard earlier marks automatically.
 */
import type { BeltConfig, ChestConfig, MachineConfiguration, MiningDrillConfig } from "../config";
import { laneStack } from "../config/research-values";
import type { FactorioData } from "../data/factorio-data-types";
import { isItemRef, sameItem } from "../data/item-ref";
import { own } from "./assemble-data";
import { calculatedFlowDirectionOf, calculatedPickupLaneEndOf, resolvedLaneSharingOf } from "./belt-overrides";
import type { BuildEntity } from "./build-entity";
import { burnerFuelsOf } from "./burner-fuels";
import type { DrillBelts } from "./drill-belts";
import { laneSettledEmpty, type BuildFlows } from "./flows-helpers";
import type { BuildGeometry, PlaceOnPath } from "./geometry-paths";
import type { BeltId, BuildIds, ChestId, InserterId } from "./ids";
import { machineBurnsFuel } from "./machine-overrides";
import { OUTPUT_END_DEFAULT, type ImportBuild, type ImportInputs, type ImportNote } from "./outcome";
import type { SingleItemFeeders } from "./single-item-lanes";
import type { SpeedRow } from "./speeds";

/** Whether a stated value was used by the read, dropped as unused, or waits for an open question. */
export type StatedValueState = "used" | "unused" | "waiting";

/**
 * The calculated value behind a stated override from the same single read.
 * - `{ kind: "calculated", value }`: the value this read would give when only this statement is taken away and all
 *   others stand. `value: null` means the import states nothing here (for example an omitted `enable_control`,
 *   `supply_rate`, `export_rate`, `sharing`, `flow_direction`, `front_end_supply` or `energy_consumption_bonus`).
 * - `{ kind: "none" }`: no calculated value is known (values that come from flows such as lane `item`, `ore` and
 *   `fuel`, container `contents`, circuit answers, answers to a blocking question, or unused statements).
 */
export type CalculatedValue<T = unknown> = { kind: "calculated"; value: T | null } | { kind: "none" };

export const NO_CALCULATED: CalculatedValue<never> = { kind: "none" };
export const calculatedOf = <T>(value: T | null): CalculatedValue<T> => ({ kind: "calculated", value });

/** One recorded decision for a stated value or override. */
export interface StatedMark<T = unknown> {
    state: StatedValueState;
    calculated: CalculatedValue<T>;
}

/** What `inserterRow` recorded for an inserter's `front_end_supply` decision. */
export interface FrontEndMark {
    front_straight_end: boolean;
    calculated: "kept_fed" | null;
}

/** Marks recorded during one `assemble(...)` run, keyed by entity number or `<first_line>:<lane>`. */
export interface AssemblyMarks {
    /** Keyed by `${entity_number}:${field}` */
    entity: ReadonlyMap<string, StatedMark>;
    /** Keyed by `first_line`, for `flow_direction` */
    belt: ReadonlyMap<number, StatedMark>;
    /** Keyed by `${first_line}:${lane}:${field}` */
    lane: ReadonlyMap<string, StatedMark>;
    /** Belt lines active in this view (have a belt row, held-back row, arm, cut lane, drill belt, walked lane, or used stated lane). */
    active_lines: ReadonlySet<number>;
    /** Unpaired output underground entrances walked in this view. */
    unpaired_entrances: ReadonlySet<number>;
    /** Paste lane-answer keys (`${first}:${lane}:${field}`) accepted on rows (or asked sharing on a rowless line) in this view. */
    paste_lane_answers: ReadonlySet<string>;
}

export interface CollectMarksInputs {
    ids: BuildIds;
    kept_inserters: readonly InserterId[];
    kept_chests: readonly ChestId[];
    held_inserters: ReadonlySet<number>;
    waiting_drills: ReadonlySet<number>;
    held_belt_ids: readonly Pick<BeltId, "id" | "lines" | "first_line" | "lane_lines">[];
    listed: {
        machines: readonly MachineConfiguration[];
        drills: readonly MiningDrillConfig[];
        belts: readonly BeltConfig[];
        chests: readonly ChestConfig[];
    };
    held_back: ImportBuild["layout"]["held_back"];
    researched_machine_prod: ReadonlyMap<number, number>;
    researched_drill_prod: ReadonlyMap<number, number>;
    researched_silo_prod: ReadonlyMap<number, number>;
    auto_remove_cargo: ReadonlyMap<number, boolean>;
    front_end_marks: ReadonlyMap<number, FrontEndMark>;
    speed_of: ReadonlyMap<number, SpeedRow>;
    entity_of: ReadonlyMap<number, BuildEntity>;
    ends_of: ReadonlyMap<number, unknown>;
    drill_belts: DrillBelts;
    flows: BuildFlows & { used_stated_lanes: ReadonlySet<string> };
    geometry: BuildGeometry;
    paths: ReadonlyMap<number, PlaceOnPath>;
    copies: number;
    arm_lines: readonly number[];
    asks_sharing_lines: ReadonlySet<number>;
    asksRate: (first: number, lane: number) => boolean;
    by_products: ReadonlySet<string>;
    singleItemFeeders: SingleItemFeeders;
    walked_stacks: ReadonlySet<string>;
    walked_items: ReadonlySet<string>;
    unpaired_entrances: readonly number[];
    notes: readonly ImportNote[];
    cut_lane_lines: ReadonlySet<number>;
    inputs: ImportInputs;
    data: FactorioData;
}

const isSlotContainer = (chest_type: string): boolean =>
    chest_type === "car" || chest_type === "tank" || chest_type === "cargo-wagon";

/** Extracts researched productivities from `applyResearch`'s output before stated overrides overwrite them. */
export function researchedProductivitiesOf(
    researched: { machines: readonly MachineConfiguration[]; drills?: { configs: readonly MiningDrillConfig[] }; chests?: readonly ChestConfig[] },
    ids: Pick<BuildIds, "machines" | "drills">,
    kept_chests: readonly ChestId[],
): { machines: Map<number, number>; drills: Map<number, number>; silos: Map<number, number> } {
    return {
        machines: new Map(ids.machines.map((m, i) => [m.entity_number, researched.machines[i].productivity])),
        drills: new Map(ids.drills.map((d, i) => [d.entity_number, researched.drills?.configs[i]?.productivity ?? 0])),
        silos: new Map(kept_chests.flatMap((c, i) => {
            const chest = researched.chests?.[i];
            return c.chest_type === "rocket-silo" && chest?.type === "rocket-silo" ? [[c.entity_number, chest.productivity ?? 0] as const] : [];
        })),
    };
}

/** Collects every stated-value mark and calculated override value from the decisions made in one `assemble(...)` run. */
export function collectAssemblyMarks(ctx: CollectMarksInputs): AssemblyMarks {
    const {
        ids, kept_inserters, kept_chests, held_inserters, waiting_drills, held_belt_ids, listed, held_back,
        researched_machine_prod, researched_drill_prod, researched_silo_prod, auto_remove_cargo, front_end_marks,
        speed_of, entity_of, ends_of, drill_belts, flows, geometry, paths, copies, arm_lines, asks_sharing_lines,
        asksRate, by_products, singleItemFeeders, walked_stacks, walked_items, unpaired_entrances, notes,
        cut_lane_lines, inputs, data,
    } = ctx;

    const entity = new Map<string, StatedMark>();
    const belt = new Map<number, StatedMark>();
    const lane = new Map<string, StatedMark>();
    const paste_lane_answers = new Set<string>();
    const setEntity = (at: number, field: string, state: StatedValueState, calculated: CalculatedValue = NO_CALCULATED) => {
        entity.set(`${at}:${field}`, { state, calculated });
    };
    const setLane = (first: number, l: 1 | 2, field: string, state: StatedValueState, calculated: CalculatedValue = NO_CALCULATED) => {
        lane.set(`${first}:${l}:${field}`, { state, calculated });
    };

    const line_of = new Map(geometry.lines.map(l => [l.first, l]));
    const arm_line_set = new Set(arm_lines);
    const bonuses = inputs.research.bonuses;

    // ------------------------------------------------ machines
    for (const m of ids.machines) {
        const n = m.entity_number;
        const e = entity_of.get(n)!;
        const row = speed_of.get(n);
        const calc_speed = row?.crafting_speed?.toDecimal() ?? own(data.crafting_machine, e.prototype)?.crafting_speed ?? 1;
        setEntity(n, "crafting_speed", "used", calculatedOf(calc_speed));
        setEntity(n, "productivity", "used", calculatedOf(researched_machine_prod.get(n) ?? 0));
        if (machineBurnsFuel(data, e.prototype)) {
            setEntity(n, "energy_consumption_bonus", "used", calculatedOf(row?.energy_consumption_bonus?.toDecimal() ?? null));
        }
        if (burnerFuelsOf(data, e.prototype).length > 0) {
            setEntity(n, "fuel", "used", NO_CALCULATED);
        }
    }

    // ------------------------------------------------ drills
    const drillCalcSpeed = (n: number): number => speed_of.get(n)?.speed_bonus?.toDecimal() ?? 0;
    const drillCalcProd = (n: number): number =>
        researched_drill_prod.get(n) ?? Math.max(0, (speed_of.get(n)?.productivity.toDecimal() ?? 0) + bonuses.mining_drill_productivity_bonus);

    for (const d of ids.drills) {
        const n = d.entity_number;
        setEntity(n, "speed_bonus", "used", calculatedOf(drillCalcSpeed(n)));
        setEntity(n, "productivity", "used", calculatedOf(drillCalcProd(n)));
        setEntity(n, "enable_control", "used", calculatedOf(null));
    }
    for (const n of waiting_drills) {
        if (!entity.has(`${n}:speed_bonus`)) setEntity(n, "speed_bonus", "waiting", calculatedOf(drillCalcSpeed(n)));
        if (!entity.has(`${n}:productivity`)) setEntity(n, "productivity", "waiting", calculatedOf(drillCalcProd(n)));
        if (!entity.has(`${n}:enable_control`)) setEntity(n, "enable_control", "waiting", calculatedOf(null));
    }

    // Stated values that took a belt drill out count as used (and carry their calculated override value where applicable).
    const drill_cause_lines = new Set<number>();
    const drill_belt_causes = new Set<string>();
    for (const [drill_n, entry] of drill_belts) {
        if (!entity_of.has(drill_n) || !entry.stated_causes) continue;
        for (const cause of entry.stated_causes) {
            if (cause.on === "entity") {
                const calc = cause.field === "speed_bonus" ? calculatedOf(drillCalcSpeed(cause.at))
                    : cause.field === "productivity" ? calculatedOf(drillCalcProd(cause.at))
                        : calculatedOf(null);
                setEntity(cause.at, cause.field, "used", calc);
            } else if (cause.on === "belt") {
                drill_cause_lines.add(cause.at);
                drill_belt_causes.add(`belt:${cause.at}:${cause.field}`);
            } else {
                drill_cause_lines.add(cause.at);
                drill_belt_causes.add(`lane:${cause.at}:${cause.lane}:${cause.field}`);
            }
        }
    }

    // Drill ore: applied by flows (on a drill row, waiting, target-has-no-id, or belt-ore refusal from stated ore).
    const drill_row_by_entity = new Map(ids.drills.map((d, i) => [d.entity_number, listed.drills[i]]));
    const drill_flow_by_entity = new Map(flows.drills.map(d => [d.entity_number, d]));
    const left_out_flow_by_entity = new Map(flows.left_out_drills.map(d => [d.entity_number, d]));
    const left_out_id_by_entity = new Map(ids.left_out_drills.map(d => [d.entity_number, d]));
    for (const [key, answer] of Object.entries(inputs.answers)) {
        if (!key.startsWith("drill-ore:") || !isItemRef(answer)) continue;
        const n = Number(key.slice("drill-ore:".length));
        const row = drill_row_by_entity.get(n);
        if (row !== undefined) {
            if (sameItem(row.mined_item_name, answer)) setEntity(n, "ore", "used", NO_CALCULATED);
            continue;
        }
        const left_flow = left_out_flow_by_entity.get(n);
        if (left_flow !== undefined) {
            if (left_flow.reason === "belt-ore" && left_flow.stated_ore) setEntity(n, "ore", "used", NO_CALCULATED);
            continue;
        }
        const flow = drill_flow_by_entity.get(n);
        if (flow === undefined) continue;
        const left_id = left_out_id_by_entity.get(n);
        if (waiting_drills.has(n) || left_id?.reason === "target-has-no-id") {
            if (flow.ore === null || sameItem(flow.ore.item, answer)) setEntity(n, "ore", "used", NO_CALCULATED);
        }
    }

    // ------------------------------------------------ inserters
    for (const i of kept_inserters) {
        const n = i.entity_number;
        setEntity(n, "enable_control", "used", calculatedOf(null));
        const front = front_end_marks.get(n);
        if (front?.front_straight_end) setEntity(n, "front_end_supply", "used", calculatedOf(front.calculated));
    }
    for (const n of held_inserters) {
        setEntity(n, "enable_control", "waiting", calculatedOf(null));
        const front = front_end_marks.get(n);
        setEntity(n, "front_end_supply", "waiting", front?.front_straight_end ? calculatedOf(front.calculated) : NO_CALCULATED);
    }
    for (const [n, e] of entity_of) {
        if (e.kind === "inserter" && ends_of.has(n) && e.circuit_set?.filters !== undefined) {
            setEntity(n, "filters", "used", NO_CALCULATED);
        }
    }

    // ------------------------------------------------ chests, vehicles and rocket silos
    const unknown_feed = flows.unknown_feed_chests;
    kept_chests.forEach((c, index) => {
        const n = c.entity_number;
        const row = listed.chests[index];
        const stated = inputs.chest_overrides?.[n];
        if (c.chest_type === "rocket-silo") {
            const calc_speed = speed_of.get(n)?.crafting_speed?.toDecimal() ?? null;
            setEntity(n, "crafting_speed", "used", calculatedOf(calc_speed));
            setEntity(n, "productivity", "used", calculatedOf(researched_silo_prod.get(n) ?? 0));
            setEntity(n, "remove_cargo", "used", calculatedOf(auto_remove_cargo.get(n) ?? false));
        }
        if (stated?.contents !== undefined && unknown_feed?.has(n) !== true && row !== undefined) {
            const by_slot = isSlotContainer(c.chest_type);
            if ((by_slot || c.chest_type === "rocket-silo") && stated.contents.every(entry => ("slot" in entry) === by_slot)) {
                setEntity(n, "contents", "used", NO_CALCULATED);
            }
        }
    });

    // ------------------------------------------------ unpaired output underground entrances
    const unpaired_set = new Set(unpaired_entrances);
    for (const entrance of unpaired_set) {
        setEntity(entrance, "output_end", "used", calculatedOf(OUTPUT_END_DEFAULT));
    }

    // ------------------------------------------------ belts and lanes
    const active_lines = new Set<number>([...arm_lines, ...cut_lane_lines, ...drill_cause_lines]);
    for (const key of walked_stacks) active_lines.add(Number(key.split(":")[0]));
    for (const key of walked_items) active_lines.add(Number(key.split(":")[0]));
    for (const key of flows.used_stated_lanes) active_lines.add(Number(key.split(":")[0]));

    const splitter_lane_notes = new Set(
        notes.filter(n => n.code === "ids:splitter-or-loader-lane" && n.lane !== undefined).map(n => `${n.entity_number}:${n.lane}`),
    );
    const has_copy_offset = geometry.copy_offset.value !== null;

    const belt_entries = [
        ...ids.belts.map((belt_id, index) => ({ belt_id, row: listed.belts[index], held: false })),
        ...held_belt_ids.map((belt_id, index) => ({ belt_id, row: held_back.belts[index], held: true })),
    ];
    const row_lines = new Set<number>();
    for (const { belt_id, row, held } of belt_entries) {
        const first = belt_id.first_line;
        row_lines.add(first);
        active_lines.add(first);
        const lines = belt_id.lines.map(n => line_of.get(n)).filter((l): l is NonNullable<typeof l> => l !== undefined);
        const pickups = lines.flatMap(l => l.pickups);

        belt.set(first, { state: "used", calculated: calculatedOf(calculatedFlowDirectionOf(lines)) });

        if (belt_id.lane_lines === null) {
            // Splitter or loader row: lanes are merged, not by physical lane.
            const one = inputs.lane_values?.[`${first}:1`]?.stack_size;
            const two = inputs.lane_values?.[`${first}:2`]?.stack_size;
            if (one !== undefined && one === two) {
                const calc_stack = laneStack(bonuses);
                setLane(first, 1, "stack_size", "used", calculatedOf(calc_stack));
                setLane(first, 2, "stack_size", "used", calculatedOf(calc_stack));
            }
            for (const physical of [1, 2] as const) {
                const stated_item = inputs.lane_values?.[`${first}:${physical}`]?.item ?? inputs.answers[`lane-item:${first}:${physical}`];
                if (stated_item !== null && !isItemRef(stated_item)) continue;
                if (stated_item === null || row.lanes.some(l => sameItem(l.ingredient, stated_item)) || splitter_lane_notes.has(`${first}:${physical}`)) {
                    setLane(first, physical, "item", "used", NO_CALCULATED);
                }
            }
            continue;
        }

        for (let index = 0; index < row.lanes.length; index += 1) {
            const physical: 1 | 2 | undefined = belt_id.lane_lines[index];
            if (physical === undefined) continue;
            const lane_row = row.lanes[index];
            const lane_key = `${first}:${physical}`;
            const stated = inputs.lane_values?.[lane_key];
            const carries = lane_row.ingredient !== null;
            const settled_empty = stated?.item === null || laneSettledEmpty(flows, first, physical);
            const open_lane = held && !carries && !settled_empty;

            // item
            if (stated?.item !== undefined) {
                if (sameItem(lane_row.ingredient, stated.item) || (!carries && splitter_lane_notes.has(lane_key))) {
                    setLane(first, physical, "item", "used", NO_CALCULATED);
                } else if (open_lane) {
                    setLane(first, physical, "item", "waiting", NO_CALCULATED);
                }
            } else {
                const item_ans = inputs.answers[`lane-item:${lane_key}`];
                if (item_ans === null || isItemRef(item_ans)) {
                    if (sameItem(lane_row.ingredient, item_ans) || (!carries && splitter_lane_notes.has(lane_key))) {
                        setLane(first, physical, "item", "used", NO_CALCULATED);
                    } else if (open_lane) {
                        setLane(first, physical, "item", "waiting", NO_CALCULATED);
                    }
                }
            }

            // stack_size
            const single = lines.length > 0 && lines.every(l => singleItemFeeders(l.first, physical) !== null);
            const calc_stack = single ? 1 : laneStack(bonuses);
            setLane(first, physical, "stack_size", "used", calculatedOf(calc_stack));

            // supply_rate
            if (carries) {
                setLane(first, physical, "supply_rate", "used", calculatedOf(null));
                if (lane_row.supply_rate !== undefined) paste_lane_answers.add(`${lane_key}:supply_rate`);
            } else if (open_lane) {
                setLane(first, physical, "supply_rate", "waiting", NO_CALCULATED);
            }

            // export_rate & lane_end
            const is_by_product = lines.some(l => by_products.has(`${l.first}:${physical}`));
            const asked_rate = lines.some(l => asksRate(l.first, physical));
            const has_export = "consumption_per_second" in lane_row && lane_row.consumption_per_second !== undefined;
            if (carries) {
                setLane(first, physical, "export_rate", "used", asked_rate && !is_by_product ? NO_CALCULATED : calculatedOf(null));
                if (has_export) paste_lane_answers.add(`${lane_key}:export_rate`);
            } else if (open_lane) {
                setLane(first, physical, "export_rate", "waiting", NO_CALCULATED);
            }

            // lane_end: beaten when carrying export_rate is stated on this lane
            if (!(carries && stated?.export_rate !== undefined)) {
                const calc_end = is_by_product ? "infinite" : calculatedPickupLaneEndOf(pickups, paths, physical, asked_rate);
                setLane(first, physical, "lane_end", "used", calculatedOf(calc_end));
            }

            // sharing
            const asked_sharing = copies > 1 && lines.some(l => arm_line_set.has(l.first) && l.sharing[physical - 1].basis === "default");
            const calc_sharing = asked_sharing
                ? NO_CALCULATED
                : calculatedOf(resolvedLaneSharingOf(lines, physical, copies, has_copy_offset));
            setLane(first, physical, "sharing", "used", calc_sharing);
            if (lane_row.sharing !== undefined) paste_lane_answers.add(`${lane_key}:sharing`);
        }
    }

    // Rowless lines: walked stack sizes, downstream-propagated stated lane items, empty rowless lines, asked sharing, and drill causes.
    for (const key of walked_stacks) {
        const [first, l] = key.split(":").map(Number) as [number, 1 | 2];
        if (!lane.has(`${first}:${l}:stack_size`)) {
            const calc_stack = singleItemFeeders(first, l) !== null ? 1 : laneStack(bonuses);
            setLane(first, l, "stack_size", "used", calculatedOf(calc_stack));
        }
    }
    for (const key of flows.used_stated_lanes) {
        const [first, l] = key.split(":").map(Number) as [number, 1 | 2];
        if (!lane.has(`${first}:${l}:item`)) setLane(first, l, "item", "used", NO_CALCULATED);
    }
    for (const [key, value] of Object.entries(inputs.lane_values ?? {})) {
        const [first, l] = key.split(":").map(Number) as [number, 1 | 2];
        if (value.item === null && !row_lines.has(first) && line_of.has(first) && !lane.has(`${first}:${l}:item`)) {
            setLane(first, l, "item", "used", NO_CALCULATED);
        }
    }
    for (const [key, answer] of Object.entries(inputs.answers)) {
        if (!key.startsWith("lane-item:") || answer !== null) continue;
        const [, first_s, l_s] = key.split(":");
        const first = Number(first_s), l = Number(l_s) as 1 | 2;
        if (!row_lines.has(first) && line_of.has(first) && !lane.has(`${first}:${l}:item`)) {
            setLane(first, l, "item", "used", NO_CALCULATED);
        }
    }
    for (const first of asks_sharing_lines) {
        if (row_lines.has(first)) continue;
        for (const physical of [1, 2] as const) {
            if (!lane.has(`${first}:${physical}:sharing`)) {
                setLane(first, physical, "sharing", "used", NO_CALCULATED);
                paste_lane_answers.add(`${first}:${physical}:sharing`);
            }
        }
    }
    for (const cause_key of drill_belt_causes) {
        const parts = cause_key.split(":");
        if (parts[0] === "belt") {
            const first = Number(parts[1]);
            const prev = belt.get(first);
            if (prev === undefined || prev.state !== "used") {
                const line = line_of.get(first);
                belt.set(first, { state: "used", calculated: calculatedOf(line ? calculatedFlowDirectionOf([line]) : null) });
            }
        } else {
            const first = Number(parts[1]), physical = Number(parts[2]) as 1 | 2, field = parts[3];
            const prev = lane.get(`${first}:${physical}:${field}`);
            if (prev === undefined || prev.state !== "used") {
                if (field === "stack_size") {
                    const calc_stack = singleItemFeeders(first, physical) !== null ? 1 : laneStack(bonuses);
                    setLane(first, physical, field, "used", calculatedOf(calc_stack));
                } else if (field === "lane_end") {
                    const line = line_of.get(first);
                    const calc_end = line ? calculatedPickupLaneEndOf(line.pickups, paths, physical, asksRate(first, physical)) : null;
                    setLane(first, physical, field, "used", calculatedOf(calc_end));
                } else {
                    setLane(first, physical, field, "used", calculatedOf(null));
                }
            }
        }
    }

    return { entity, belt, lane, active_lines, unpaired_entrances: unpaired_set, paste_lane_answers };
}
