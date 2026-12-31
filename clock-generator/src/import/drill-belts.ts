/**
 * The mining drills of a paste that drop onto a belt: which of them have the one shape that Check accepts
 * (config/drill-belt.ts), and why each other one has not.
 *
 * `drillBeltsOf` runs before the flows, which then read the ore of a drill with the shape as they read any other drill's.
 * It is pure and total: a paste that it cannot place gives a reason, never a throw.
 */
import type { MiningDrillConfig } from "../config";
import { drillBeltProblems } from "../config/drill-belt";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef, sameItem } from "../data/item-ref";
import { drillBeltStatementFailures, type DrillStatedCause } from "./belt-overrides";
import { endTypeOf, type BuildEntity } from "./build-entity";
import { loaderFeed, nearUnknownFeeder, own, resultDropOf, resultFeed, stepFrom, type DirectFeed, type LeftOutReason } from "./flows-helpers";
import type { BeltLine, BuildGeometry } from "./geometry-paths";
import type { DrillTargetId } from "./ids";
import { isBlockingQuestion, type ImportBuild, type ImportInputs } from "./outcome";
import { laneStackAt, statedStackAt, type SingleItemFeeders } from "./single-item-lanes";
import type { SpeedResult } from "./speeds";
import { isCombinator } from "./stored-blueprint";
import { tileOf, type BeltPiece, type BuildWorld, type PlacedEntity } from "./world";

/** Where a drill with the shape drops: the belt piece and its lane, the line of the piece, and the one inserter that takes from it */
export type DrillBeltTarget = { piece: number; lane: 1 | 2; line: number; inserter: number };

export type DrillBelt =
    | { target: DrillBeltTarget; reason?: undefined; note_reason?: undefined; stated_causes?: undefined }
    | { target?: undefined; reason: LeftOutReason; note_reason?: string; stated_causes?: readonly DrillStatedCause[] };

/** By the drill's entity number */
export type DrillBelts = ReadonlyMap<number, DrillBelt>;

type BeltDrop = Extract<MiningDrillConfig["target"], { type: "belt" }>["drop"];

/**
 * The drop as Check asks for it. It counts from the modelled belt: the drop tile is number 2, and the last tile number 6.
 * More tiles before the drop tile hold nothing, so they do not change the numbers.
 */
const DROP: BeltDrop = { kind: "side-straight", lane: 2, tile: 2, front_end_position: 6 };
/** The tiles from the drop tile to the last tile, and from the drill's centre to the inserter's */
const TILES_AFTER_DROP = DROP.front_end_position - DROP.tile;
/** The stack that Check asks for on the stone lane */
const FULL_STACK = 4;

/** The target of a drill's row: a belt has the drop too */
export const drillTargetRow = (target: DrillTargetId): MiningDrillConfig["target"] =>
    target.type === "belt" ? { type: "belt", id: target.id, drop: { ...DROP } } : { type: target.type, id: target.id };

interface DrillBeltParts {
    world: BuildWorld;
    geometry: BuildGeometry;
    entity_of: ReadonlyMap<number, BuildEntity>;
    speeds: SpeedResult;
    singleItemFeeders: SingleItemFeeders;
    inputs: Pick<ImportInputs, "research" | "setpoint" | "lane_values" | "belt_overrides" | "drill_overrides">;
    data: FactorioData;
}

/**
 * What the site has no data for, and what puts nothing onto a belt in the game: the power poles that a drill needs near it,
 * and the parts of a circuit network. Any other entity without data may be a feeder of a mod.
 */
const FEEDS_NOTHING: ReadonlySet<string> = new Set(["small-electric-pole", "medium-electric-pole", "big-electric-pole", "substation",
    "power-switch", "small-lamp", "programmable-speaker", "display-panel"]);

const isTileCentre = (value: number) => Number.isInteger(value - 0.5);

type DrillCheckInputs = DrillBeltParts["inputs"];

function withoutStatedCause(inputs: DrillCheckInputs, cause: DrillStatedCause): DrillCheckInputs {
    if (cause.on === "entity") {
        const entry = inputs.drill_overrides?.[cause.at];
        if (entry === undefined) return inputs;
        const { [cause.field]: _removed, ...rest } = entry;
        return { ...inputs, drill_overrides: { ...inputs.drill_overrides, [cause.at]: rest } };
    }
    if (cause.on === "belt") {
        const entry = inputs.belt_overrides?.[cause.at];
        if (entry === undefined) return inputs;
        const { flow_direction: _removed, ...rest } = entry;
        return { ...inputs, belt_overrides: { ...inputs.belt_overrides, [cause.at]: rest } };
    }
    const key = `${cause.at}:${cause.lane}`;
    const entry = inputs.lane_values?.[key];
    if (entry === undefined) return inputs;
    const { [cause.field]: _removed, ...rest } = entry;
    return { ...inputs, lane_values: { ...inputs.lane_values, [key]: rest } };
}

interface StatedDrillFailure {
    cause: DrillStatedCause;
    note_reason: string;
    bonus_what?: "speed bonus" | "productivity";
    stack?: number;
}

interface NonStatedDrillFailure {
    reason: "belt-bonus" | "belt-stack" | "belt-copies";
    bonus_source?: string;
}

function combineDrillNoteReason(stated: StatedDrillFailure, non_stated: NonStatedDrillFailure): string {
    if (stated.bonus_what !== undefined && non_stated.reason === "belt-bonus") {
        return `left out: it drops onto a belt and has a stated ${stated.bonus_what} as well as a bonus from ${non_stated.bonus_source}. The site takes such a drill only without speed or productivity bonuses.`;
    }
    if (stated.stack !== undefined && non_stated.reason === "belt-stack") {
        return `left out: it drops onto a belt whose lane 2 has a stated stack size of ${stated.stack}, and research does not give belt stacks of 4. The site takes such a drill only with belt stacks of 4.`;
    }
    const other = non_stated.reason === "belt-bonus"
        ? `it has a bonus from ${non_stated.bonus_source}`
        : non_stated.reason === "belt-stack"
            ? "research does not give belt stacks of 4"
            : "the build has more than one copy";
    return `${stated.note_reason} It would also be left out because ${other}.`;
}

export function drillBeltsOf({ world, geometry, entity_of: entities, speeds, singleItemFeeders, inputs, data }: DrillBeltParts): DrillBelts {
    const line_of = new Map(geometry.lines.flatMap(line => line.pieces.map(piece => [piece, line] as const)));
    /** What a drill or a recycler puts onto a belt line, by the entity's number */
    const results = new Map<number, DirectFeed & { line: BeltLine; drill: boolean }>();
    const makers_on = new Map<BeltLine, number>();
    for (const entity of world.entities) {
        const drill = entity.prototype === "mining-drill";
        if (!drill && entity.prototype !== "furnace") continue;
        const vector = own<{ vector_to_place_result?: Parameters<typeof resultDropOf>[1] }>(drill ? data["mining-drill"] : data.crafting_machine, entity.name)?.vector_to_place_result;
        const feed = resultFeed(world, resultDropOf(entity, vector));
        const line = feed && line_of.get(feed.piece.entity_number);
        if (!feed || !line) continue;
        results.set(entity.entity_number, { ...feed, line, drill });
        makers_on.set(line, (makers_on.get(line) ?? 0) + 1);
    }
    const found = new Map<number, DrillBelt>();
    if (![...results.values()].some(({ drill }) => drill)) return found;

    const supplied = new Set<BeltLine>();
    const supply = (piece: number | undefined) => {
        const line = piece === undefined ? undefined : line_of.get(piece);
        if (line !== undefined) supplied.add(line);
    };
    for (const { sink, sink_candidates } of geometry.ends) for (const piece of [sink?.entity_number, ...sink_candidates]) supply(piece);
    const without_data = new Set(geometry.problems.map(problem => problem.entity_number));
    const unknown = world.entities.filter(entity => !FEEDS_NOTHING.has(entity.name) && !isCombinator(entity)).filter(entity => entity.prototype === null || without_data.has(entity.entity_number)
        || (entity.prototype === "mining-drill" && own(data["mining-drill"], entity.name) === undefined)).map(entity => tileOf(entity.position));
    for (const entity of world.entities) {
        const feed = loaderFeed(world, entity, endTypeOf(entities.get(entity.entity_number)));
        if (feed !== null && feed.lanes.length > 0) supply(feed.piece.entity_number);
    }
    for (const piece of world.pieces) {
        const inputs = world.inputsOf(piece);
        const line = line_of.get(piece.entity_number);
        const tunnel = piece.kind === "underground" && piece.end === "output";
        // A belt with nothing behind it starts there, also at the edge of the paste. An exit with no entrance goes on outside it.
        if ((tunnel && piece.partner === null) || inputs.length + Number(tunnel) > 1
            || inputs.some(input => line_of.get(input.entity_number) !== line) || nearUnknownFeeder(world, piece, unknown)) supply(piece.entity_number);
    }

    const speed_of = new Map(speeds.rows.map(row => [row.entity_number, row]));
    const unread_speeds = new Set(speeds.problems.map(problem => problem.entity_number));
    const bonusCheck = (drill: PlacedEntity, check_inputs: DrillCheckInputs): { ok: boolean; stated_speed: boolean; stated_prod: boolean } => {
        const row = speed_of.get(drill.entity_number);
        if (row === undefined || unread_speeds.has(drill.entity_number)) return { ok: false, stated_speed: false, stated_prod: false };
        const stated = check_inputs.drill_overrides?.[drill.entity_number];
        const speed_bonus = stated?.speed_bonus ?? row.speed_bonus?.toDecimal();
        const productivity = stated?.productivity ?? (row.productivity.toDecimal() + check_inputs.research.bonuses.mining_drill_productivity_bonus);
        return {
            ok: speed_bonus === 0 && productivity === 0,
            stated_speed: stated?.speed_bonus !== undefined && stated.speed_bonus !== 0,
            stated_prod: stated?.productivity !== undefined && stated.productivity !== 0,
        };
    };
    const bonusSourceText = (drill: PlacedEntity, check_inputs: DrillCheckInputs): string => {
        const row = speed_of.get(drill.entity_number);
        const stated = check_inputs.drill_overrides?.[drill.entity_number];
        const has_research = stated?.productivity === undefined && check_inputs.research.bonuses.mining_drill_productivity_bonus !== 0;
        const has_local = row !== undefined && !unread_speeds.has(drill.entity_number)
            && ((stated?.speed_bonus === undefined && (row.speed_bonus?.toDecimal() ?? 0) !== 0)
                || (stated?.productivity === undefined && row.productivity.toDecimal() !== 0));
        if (has_local && has_research) return "modules, beacons or research";
        if (has_research) return "research";
        if (has_local) return "modules or beacons";
        return "modules, beacons or research";
    };
    type DrillCheckOutcome =
        | { ok: true; stated_causes: readonly DrillStatedCause[] }
        | { ok: false; reason: LeftOutReason; stated_causes: readonly DrillStatedCause[]; first_stated?: StatedDrillFailure; non_stated?: NonStatedDrillFailure };
    const evaluateDrill = (drill: PlacedEntity, line: BeltLine, check_inputs: DrillCheckInputs): DrillCheckOutcome => {
        const number = drill.entity_number;
        const enable_control = check_inputs.drill_overrides?.[number]?.enable_control;
        const control_ok = enable_control === undefined || enable_control.mode === "ALWAYS";
        const belt_failures = drillBeltStatementFailures(line.first, check_inputs.lane_values, check_inputs.belt_overrides);
        const bonus = bonusCheck(drill, check_inputs);
        const effective_stack = laneStackAt(singleItemFeeders, line.first, DROP.lane, check_inputs.research.bonuses, check_inputs.lane_values);
        const stated_stack = statedStackAt(check_inputs.lane_values, line.first, DROP.lane);
        const stack_ok = effective_stack === FULL_STACK;
        const copies_ok = (check_inputs.setpoint?.copies ?? 1) === 1;

        const stated_causes: DrillStatedCause[] = [];
        if (!control_ok) stated_causes.push({ on: "entity", at: number, field: "enable_control" });
        for (const failure of belt_failures) stated_causes.push(failure.cause);
        if (bonus.stated_speed) stated_causes.push({ on: "entity", at: number, field: "speed_bonus" });
        if (bonus.stated_prod) stated_causes.push({ on: "entity", at: number, field: "productivity" });
        if (!stack_ok && stated_stack !== undefined) stated_causes.push({ on: "lane", at: line.first, lane: DROP.lane, field: "stack_size" });

        if (!control_ok) {
            return {
                ok: false, reason: "onto-belt", stated_causes,
                first_stated: {
                    cause: { on: "entity", at: number, field: "enable_control" },
                    note_reason: `left out: it drops onto a belt and has a stated enable control (${enable_control.mode}). The site takes such a drill only when always on.`,
                },
            };
        }
        if (belt_failures.length > 0) {
            return { ok: false, reason: belt_failures[0].reason, stated_causes, first_stated: { cause: belt_failures[0].cause, note_reason: belt_failures[0].note_reason } };
        }
        if (!bonus.ok) {
            if (bonus.stated_speed || bonus.stated_prod) {
                const bonus_what = bonus.stated_speed ? "speed bonus" : "productivity";
                const field = bonus.stated_speed ? "speed_bonus" : "productivity";
                return {
                    ok: false, reason: "belt-bonus", stated_causes,
                    first_stated: {
                        cause: { on: "entity", at: number, field },
                        note_reason: `left out: it drops onto a belt and has a stated ${bonus_what}. The site takes such a drill only without speed or productivity bonuses.`,
                        bonus_what,
                    },
                };
            }
            return { ok: false, reason: "belt-bonus", stated_causes, non_stated: { reason: "belt-bonus", bonus_source: bonusSourceText(drill, check_inputs) } };
        }
        if (!stack_ok) {
            if (stated_stack !== undefined) {
                return {
                    ok: false, reason: "belt-stack", stated_causes,
                    first_stated: {
                        cause: { on: "lane", at: line.first, lane: DROP.lane, field: "stack_size" },
                        note_reason: `left out: it drops onto a belt whose lane 2 has a stated stack size of ${stated_stack}. The site takes such a drill only with belt stacks of 4.`,
                        stack: stated_stack,
                    },
                };
            }
            return { ok: false, reason: "belt-stack", stated_causes, non_stated: { reason: "belt-stack" } };
        }
        if (!copies_ok) return { ok: false, reason: "belt-copies", stated_causes, non_stated: { reason: "belt-copies" } };
        return { ok: true, stated_causes };
    };
    /** Where the drill drops, or null where Check does not accept the shape of the drill, its belt and the belt's inserter */
    const shapeOf = (drill: PlacedEntity, { piece, lanes, line }: DirectFeed & { line: BeltLine }): DrillBeltTarget | null => {
        if (drill.name !== "big-mining-drill" || drill.direction !== 0) return null;
        const isPlain = (member: BeltPiece | undefined) => member?.kind === "belt" && member.shape === "straight"
            && member.name === "turbo-transport-belt" && member.direction === 4;
        if (!line.pieces.every(number => isPlain(world.piece(number)))) return null;
        if (lanes.length !== 1 || lanes[0] !== DROP.lane || world.inputsOf(piece).length === 0) return null;
        let last = piece;
        for (let tile = 0; tile < TILES_AFTER_DROP; tile += 1) {
            const [next] = world.lineAfter(last);
            if (next === undefined) return null;
            last = next;
        }
        // a one-tile loader takes from the last tile, and the belt pieces do not show it
        const after = world.entityAt(stepFrom(tileOf(world.entity(last.entity_number)!.position), last.direction));
        if (world.lineAfter(last).length > 0 || after?.prototype === "loader-1x1") return null;
        const members = new Set(line.pieces);
        const takers = geometry.ends.filter(({ source, source_candidates }) =>
            [source?.entity_number, ...source_candidates].some(number => number !== undefined && members.has(number)));
        if (takers.length !== 1) return null;
        const inserter = takers[0].inserter;
        const pickup = geometry.pickups.find(row => row.inserter === inserter);
        const ends = line.pickups.find(row => row.piece === last.entity_number)?.lane_ends;
        if (pickup?.piece !== last.entity_number || pickup.problem.value !== null || pickup.supply_problem.value !== null
            || pickup.pickup_layout.value !== "side-straight" || pickup.pickup_length.value !== 1 || pickup.near_lane.value !== 2
            || !ends?.every(end => end.value === "dead_end")) return null;
        const arm = entities.get(inserter), read = entities.get(drill.entity_number);
        if (arm === undefined || read === undefined || world.entity(inserter)?.direction !== 0) return null;
        const from = read.position, to = arm.position;
        if (to.x - from.x !== TILES_AFTER_DROP || to.y !== from.y - 2 || ![from.x, from.y, to.x, to.y].every(isTileCentre)) return null;
        return { piece: piece.entity_number, lane: DROP.lane, line: line.first, inserter };
    };

    for (const [number, result] of results) {
        if (!result.drill) continue;
        const { line } = result;
        const drill = world.entity(number)!;
        if ((makers_on.get(line) ?? 0) > 1) {
            found.set(number, { reason: "belt-several-drills" });
            continue;
        }
        if (supplied.has(line)) {
            found.set(number, { reason: "belt-other-supply" });
            continue;
        }
        const target = shapeOf(drill, result);
        if (target === null) {
            found.set(number, { reason: "onto-belt" });
            continue;
        }
        // Run the single drill check, then re-run it without failing stated values so a note names a stated value alone
        // only when the drill would pass without it (otherwise it also names the underlying research, module/beacon or copy cause).
        const current = evaluateDrill(drill, line, inputs);
        if (current.ok) {
            found.set(number, { target });
            continue;
        }
        const causes = current.stated_causes.length > 0 ? { stated_causes: current.stated_causes } : {};
        let note_reason = current.first_stated?.note_reason;
        if (current.first_stated !== undefined) {
            let next_inputs = withoutStatedCause(inputs, current.first_stated.cause);
            let next = evaluateDrill(drill, line, next_inputs);
            while (!next.ok && next.first_stated !== undefined) {
                const trimmed = withoutStatedCause(next_inputs, next.first_stated.cause);
                if (trimmed === next_inputs) break;
                next_inputs = trimmed;
                next = evaluateDrill(drill, line, next_inputs);
            }
            if (!next.ok && next.non_stated !== undefined) {
                note_reason = combineDrillNoteReason(current.first_stated, next.non_stated);
            }
        }
        found.set(number, { reason: current.reason, ...(note_reason && { note_reason }), ...causes });
    }
    return found;
}

export interface RefusedBeltDrill {
    entity_number: number;
    reason: LeftOutReason;
    note_reason?: string;
    stated_causes?: readonly DrillStatedCause[];
}

const STONE = itemRef("stone");

/**
 * The drills onto a belt that Check refuses in a build with no open question, by entity number with any stated cause:
 * the belt's inserter can be left out for a reason of its own, or a stated lane item can put another item onto the belt.
 */
export function refusedBeltDrills(build: ImportBuild, copies = 1, lane_values?: ImportInputs["lane_values"]): RefusedBeltDrill[] {
    const onto_belts = build.drills.filter(drill => drill.target.type === "belt");
    if (onto_belts.length === 0 || build.questions.some(isBlockingQuestion)) return [];
    const { belts, inserters } = build;
    const line_of_belt = new Map(build.layout.lines.flatMap(l => l.belt === null ? [] : [[l.belt, l.first] as const]));
    const drill_by_id = new Map(onto_belts.map(drill => [drill.id, drill]));
    // each drill alone, as a problem can name the belt or the inserter instead of the drill
    const refused = new Set(onto_belts.filter(drill => drillBeltProblems({ belts, inserters, drills: { configs: [drill] }, setpoint: { copies } }).length > 0)
        .map(drill => drill.id));
    return build.entities.flatMap(({ entity_number, row }): RefusedBeltDrill[] => {
        if (row?.list !== "drills" || !refused.has(row.id)) return [];
        const drill = drill_by_id.get(row.id);
        const first = drill?.target.type === "belt" ? line_of_belt.get(drill.target.id) : undefined;
        const lane1 = first !== undefined ? lane_values?.[`${first}:1`]?.item : undefined;
        const lane2 = first !== undefined ? lane_values?.[`${first}:2`]?.item : undefined;
        const stated_causes: DrillStatedCause[] = [];
        if (lane1 !== undefined && lane1 !== null) stated_causes.push({ on: "lane", at: first!, lane: 1, field: "item" });
        if (lane2 !== undefined && (lane2 === null || !sameItem(lane2, STONE))) stated_causes.push({ on: "lane", at: first!, lane: 2, field: "item" });
        const note_reason = lane1 !== undefined && lane1 !== null
            ? "left out: it drops onto a belt whose lane 1 has a stated item. The site takes a belt whose other lane is empty."
            : lane2 === null
                ? "left out: it drops onto a belt whose lane 2 is stated as empty. The site takes a belt carrying stone from the drill."
                : lane2 !== undefined && !sameItem(lane2, STONE)
                    ? "left out: it drops onto a belt whose lane 2 has a stated item. The site takes a belt carrying only stone from the drill."
                    : undefined;
        return [{ entity_number, reason: "onto-belt", ...(note_reason && { note_reason }), ...(stated_causes.length > 0 && { stated_causes }) }];
    });
}
