/**
 * Stated belt direction and lane supply, secondary setpoint, end and sharing overrides, their pre-flow drill checks,
 * belt-value notes, and the calculated values beside stated ones for Reset in the layout editor.
 */
import type { BeltConfig } from "../config";
import { hasRemovedDownstreamActorOnEdgeEnd, mergedOf, type Cut, type Notes } from "./assemble-data";
import type { LeftOutReason } from "./flows-helpers";
import { laneEndsAtHeadOf, type Based, type BeltLine, type BuildGeometry, type PlaceOnPath } from "./geometry-paths";
import type { BeltId } from "./ids";
import type { CalculatedBeltValues, ImportInputs, SHARING_ANSWERS } from "./outcome";
import type { BuildWorld } from "./world";

type LaneEndKind = "dead_end" | "infinite" | "unknown";
type SharingValue = (typeof SHARING_ANSWERS)[number];

/**
 * Why belt or lane statements on a physically eligible drill belt leave the drill out, or null when they allow it.
 * Mirrors `drillBeltProblems` before flows run: the drill fills lane 2 so lane 2 counts as carrying unless stated empty,
 * while lane 1 is empty unless stated with an item. Statements never admit a physically refused drill or turn a tile.
 */
export function drillBeltStatementReason(
    line_first: number,
    lane_values: ImportInputs["lane_values"],
    belt_overrides: ImportInputs["belt_overrides"],
): LeftOutReason | null {
    const flow = belt_overrides?.[line_first]?.flow_direction;
    const lane1 = lane_values?.[`${line_first}:1`];
    const lane2 = lane_values?.[`${line_first}:2`];
    const lane2_carries = lane2?.item !== null;
    const lane1_carries = lane1?.item !== undefined && lane1.item !== null;
    if (lane2_carries && lane2?.supply_rate !== undefined) return "belt-other-supply";
    if (flow !== undefined && flow !== 4) return "onto-belt";
    const lane2_end = lane2_carries && lane2?.export_rate !== undefined ? "infinite" : lane2?.lane_end;
    if (lane2_end !== undefined && lane2_end !== "dead_end") return "onto-belt";
    const lane1_end = lane1_carries && lane1?.export_rate !== undefined ? "infinite" : lane1?.lane_end;
    if (lane1_end !== undefined && lane1_end !== "dead_end") return "onto-belt";
    return null;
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

interface CalculatedBeltsContext {
    entries: readonly { belt_id: Pick<BeltId, "lines" | "first_line" | "lane_lines">; row: BeltConfig }[];
    geometry: BuildGeometry;
    paths: ReadonlyMap<number, PlaceOnPath>;
    copies: number;
    asksRate: (first: number, lane: number) => boolean;
    by_products: ReadonlySet<string>;
    lane_values?: ImportInputs["lane_values"];
    belt_overrides?: ImportInputs["belt_overrides"];
}

/**
 * Calculated flow direction, lane ends and sharing beside stated ones, for Reset in the layout editor.
 * Returns undefined when no belt line has a stated direction, end, carrying secondary setpoint or sharing.
 */
export function calculatedBeltsOf({
    entries, geometry, paths, copies, asksRate, by_products, lane_values, belt_overrides,
}: CalculatedBeltsContext): CalculatedBeltValues[] | undefined {
    if (lane_values === undefined && belt_overrides === undefined) return undefined;
    const line_of = new Map(geometry.lines.map(line => [line.first, line]));
    const result: CalculatedBeltValues[] = [];

    for (const { belt_id, row } of entries) {
        const lines = belt_id.lines.map(n => line_of.get(n)).filter((l): l is NonNullable<typeof l> => l !== undefined);
        const pickups = lines.flatMap(l => l.pickups);
        const stated_flow = belt_overrides?.[belt_id.first_line]?.flow_direction;
        const flow_direction = stated_flow !== undefined ? calculatedFlowDirectionOf(lines) : undefined;

        const lane_end: Partial<Record<1 | 2, LaneEndKind | null>> = {};
        const sharing: Partial<Record<1 | 2, SharingValue | null>> = {};
        let has_lane_end = false;
        let has_sharing = false;

        if (belt_id.lane_lines !== null) {
            for (let index = 0; index < row.lanes.length; index += 1) {
                const lane_row = row.lanes[index];
                const physical = belt_id.lane_lines[index];
                if (physical === undefined) continue;
                const stated = lane_values?.[`${belt_id.first_line}:${physical}`];
                if (stated === undefined) continue;

                if (stated.lane_end !== undefined || (stated.export_rate !== undefined && lane_row.ingredient !== null)) {
                    const is_by_product = lines.some(l => by_products.has(`${l.first}:${physical}`));
                    const asked = lines.some(l => asksRate(l.first, physical));
                    const calculated = is_by_product ? "infinite" : calculatedPickupLaneEndOf(pickups, paths, physical, asked);
                    if (stated.lane_end !== undefined || calculated !== null) {
                        lane_end[physical] = calculated;
                        has_lane_end = true;
                    }
                }

                if (stated.sharing !== undefined) {
                    const asked_sharing = copies > 1 && lines.some(l => l.sharing[physical - 1].basis === "default");
                    if (!asked_sharing) {
                        sharing[physical] = resolvedLaneSharingOf(lines, physical, copies, geometry.copy_offset.value !== null);
                        has_sharing = true;
                    }
                }
            }
        }

        if (stated_flow !== undefined || has_lane_end || has_sharing) {
            result.push({
                line: belt_id.first_line,
                ...(stated_flow !== undefined && { flow_direction }),
                ...(has_lane_end && { lane_end }),
                ...(has_sharing && { sharing }),
            });
        }
    }

    return result.length === 0 ? undefined : result.sort((a, b) => a.line - b.line);
}
