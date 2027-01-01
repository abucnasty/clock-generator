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
import { loaderFeed, nearUnknownFeeder, own, resultFeed, stepFrom, type DirectFeed, type LeftOutReason } from "./flows-helpers";
import type { BeltLine, BuildGeometry } from "./geometry-paths";
import type { DrillTargetId } from "./ids";
import { isBlockingQuestion, type ImportBuild, type ImportInputs } from "./outcome";
import { laneStackAt, statedStackAt, type SingleItemFeeders } from "./single-item-lanes";
import type { SpeedResult } from "./speeds";
import { isCombinator } from "./stored-blueprint";
import { resultDropOf, tileOf, type BeltPiece, type BuildWorld, type PlacedEntity } from "./world";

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

interface DrillCause {
    reason: LeftOutReason;
    stated: DrillStatedCause | null;
    text: string;
}

const drillNoteReason = (causes: readonly Pick<DrillCause, "text">[]): string =>
    `left out: it drops onto a belt, not taken because of ${causes.map(c => c.text).join(", ")}.`;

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
    const causesOf = (drill: PlacedEntity, line: BeltLine): DrillCause[] => {
        const number = drill.entity_number;
        const causes: DrillCause[] = [];

        // 1. Enable control
        const enable_control = inputs.drill_overrides?.[number]?.enable_control;
        if (enable_control !== undefined && enable_control.mode !== "ALWAYS") {
            causes.push({
                reason: "onto-belt",
                stated: { on: "entity", at: number, field: "enable_control" },
                text: `a stated enable control (${enable_control.mode})`,
            });
        }

        // 2. Belt and lane statements
        for (const failure of drillBeltStatementFailures(line.first, inputs.lane_values, inputs.belt_overrides)) {
            causes.push({ reason: failure.reason, stated: failure.cause, text: failure.text });
        }

        // 3 & 4. Speed bonus and productivity (each checks both the effective value and the value without its statement;
        // a stated value that repairs a failing calculated value gives no cause)
        const row = speed_of.get(number);
        const speed_unread = row === undefined || unread_speeds.has(number);
        if (speed_unread) {
            causes.push({ reason: "belt-bonus", stated: null, text: "a speed or productivity bonus that the site could not read" });
        } else {
            const stated_drill = inputs.drill_overrides?.[number];
            const calc_speed = row.speed_bonus?.toDecimal();
            const stated_speed = stated_drill?.speed_bonus;
            const effective_speed = stated_speed ?? calc_speed;
            if (effective_speed !== 0) {
                if (stated_speed !== undefined && stated_speed !== 0) {
                    causes.push({ reason: "belt-bonus", stated: { on: "entity", at: number, field: "speed_bonus" }, text: "a stated speed bonus" });
                }
                if (calc_speed !== 0) {
                    causes.push({ reason: "belt-bonus", stated: null, text: "a speed bonus from modules or beacons" });
                }
            }

            const local_prod = row.productivity.toDecimal();
            const research_prod = inputs.research.bonuses.mining_drill_productivity_bonus;
            const calc_prod = local_prod + research_prod;
            const stated_prod = stated_drill?.productivity;
            const effective_prod = stated_prod ?? calc_prod;
            if (effective_prod !== 0) {
                if (stated_prod !== undefined && stated_prod !== 0) {
                    causes.push({ reason: "belt-bonus", stated: { on: "entity", at: number, field: "productivity" }, text: "a stated productivity" });
                }
                if (calc_prod !== 0) {
                    const source = local_prod !== 0 && research_prod !== 0
                        ? "modules, beacons and research"
                        : research_prod !== 0
                            ? "research"
                            : "modules or beacons";
                    causes.push({ reason: "belt-bonus", stated: null, text: `a productivity bonus from ${source}` });
                }
            }
        }

        // 5. Stack of lane 2
        const stated_stack = statedStackAt(inputs.lane_values, line.first, DROP.lane);
        const calc_stack = laneStackAt(singleItemFeeders, line.first, DROP.lane, inputs.research.bonuses);
        const effective_stack = stated_stack ?? calc_stack;
        if (effective_stack !== FULL_STACK) {
            if (stated_stack !== undefined && stated_stack !== FULL_STACK) {
                causes.push({
                    reason: "belt-stack",
                    stated: { on: "lane", at: line.first, lane: DROP.lane, field: "stack_size" },
                    text: `a stated stack size of ${stated_stack} on lane 2`,
                });
            }
            if (calc_stack !== FULL_STACK) {
                causes.push({ reason: "belt-stack", stated: null, text: `research belt stacks of ${calc_stack} instead of ${FULL_STACK}` });
            }
        }

        // 6. Copies
        if ((inputs.setpoint?.copies ?? 1) !== 1) {
            causes.push({ reason: "belt-copies", stated: null, text: "a build with more than one copy" });
        }

        return causes;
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
        const causes = causesOf(drill, line);
        if (causes.length === 0) {
            found.set(number, { target });
            continue;
        }
        const stated_causes = causes.flatMap(c => c.stated === null ? [] : [c.stated]);
        // With no stated cause the note stays as today, so builds with nothing stated do not change.
        const note_reason = stated_causes.length > 0 ? drillNoteReason(causes) : undefined;
        found.set(number, {
            reason: causes[0].reason,
            ...(note_reason !== undefined && { note_reason }),
            ...(stated_causes.length > 0 && { stated_causes }),
        });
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
        const causes: { stated: DrillStatedCause | null; text: string }[] = [];
        if (lane1 !== undefined && lane1 !== null) {
            causes.push({ stated: { on: "lane", at: first!, lane: 1, field: "item" }, text: "a stated item on lane 1" });
        }
        if (lane2 === null) {
            causes.push({ stated: { on: "lane", at: first!, lane: 2, field: "item" }, text: "lane 2 stated as empty" });
        } else if (lane2 !== undefined && !sameItem(lane2, STONE)) {
            causes.push({ stated: { on: "lane", at: first!, lane: 2, field: "item" }, text: "a stated item on lane 2" });
        }
        if (drill?.target.type === "belt" && !inserters.some(arm => arm.source.type === "belt" && arm.source.id === drill.target.id)) {
            causes.push({ stated: null, text: "its belt's pickup inserter being left out" });
        }
        const stated_causes = causes.flatMap(c => c.stated === null ? [] : [c.stated]);
        const note_reason = stated_causes.length > 0 ? drillNoteReason(causes) : undefined;
        return [{ entity_number, reason: "onto-belt", ...(note_reason !== undefined && { note_reason }), ...(stated_causes.length > 0 && { stated_causes }) }];
    });
}
