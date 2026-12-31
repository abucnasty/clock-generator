/**
 * Stated belt direction and lane supply, secondary setpoint, end and sharing overrides, their pre-flow drill checks,
 * belt-value notes, and shared calculated belt-value helpers.
 */
import type { BeltConfig } from "../config";
import { hasRemovedDownstreamActorOnEdgeEnd, mergedOf, type Cut, type Notes } from "./assemble-data";
import type { LeftOutReason } from "./flows-helpers";
import { laneEndsAtHeadOf, type Based, type BeltLine, type BuildGeometry, type PlaceOnPath } from "./geometry-paths";
import type { BeltId, BuildIds } from "./ids";
import type { ImportInputs, SHARING_ANSWERS } from "./outcome";
import type { BuildWorld } from "./world";

type LaneEndKind = "dead_end" | "infinite" | "unknown";
type SharingValue = (typeof SHARING_ANSWERS)[number];

/** One stated field on a drill or its belt that causes a physically eligible belt drill to be left out. */
export type DrillStatedCause =
    | { on: "entity"; at: number; field: "speed_bonus" | "productivity" | "enable_control" }
    | { on: "belt"; at: number; field: "flow_direction" }
    | { on: "lane"; at: number; lane: 1 | 2; field: "item" | "stack_size" | "supply_rate" | "export_rate" | "lane_end" };

export interface DrillBeltStatementFailure {
    reason: LeftOutReason;
    note_reason: string;
    cause: DrillStatedCause;
}

/**
 * Every belt or lane statement on a physically eligible drill belt that leaves the drill out, in check order.
 * Mirrors `drillBeltProblems` before flows run: the drill fills lane 2 so lane 2 counts as carrying unless stated empty,
 * while lane 1 is empty unless stated with an item. Statements never admit a physically refused drill or turn a tile.
 */
export function drillBeltStatementFailures(
    line_first: number,
    lane_values: ImportInputs["lane_values"],
    belt_overrides: ImportInputs["belt_overrides"],
): DrillBeltStatementFailure[] {
    const failures: DrillBeltStatementFailure[] = [];
    const flow = belt_overrides?.[line_first]?.flow_direction;
    const lane1 = lane_values?.[`${line_first}:1`];
    const lane2 = lane_values?.[`${line_first}:2`];
    const lane2_carries = lane2?.item !== null;
    const lane1_carries = lane1?.item !== undefined && lane1.item !== null;
    if (lane2_carries && lane2?.supply_rate !== undefined) {
        failures.push({
            reason: "belt-other-supply",
            note_reason: "left out: it drops onto a belt whose lane 2 has a stated supply rate. The site takes a belt that only the drill supplies.",
            cause: { on: "lane", at: line_first, lane: 2, field: "supply_rate" },
        });
    }
    if (flow !== undefined && flow !== 4) {
        failures.push({
            reason: "onto-belt",
            note_reason: "left out: it drops onto a belt with a stated flow direction. The site takes a turbo belt running east.",
            cause: { on: "belt", at: line_first, field: "flow_direction" },
        });
    }
    if (lane2_carries && lane2?.export_rate !== undefined) {
        failures.push({
            reason: "onto-belt",
            note_reason: "left out: it drops onto a belt whose lane 2 has a stated secondary setpoint. The site takes a belt with dead ends.",
            cause: { on: "lane", at: line_first, lane: 2, field: "export_rate" },
        });
    } else if (lane2?.lane_end !== undefined && lane2.lane_end !== "dead_end") {
        failures.push({
            reason: "onto-belt",
            note_reason: "left out: it drops onto a belt whose lane 2 has a stated lane end. The site takes a belt with dead ends.",
            cause: { on: "lane", at: line_first, lane: 2, field: "lane_end" },
        });
    }
    if (lane1_carries && lane1?.export_rate !== undefined) {
        failures.push({
            reason: "onto-belt",
            note_reason: "left out: it drops onto a belt whose lane 1 has a stated secondary setpoint. The site takes a belt with dead ends.",
            cause: { on: "lane", at: line_first, lane: 1, field: "export_rate" },
        });
    } else if (lane1?.lane_end !== undefined && lane1.lane_end !== "dead_end") {
        failures.push({
            reason: "onto-belt",
            note_reason: "left out: it drops onto a belt whose lane 1 has a stated lane end. The site takes a belt with dead ends.",
            cause: { on: "lane", at: line_first, lane: 1, field: "lane_end" },
        });
    }
    return failures;
}

interface BeltNotesContext {
    belt_ids: readonly BeltId[];
    belts: readonly BeltConfig[];
    line_of: ReadonlyMap<number, BeltLine>;
    paths: ReadonlyMap<number, PlaceOnPath>;
    world: BuildWorld;
    copies: number;
    cut?: Cut;
    asksRate: (first: number, lane: number) => boolean;
    sharing_answer: ReadonlyMap<number, SharingValue>;
    lane_values?: ImportInputs["lane_values"];
    belt_overrides?: ImportInputs["belt_overrides"];
    notes: Notes;
}

/** Records unread and default notes for belt values that were not stated by the user. */
export function addBeltNotes({
    belt_ids, belts, line_of, paths, world, copies, cut, asksRate, sharing_answer, lane_values, belt_overrides, notes,
}: BeltNotesContext): void {
    belt_ids.forEach((b, belt_index) => {
        const row = belts[belt_index];
        for (const n of b.lines) {
            const line = line_of.get(n);
            if (!line) continue;
            notes.based(line.belt_type.basis, "belt-type", n);
            if (line.flow_direction && belt_overrides?.[n]?.flow_direction === undefined) {
                notes.based(line.flow_direction.basis, "flow-direction", n);
            }
            for (const p of line.pickups) {
                // a lane that a throttle empties has no end to note: it is asked its rate or, for a by-product, has an infinite end
                for (const lane of [1, 2] as const) {
                    if (asksRate(n, lane)) continue;
                    if (b.lane_lines !== null) {
                        const stated = lane_values?.[`${n}:${lane}`];
                        const row_index = b.lane_lines.indexOf(lane);
                        const carries = row_index >= 0 && row?.lanes[row_index]?.ingredient !== null;
                        if (stated?.lane_end !== undefined || (stated?.export_rate !== undefined && carries)) continue;
                    }
                    const place = paths.get(p.piece), end = laneEndsAtHeadOf(p, place)[lane - 1];
                    if (end === null) continue;
                    const { basis, value } = end;
                    const cut_end = cut !== undefined && value === "dead_end" && basis === "game"
                        && hasRemovedDownstreamActorOnEdgeEnd(world, world.piece(p.piece)!, place?.lanes[lane - 1] ?? lane, cut.removed_belt_pieces);
                    notes.based(cut_end ? "default" : basis, "lane-end", n, lane);
                }
            }
            ([1, 2] as const).forEach((lane) => {
                const { basis } = line.sharing[lane - 1];
                // A path in the paste cannot show how externally repeated copies will connect.
                if ((basis === "unread" || (copies > 1 && basis !== "default")) && !sharing_answer.has(n) && lane_values?.[`${n}:${lane}`]?.sharing === undefined) {
                    notes.based("unread", "sharing", n, lane);
                }
            });
        }
    });
}

/** Calculated flow direction of a belt's lines from geometry, or null when none is known. */
export function calculatedFlowDirectionOf(lines: readonly BeltLine[]): BeltConfig["flow_direction"] | null {
    const flow_values = lines.map(l => l.flow_direction).filter((f): f is Based<number | null> => f !== null).map(f => f.value);
    return (flow_values.length > 0 ? mergedOf<number | null>(flow_values, null) : null) as BeltConfig["flow_direction"] | null;
}

/** Calculated lane end from pickups and paths, or null when no pickups reach the line or an export rate is asked. */
export function calculatedPickupLaneEndOf(
    pickups: BeltLine["pickups"],
    paths: ReadonlyMap<number, PlaceOnPath>,
    physical: 1 | 2 | null,
    asked: boolean,
): LaneEndKind | null {
    if (pickups.length === 0 || asked) return null;
    if (physical === null) return "unknown";
    // a lane that no pickup reaches was held back by a hood before the first of them
    const lane_ends = pickups.flatMap(p => laneEndsAtHeadOf(p, paths.get(p.piece))[physical - 1]?.value ?? []);
    return lane_ends.length === 0 ? "dead_end" : mergedOf(lane_ends, "unknown");
}

/** Inferred lane sharing from geometry (optionally with an override or sharing answer per line), or null when omitted. */
export function resolvedLaneSharingOf(
    lines: readonly BeltLine[],
    physical: 1 | 2,
    copies: number,
    has_copy_offset: boolean,
    override?: (line: BeltLine) => SharingValue | undefined,
): SharingValue | null {
    const values = lines.map(l => {
        const entry = l.sharing[physical - 1];
        const inferred = (copies > 1 || has_copy_offset) && entry.basis !== "default";
        return override?.(l) ?? (inferred ? entry.value : null);
    });
    return values.length > 0 && values.every((v): v is SharingValue => v !== null) ? mergedOf(values, "shared") : null;
}

/** Belt lines left out with `no-item` where at least one lane was stated as empty (`item: null`). */
export function statedEmptyLinesOf(ids: Pick<BuildIds, "lines">, applied_lanes: ReadonlyMap<string, unknown>): Set<number> {
    const empty = new Set<number>();
    for (const l of ids.lines) {
        if (l.why !== "no-item") continue;
        if (applied_lanes.get(`${l.line}:1`) === null || applied_lanes.get(`${l.line}:2`) === null) empty.add(l.line);
    }
    return empty;
}

/** Note reason for an inserter left out because its belt end has its lanes stated as empty. */
export function statedEmptyInserterReason(
    end: "pickup" | "drop",
    ends: BuildGeometry["ends"][number] | undefined,
    line_of_piece: ReadonlyMap<number, number>,
    stated_empty_lines: ReadonlySet<number>,
): string | undefined {
    const target = end === "pickup" ? ends?.source : ends?.sink;
    const line = target?.target === "belt" ? line_of_piece.get(target.entity_number) : undefined;
    if (line === undefined || !stated_empty_lines.has(line)) return undefined;
    return end === "pickup"
        ? "left out: the belt it takes from has its lanes stated as empty."
        : "left out: the belt it drops onto has its lanes stated as empty.";
}
