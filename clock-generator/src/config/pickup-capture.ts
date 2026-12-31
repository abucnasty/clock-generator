import { z } from "zod";
import { BELT_PICKUP_LAYOUTS, BeltPickupLayout, isBendPickup, pickupLengthForLayout, pickupLayoutProblem, type PickupLaneLine } from "../common/belt-pickup-layout";
import type { LaneEnd } from "../entities/traits/lane-facts";
import { beltPickupCalibrationOf } from "../entities/inserter/metadata/inserter-spec";
import { OUT_OF_SCOPE, sideLoadedPickupRefusal } from "./errors";
import { endGiverOf, laneOf } from "./stated-lane";

/** A positive model declaration is required before imported pickup data can drive a simulation. */
export const BeltPickupCaptureSchema = z.discriminatedUnion("status", [
    z.object({
        status: z.literal("supported").describe("The generator supports this pickup."),
        model: z.literal("belt").describe("The model of the pickup: belt."),
        model_version: z.union([z.literal(1), z.literal(2), z.literal(4)]).describe("The version of the pickup model."),
        entity_type: z.enum(["transport-belt", "underground-belt"]).describe("The type of the belt at the pickup."),
        entity_name: z.string().optional().describe("The prototype name of the belt at the pickup."),
        mirrored: z.literal(true).optional().describe("The inserter that takes from the upstream side of a right bend is mirrored."),
    }),
    z.object({
        status: z.enum(["unsupported", "unclassified"]).describe("The generator does not support this pickup, or the capture did not classify it."),
        entity_type: z.string().optional().describe("The type of the entity at the pickup."),
        entity_name: z.string().optional().describe("The prototype name of the entity at the pickup."),
        reason: z.string().describe("Why the generator does not support the pickup."),
    }),
]);

export const FrontEndSupplySchema = z.enum(["kept_fed", "moving", "drained"]);

export type PickupSource = {
    type: string;
    id: number;
    pickup_capture?: z.infer<typeof BeltPickupCaptureSchema>;
    pickup_length?: number;
    pickup_layout?: BeltPickupLayout;
    near_lane?: number;
    pickup_lane_lines?: readonly PickupLaneLine[];
    front_end_supply?: z.infer<typeof FrontEndSupplySchema>;
    path_position?: { "1"?: number; "2"?: number };
    /** Only a side-loaded pickup has these: they are refused (see pickupScopeProblem) */
    pickup_supply?: unknown;
    pickup_merge?: unknown;
};

/** Capture reasons the Sidecar gives for what is out of scope, and why it is */
const OUT_OF_SCOPE_CAPTURES: Readonly<Record<string, string>> = {
    "side-loaded": OUT_OF_SCOPE.side_loaded_pickup,
    "splitter": OUT_OF_SCOPE.splitter_pickup,
};

const object = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** A pickup with a layout and no length gets the layout's length; a half-tile span cannot recover its approach. */
function normalizeSource(source: Record<string, unknown>): Record<string, unknown> {
    const layout = source.pickup_layout;
    if (typeof layout === "string" && BELT_PICKUP_LAYOUTS.includes(layout as BeltPickupLayout)
        && source.pickup_length === undefined) return {...source, pickup_length: pickupLengthForLayout(layout as BeltPickupLayout)};
    return source;
}

/** The capture version of a right bend's upstream pickup that did not name its physical lines */
const BEND_WITHOUT_LINES_VERSION = 3;

/**
 * A right bend's upstream pickup of an older build does not name the physical lines of its lanes. Its lane 1 was always
 * the bend's line 1, so it gets the lines in that order and the capture version of a bend that names them. A pickup that
 * is not exactly of that form stays as it is, for the checks to refuse.
 */
function withBendLines(source: Record<string, unknown>, belts: unknown): Record<string, unknown> {
    const capture = source.pickup_capture;
    if (source.pickup_layout !== "bend-right-upstream" || source.pickup_lane_lines !== undefined || source.near_lane !== 1) return source;
    const captured = object(capture) && capture.status === "supported" && capture.model === "belt"
        && capture.model_version === BEND_WITHOUT_LINES_VERSION && capture.entity_type === "transport-belt";
    if (capture !== undefined && !captured) return source;
    const belt = Array.isArray(belts) ? belts.find(it => object(it) && it.id === source.id) : undefined;
    const lane_count = object(belt) && Array.isArray(belt.lanes) ? belt.lanes.length : 2;
    return { ...source, pickup_lane_lines: [1, 2].slice(0, lane_count), ...(captured && { pickup_capture: { ...capture, model_version: 4 } }) };
}

/** The belt source of an inserter as this version writes it: `belts` are those of the same build or recording */
export function currentPickupSource(source: Record<string, unknown>, belts: unknown): Record<string, unknown> {
    return source.type === "belt" ? withBendLines(normalizeSource(source), belts) : source;
}

/** Give every belt pickup the length of its layout and a bend its physical lines, before defaults. */
export function normalizePickupCaptureConfig(value: unknown): unknown {
    if (!object(value) || !Array.isArray(value.inserters)) return value;
    // Layout can supply length, but length cannot recover an underground layout.
    const inserters = value.inserters.map(entry => {
        if (!object(entry) || !object(entry.source)) return entry;
        const source = currentPickupSource(entry.source, value.belts);
        return source === entry.source ? entry : {...entry, source};
    });
    return {...value, inserters};
}

/** Whether the import recorded the inserter of this pickup as mirrored */
export const isMirroredPickup = ({ pickup_capture }: Pick<PickupSource, "pickup_capture">): boolean =>
    pickup_capture?.status === "supported" && pickup_capture.mirrored === true;

/** A supported declaration still needs the matching model inputs; provenance alone is not a supply model. */
export function pickupCaptureProblem(source: PickupSource): string | null {
    if (source.type !== "belt" || source.pickup_capture === undefined) return null;
    const capture = source.pickup_capture;
    if (capture.status === "unsupported") {
        const captured = `Pickup captured as unsupported (${capture.entity_type && capture.entity_type !== capture.reason ? capture.entity_type + ": " : ""}${capture.reason})`;
        const out_of_scope = Object.prototype.hasOwnProperty.call(OUT_OF_SCOPE_CAPTURES, capture.reason) ? OUT_OF_SCOPE_CAPTURES[capture.reason] : undefined;
        // what is out of scope stays refused: no capture or update of the mod makes it supported
        if (out_of_scope !== undefined) return `${captured}: ${out_of_scope}.`;
        return `${captured}. A supported model and a new capture are required before generation. Rebuild the pickup as a supported one in Factorio, then paste the blueprint again.`;
    }
    if (capture.status !== "supported") {
        return "Pickup classification was not captured. Paste the blueprint of the build again before generation; geometry defaults cannot establish support.";
    }
    // a two-stream capture of a development Sidecar: the merge it modelled is out of scope, not awaiting an update
    if ((capture.model as string) === "turbo-two-stream") return sideLoadedPickupRefusal("pickup_capture.model");
    if (![1, 2, 4].includes(capture.model_version) || capture.model !== "belt") {
        return "This pickup capture model is not supported by this engine. Update the generator before importing it.";
    }
    if (capture.model_version === 1 && capture.entity_type === "underground-belt") {
        return "Pickup layout was not captured. Paste the blueprint of the build again before generation.";
    }
    const at_bend = isBendPickup(source.pickup_layout);
    if (at_bend !== (capture.model_version === 4) || (at_bend && capture.entity_type !== "transport-belt")) {
        return "Bend pickup capture needs matching physical lines and a bend layout.";
    }
    if (capture.model_version >= 2 && !source.pickup_layout) return "Supported pickup capture needs an explicit layout. Paste the blueprint of the build again.";
    const layout_problem = pickupLayoutProblem(source);
    if (layout_problem) return layout_problem;
    const length = source.pickup_length ?? (source.pickup_layout ? pickupLengthForLayout(source.pickup_layout) : 1);
    if ((capture.entity_type !== "transport-belt" && capture.entity_type !== "underground-belt")
        || length !== (capture.entity_type === "underground-belt" ? 0.5 : 1)
        || (source.near_lane !== 1 && source.near_lane !== 2)) {
        return "Supported pickup capture needs matching physical geometry and an explicit preferred lane. Paste the blueprint of the build again.";
    }
    return null;
}

const isCapturedOutOfScope = ({ pickup_capture }: PickupSource): boolean =>
    pickup_capture?.status === "unsupported" && Object.prototype.hasOwnProperty.call(OUT_OF_SCOPE_CAPTURES, pickup_capture.reason);

/**
 * Source declarations that the engine cannot simulate.
 */
export function pickupScopeProblem(source: PickupSource): string | null {
    if (source.type !== "belt") return null;
    if (source.pickup_supply !== undefined) return sideLoadedPickupRefusal("pickup_supply");
    if (source.pickup_merge !== undefined) return sideLoadedPickupRefusal("pickup_merge");
    if (source.pickup_layout === "front-straight-end") {
        // no supply makes this pickup supported, so its capture is the reason to give
        if (isCapturedOutOfScope(source)) return null;
        switch (source.front_end_supply) {
            case "kept_fed": return null;
            case "moving": return "A front pickup from an under-fed belt lane is unsupported.";
            case "drained": return "A front pickup from a drained belt lane is unsupported.";
            default: return "Choose kept-fed supply for this front pickup.";
        }
    }
    if (source.front_end_supply !== undefined) return "Front-end supply requires a front pickup at a straight belt end.";
    return null;
}

/** What the end of a lane is judged by */
interface JudgedLane {
    ingredient?: unknown;
    lane_end?: { kind: LaneEnd["kind"] };
    consumption_per_second?: number;
}

/**
 * The end of each lane of a belt as a pickup is judged: the stated one. Without one, a lane with a consumption has an
 * infinite end, an empty lane beside a lane with an item has the end of that lane, and any other lane is a dead end.
 */
export function pickupLaneEnds(lanes: readonly JudgedLane[]): LaneEnd["kind"][] {
    // a draft can leave the item out: that lane is empty here
    const stated = lanes.map(lane => laneOf({ ...lane, ingredient: lane.ingredient || null }));
    return stated.map((_, index) => {
        const { end } = stated[endGiverOf(stated, index)];
        return end === "not_stated" ? "dead_end" : end === "secondary_setpoint" ? "infinite" : end;
    });
}

/**
 * Match the lane ends of the config, before a backing-up run can change their effective motion. The hand of an
 * inserter other than the legendary stack inserter is judged by the lookup of its recordings (inserter-scope.ts, cellOfFacts).
 */
export function frontEndPickupProblem(
    inserter: { source: PickupSource; prototype?: string; quality?: string; stack_size?: number },
    belt: { type?: string; lanes: readonly (JudgedLane & { stack_size: number })[] } | undefined,
): string | null {
    const { source } = inserter;
    if (source.type !== "belt" || source.pickup_layout !== "front-straight-end") return null;
    const layout_problem = pickupLayoutProblem(source);
    if (layout_problem) return layout_problem;
    if (belt?.type !== "turbo-transport-belt") return "This front pickup requires a turbo belt.";
    if (belt.lanes.length !== 2 || pickupLaneEnds(belt.lanes).some(end => end !== "dead_end")) return "Both lanes must have a dead end.";
    if (belt.lanes.some(lane => lane.stack_size !== 4)) return "This front pickup requires stacks of four on both belt lanes.";
    const calibration = beltPickupCalibrationOf(inserter);
    if (calibration !== null && (inserter.stack_size ?? calibration.hand_size) !== calibration.hand_size) return frontEndHandProblem(calibration.hand_size);
    return null;
}

/** The refusal of a pickup at the end of a straight belt for a hand that was not recorded there. The core says the same (front_end_hand_refusal) */
export const frontEndHandProblem = (hand: number): string => `This front pickup requires a hand of ${hand}.`;

export function pickupProblemOf(id: number, source: PickupSource, problem: string): string {
    return source.pickup_layout === "front-straight-end" || source.front_end_supply !== undefined
        ? `Inserter ${id}, Belt ${source.id}. ${problem}`
        : `Inserter ${id}: ${problem}`;
}

export function assertPickupCaptureSupported(id: number, source: PickupSource): void {
    const problem = pickupScopeProblem(source) ?? pickupCaptureProblem(source);
    if (problem) throw new Error(pickupProblemOf(id, source, problem));
}

/** The refusal of a pickup that is out of scope, named in the config or captured as such; null for any other */
export function pickupOutOfScopeProblem(source: PickupSource): string | null {
    const named = pickupScopeProblem(source);
    if (named !== null) return named;
    return source.type === "belt" && isCapturedOutOfScope(source) ? pickupCaptureProblem(source) : null;
}
