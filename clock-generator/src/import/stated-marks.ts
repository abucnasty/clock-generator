/**
 * Marks of what the user stated (or answered in a paste) for one assembly run, recorded from the decisions the import
 * makes as it builds the rows, plus the calculated value of each override from that same single read.
 *
 * Every assembly run creates and returns its own fresh `AssemblyMarks`, so retries (rejected flow solves, second try
 * without refused belt drills, discovery or product cuts, section retries) discard earlier marks automatically.
 */
import type { BeltConfig, ChestConfig, InserterConfig, MachineConfiguration, MiningDrillConfig } from "../config";
import type { ResearchBase } from "../config/research-block";
import { countsInserterHandOverride, laneStack, researchedHand } from "../config/research-values";
import type { FactorioData } from "../data/factorio-data-types";
import type { ItemRef } from "../data/item-ref";
import { applyResearch } from "./apply-research";
import { own } from "./assemble-data";
import { calculatedFlowDirectionOf, calculatedPickupLaneEndOf, resolvedLaneSharingOf } from "./belt-overrides";
import { ofKind, type BuildEntity } from "./build-entity";
import { burnerFuelsOf } from "./burner-fuels";
import type { DrillBelts } from "./drill-belts";
import { laneSettledEmpty, type BuildFlows } from "./flows-helpers";
import type { BeltLine, BuildGeometry, PlaceOnPath } from "./geometry-paths";
import type { BeltId, BuildIds, ChestId, InserterId } from "./ids";
import { machineBurnsFuel } from "./machine-overrides";
import { OUTPUT_END_DEFAULT, type ImportBuild, type ImportInputs } from "./outcome";
import { beltBaseOf, withStatedPhysical, type SingleItemFeeders } from "./single-item-lanes";
import type { SpeedRow } from "./speeds";

/** Whether a stated value was used by the read, dropped as unused, or waits for an open question or belt conflict. */
export type StatedValueState = "used" | "unused" | "waiting";

/**
 * The calculated value behind a stated override from the same single read.
 * - `{ kind: "calculated", value }`: the value this read would give when only this statement is taken away and all
 *   others stand (for a belt or lane field, clearing that field on the whole belt line). `value: null` means the
 *   import states nothing here (for example an omitted `enable_control`, `supply_rate`, `export_rate`, `sharing`,
 *   `flow_direction`, `front_end_supply` or `energy_consumption_bonus`).
 * - `{ kind: "none" }`: no calculated value is known (values that come from flows such as lane `item`, `ore` and
 *   `fuel`, container `contents`, circuit answers, answers to a blocking question, belt conflicts, or unused
 *   statements). The one exception to single-clear equality is a stated `lane_end` while a secondary setpoint
 *   (`export_rate`) of the same lane is in force (stated and agreed on by the tiles of the belt): it has
 *   `{ kind: "none" }` (carrying or held back, used or unused), because a secondary setpoint replaces `lane_end`
 *   on a carrying row; when joined tiles disagree on the secondary setpoint, none is in force, and the calculated
 *   `lane_end` is named and equals the read without the stated `lane_end`.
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
    /** Paste lane-answer keys (`${first}:${lane}:${field}`) accepted on rows (or asked sharing on a rowless line) in this view. */
    paste_lane_answers: ReadonlySet<string>;
}

/** Researched override values captured directly from `applyResearch`'s output before stated overrides overwrite them. */
export interface ResearchedValues {
    machines: ReadonlyMap<number, number>;
    drills: ReadonlyMap<number, number>;
    silos: ReadonlyMap<number, number>;
    belt_stacks: ReadonlyMap<string, number>;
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
    researched: ResearchedValues;
    auto_remove_cargo: ReadonlyMap<number, boolean>;
    front_end_marks: ReadonlyMap<number, FrontEndMark>;
    speed_of: ReadonlyMap<number, SpeedRow>;
    entity_of: ReadonlyMap<number, BuildEntity>;
    ends_of: ReadonlyMap<number, unknown>;
    drill_belts: DrillBelts;
    flows: BuildFlows & {
        used_stated_lanes: ReadonlySet<string>;
        used_drill_ores: ReadonlySet<number>;
        applied_lanes: ReadonlyMap<string, ItemRef | null>;
        rejected_lanes: ReadonlySet<string>;
    };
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
    cut_lane_lines: ReadonlySet<number>;
    inputs: ImportInputs;
    data: FactorioData;
}

const isSlotContainer = (chest_type: string): boolean =>
    chest_type === "car" || chest_type === "tank" || chest_type === "cargo-wagon";

/** Extracts researched productivities and belt stacks from `applyResearch`'s output before stated overrides overwrite them. */
export function researchedValuesOf(
    researched: { machines: readonly MachineConfiguration[]; drills?: { configs: readonly MiningDrillConfig[] }; belts: readonly BeltConfig[]; chests?: readonly ChestConfig[] },
    ids: { machines: readonly { entity_number: number }[]; drills: readonly { entity_number: number }[]; belts: readonly Pick<BeltId, "first_line" | "lane_lines">[] },
    kept_chests: readonly ChestId[],
): ResearchedValues {
    const belt_stacks = new Map<string, number>();
    ids.belts.forEach((belt_id, index) => {
        const row = researched.belts[index];
        if (!row) return;
        if (belt_id.lane_lines === null) {
            const stack = row.lanes[0]?.stack_size;
            if (stack !== undefined) {
                belt_stacks.set(`${belt_id.first_line}:1`, stack);
                belt_stacks.set(`${belt_id.first_line}:2`, stack);
            }
            return;
        }
        belt_id.lane_lines.forEach((physical, lane_index) => {
            const stack = row.lanes[lane_index]?.stack_size;
            if (stack !== undefined) belt_stacks.set(`${belt_id.first_line}:${physical}`, stack);
        });
    });
    return {
        machines: new Map(ids.machines.map((m, i) => [m.entity_number, researched.machines[i].productivity])),
        drills: new Map(ids.drills.map((d, i) => [d.entity_number, researched.drills?.configs[i]?.productivity ?? 0])),
        silos: new Map(kept_chests.flatMap((c, i) => {
            const chest = researched.chests?.[i];
            return c.chest_type === "rocket-silo" && chest?.type === "rocket-silo" ? [[c.entity_number, chest.productivity ?? 0] as const] : [];
        })),
        belt_stacks,
    };
}

type ResearchableDrill<Ore extends ItemRef | null = ItemRef | null> =
    Omit<MiningDrillConfig, "mined_item_name"> & { mined_item_name: Ore };

export interface ResearchRowsInput<Ore extends ItemRef | null> {
    machines?: MachineConfiguration[];
    machine_base?: ResearchBase["machines"];
    machine_ids?: readonly { entity_number: number }[];
    drills: ResearchableDrill<Ore>[];
    drill_ids: readonly { entity_number: number }[];
    inserters: InserterConfig[];
    inserter_ids: readonly { id: number; entity_number: number }[];
    belts: BeltConfig[];
    belt_ids: readonly Pick<BeltId, "id" | "lines" | "first_line" | "lane_lines">[];
    chests?: ChestConfig[];
    chest_ids?: readonly ChestId[];
    entity_of: ReadonlyMap<number, BuildEntity>;
    singleItemFeeders: SingleItemFeeders;
    inputs: Pick<ImportInputs, "research" | "lane_values" | "drill_overrides">;
    data: FactorioData;
}

const PLACEHOLDER_ORE: ItemRef = { name: "", quality: "normal" };

/**
 * Applies research, caps, and stated physical overrides (`stack_size`, drill `productivity`) to one set of rows
 * (listed or held back), capturing the pre-override researched values for `stated`.
 */
export function researchRows<Ore extends ItemRef | null>(input: ResearchRowsInput<Ore>) {
    const {
        machines = [], machine_base = [], machine_ids = [], drills, drill_ids, inserters, inserter_ids,
        belts, belt_ids, chests, chest_ids = [], entity_of, singleItemFeeders, inputs, data,
    } = input;
    const base: ResearchBase = {
        machines: machine_base,
        drills: drills.map((d) => ({ id: d.id, productivity: d.productivity })),
        silos: (chests ?? []).flatMap((c) => {
            if (c.type !== "rocket-silo") return [];
            const e = entity_of.get(chest_ids.find((x) => x.id === c.id)!.entity_number)!;
            const recipe = ofKind(e, "rocket-silo")?.recipe ?? own(data.rocket_silo, e.prototype)?.fixed_recipe ?? "";
            return [{ id: c.id, recipe, productivity: c.productivity ?? 0 }];
        }),
        inserters: inserter_ids.map((i) => {
            const override = ofKind(entity_of.get(i.entity_number), "inserter")?.override_stack_size;
            return { id: i.id, ...(countsInserterHandOverride(override) && { stack_size: override }) };
        }),
        belts: beltBaseOf(belt_ids, singleItemFeeders),
    };
    const drill_configs: MiningDrillConfig[] = drills.map((d) => ({ ...d, mined_item_name: d.mined_item_name ?? PLACEHOLDER_ORE }));
    const researched = applyResearch(
        { machines, drills: { configs: drill_configs }, inserters, belts, ...(chests !== undefined && { chests }) },
        base, inputs.research, data,
    );
    const calculated = researchedValuesOf(researched.build, { machines: machine_ids, drills: drill_ids, belts: belt_ids }, chest_ids);
    const applied_raw = withStatedPhysical(researched.build, { belts: belt_ids, drills: drill_ids }, inputs);
    const applied = {
        ...applied_raw,
        drills: applied_raw.drills === undefined
            ? undefined
            : { ...applied_raw.drills, configs: applied_raw.drills.configs.map((d, i) => ({ ...d, mined_item_name: drills[i].mined_item_name })) },
    };
    return { base, researched, applied, calculated };
}

/** Researched hand size of one inserter prototype under the given research bonuses (same calculation as `applyResearch`). */
export function inserterResearchedHandOf(
    prototype: string,
    bonuses: ImportInputs["research"]["bonuses"],
    data: FactorioData,
): number | undefined {
    const spec = own(data.inserter, prototype);
    return spec === undefined ? undefined : researchedHand(spec.stack_size_bonus ?? 0, !!spec.bulk, bonuses);
}

/** Collects every stated-value mark and calculated override value from the decisions made in one `assemble(...)` run. */
export function collectAssemblyMarks(ctx: CollectMarksInputs): AssemblyMarks {
    const {
        ids, kept_inserters, kept_chests, held_inserters, waiting_drills, held_belt_ids, listed, held_back,
        researched, auto_remove_cargo, front_end_marks,
        speed_of, entity_of, ends_of, drill_belts, flows, geometry, paths, copies, arm_lines, asks_sharing_lines,
        asksRate, by_products, singleItemFeeders, walked_stacks, walked_items, unpaired_entrances,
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
        setEntity(n, "productivity", "used", calculatedOf(researched.machines.get(n) ?? 0));
        if (machineBurnsFuel(data, e.prototype)) {
            setEntity(n, "energy_consumption_bonus", "used", calculatedOf(row?.energy_consumption_bonus?.toDecimal() ?? null));
        }
        if (burnerFuelsOf(data, e.prototype).length > 0) {
            setEntity(n, "fuel", "used", NO_CALCULATED);
        }
    }

    // ------------------------------------------------ drills
    const drillCalcSpeed = (n: number): number => speed_of.get(n)?.speed_bonus?.toDecimal() ?? 0;
    const drillResearchedProd = (n: number): number =>
        researched.drills.get(n) ?? Math.max(0, (speed_of.get(n)?.productivity.toDecimal() ?? 0) + bonuses.mining_drill_productivity_bonus);

    for (const d of ids.drills) {
        const n = d.entity_number;
        setEntity(n, "speed_bonus", "used", calculatedOf(drillCalcSpeed(n)));
        setEntity(n, "productivity", "used", calculatedOf(drillResearchedProd(n)));
        setEntity(n, "enable_control", "used", calculatedOf(null));
    }
    for (const n of waiting_drills) {
        if (!entity.has(`${n}:speed_bonus`)) setEntity(n, "speed_bonus", "waiting", calculatedOf(drillCalcSpeed(n)));
        if (!entity.has(`${n}:productivity`)) setEntity(n, "productivity", "waiting", calculatedOf(drillResearchedProd(n)));
        if (!entity.has(`${n}:enable_control`)) setEntity(n, "enable_control", "waiting", calculatedOf(null));
    }

    // Stated values that took a belt drill out count as used.
    const drill_cause_lines = new Set<number>();
    const drill_belt_causes = new Set<string>();
    for (const [drill_n, entry] of drill_belts) {
        if (!entity_of.has(drill_n) || !entry.stated_causes) continue;
        for (const cause of entry.stated_causes) {
            if (cause.on === "entity") {
                const calc = cause.field === "speed_bonus" ? calculatedOf(drillCalcSpeed(cause.at))
                    : cause.field === "productivity" ? calculatedOf(drillResearchedProd(cause.at))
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

    // Drill ore: marked directly from flow decisions (answered ore, matching inferred ore, or stated ore causing `belt-ore`).
    for (const n of flows.used_drill_ores) setEntity(n, "ore", "used", NO_CALCULATED);

    // ------------------------------------------------ inserters
    const inserterCalcHand = (n: number): CalculatedValue<number> => {
        const prototype = entity_of.get(n)?.prototype;
        const hand = prototype === undefined ? undefined : inserterResearchedHandOf(prototype, bonuses, data);
        return hand !== undefined ? calculatedOf(hand) : NO_CALCULATED;
    };
    for (const i of kept_inserters) {
        const n = i.entity_number;
        setEntity(n, "enable_control", "used", calculatedOf(null));
        setEntity(n, "override_stack_size", "used", inserterCalcHand(n));
        const front = front_end_marks.get(n);
        if (front?.front_straight_end) setEntity(n, "front_end_supply", "used", calculatedOf(front.calculated));
    }
    for (const n of held_inserters) {
        setEntity(n, "enable_control", "waiting", calculatedOf(null));
        setEntity(n, "override_stack_size", "waiting", inserterCalcHand(n));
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
            setEntity(n, "productivity", "used", calculatedOf(researched.silos.get(n) ?? 0));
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
    for (const entrance of unpaired_entrances) {
        setEntity(entrance, "output_end", "used", calculatedOf(OUTPUT_END_DEFAULT));
    }

    // ------------------------------------------------ belts and lanes
    const active_lines = new Set<number>([...arm_lines, ...cut_lane_lines, ...drill_cause_lines]);
    for (const key of walked_stacks) active_lines.add(Number(key.split(":")[0]));
    for (const key of walked_items) active_lines.add(Number(key.split(":")[0]));
    for (const key of flows.used_stated_lanes) active_lines.add(Number(key.split(":")[0]));

    const has_copy_offset = geometry.copy_offset.value !== null;

    // Single rule for `lane_end` calculated values across both belt rows and drill causes:
    // while `export_rate` (secondary setpoint) is in force on the same lane (stated and agreed on by the tiles),
    // `calculated` is `{ kind: "none" }`; when joined tiles disagree on it, none is in force and the calculated end is named.
    const calculatedLaneEnd = (
        first: number,
        physical: 1 | 2,
        pickups: BeltLine["pickups"] | undefined,
        asked_rate: boolean,
        is_by_product: boolean,
    ): CalculatedValue =>
        inputs.lane_values?.[`${first}:${physical}`]?.export_rate !== undefined
            ? NO_CALCULATED
            : calculatedOf(is_by_product ? "infinite" : pickups ? calculatedPickupLaneEndOf(pickups, paths, physical, asked_rate) : null);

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
                const calc_stack = researched.belt_stacks.get(`${first}:1`) ?? laneStack(bonuses);
                setLane(first, 1, "stack_size", "used", calculatedOf(calc_stack));
                setLane(first, 2, "stack_size", "used", calculatedOf(calc_stack));
            }
            for (const physical of [1, 2] as const) {
                const lane_key = `${first}:${physical}`;
                if (flows.applied_lanes.has(lane_key) || flows.rejected_lanes.has(lane_key)) {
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

            // item: marked directly from flow decisions (applied or rejected with feed conflict, or waiting on an open lane).
            if (flows.applied_lanes.has(lane_key) || flows.rejected_lanes.has(lane_key)) {
                setLane(first, physical, "item", "used", NO_CALCULATED);
            } else if (open_lane) {
                setLane(first, physical, "item", "waiting", NO_CALCULATED);
            }

            // stack_size: both listed and held-back belts run through `applyResearch`, so `researched.belt_stacks` is exact.
            const calc_stack = researched.belt_stacks.get(lane_key)
                ?? (lines.length > 0 && lines.every(l => singleItemFeeders(l.first, physical) !== null) ? 1 : laneStack(bonuses));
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

            // lane_end: beaten into unused when carrying export_rate is stated on this lane
            if (!(carries && stated?.export_rate !== undefined)) {
                setLane(first, physical, "lane_end", "used", calculatedLaneEnd(first, physical, pickups, asked_rate, is_by_product));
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
    for (const [lane_key, value] of flows.applied_lanes) {
        if (value !== null) continue;
        const [first, l] = lane_key.split(":").map(Number) as [number, 1 | 2];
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
            if (field === "item") {
                if (prev === undefined || prev.state !== "used") setLane(first, physical, "item", "used", NO_CALCULATED);
            } else if (prev === undefined || prev.state !== "used") {
                if (field === "stack_size") {
                    const calc_stack = singleItemFeeders(first, physical) !== null ? 1 : laneStack(bonuses);
                    setLane(first, physical, field, "used", calculatedOf(calc_stack));
                } else if (field === "lane_end") {
                    const line = line_of.get(first);
                    setLane(first, physical, field, "used", calculatedLaneEnd(first, physical, line?.pickups, asksRate(first, physical), false));
                } else {
                    setLane(first, physical, field, "used", calculatedOf(null));
                }
            }
        }
    }

    return { entity, belt, lane, active_lines, paste_lane_answers };
}
