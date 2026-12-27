/** Physical pickup layouts calibrated by the belt experiments. Supply motion is a separate setting. */
export const BELT_PICKUP_LAYOUTS = [
    "side-straight", "side-entrance", "side-exit", "front-entrance", "front-exit", "over-hood-exit", "bend-right-upstream", "front-straight-end",
    "bend-right-open-side", "bend-right-terminal", "bend-left-upstream", "bend-left-open-side", "bend-left-terminal",
] as const;
export type BeltPickupLayout = typeof BELT_PICKUP_LAYOUTS[number];

export type PickupLaneLine = 1 | 2;

type PickupGeometry = {
    pickup_layout?: BeltPickupLayout;
    pickup_length?: number;
    near_lane?: number;
    pickup_lane_lines?: readonly PickupLaneLine[];
};

/** Whether a pickup is at a bend, where each configured lane names its physical line (`pickup_lane_lines`) */
export function isBendPickup(layout?: string): boolean {
    return layout?.startsWith("bend-") === true;
}

export function pickupLengthForLayout(layout: BeltPickupLayout): 0.5 | 1 {
    return layout === "side-straight" || layout.startsWith("bend-") || layout === "front-straight-end" ? 1 : 0.5;
}

export const BELT_PICKUP_LAYOUT_LABELS: Record<BeltPickupLayout, string> = {
    "side-straight": "Straight belt — side pickup",
    "side-entrance": "Underground entrance — side pickup",
    "side-exit": "Underground exit — side pickup",
    "front-entrance": "Underground entrance — front pickup",
    "front-exit": "Underground exit — front pickup",
    "over-hood-exit": "Underground exit — over the hood",
    "bend-right-upstream": "Right bend — upstream pickup",
    "front-straight-end": "Straight belt end — front pickup",
    "bend-right-open-side": "Right bend — side pickup",
    "bend-right-terminal": "Right bend end — front pickup",
    "bend-left-upstream": "Left bend — upstream pickup",
    "bend-left-open-side": "Left bend — side pickup",
    "bend-left-terminal": "Left bend end — front pickup",
};

/** Whether the physical lines are wrong by themselves, whatever the layout and the belt: none, more than two, or one twice */
export function malformedPickupLines(lines: readonly PickupLaneLine[] | undefined): boolean {
    return lines !== undefined && (lines.length === 0 || lines.length > 2 || lines.some(line => line !== 1 && line !== 2) || new Set(lines).size !== lines.length);
}

/** Geometry defaults are safe only for an ordinary straight belt. Underground layouts must be named. */
export function pickupLayoutProblem(source: PickupGeometry, lane_count?: number): string | null {
    if (source.pickup_layout && !BELT_PICKUP_LAYOUTS.includes(source.pickup_layout)) return "Unknown pickup layout.";
    if (isBendPickup(source.pickup_layout)) {
        const lines = source.pickup_lane_lines;
        if (lines === undefined || malformedPickupLines(lines) || (lane_count !== undefined && lines.length !== lane_count)) {
            return "Choose a distinct physical line for each configured bend lane.";
        }
        const first = lines.indexOf(1);
        if (source.near_lane !== (first < 0 ? 1 : first + 1)) return "The bend pickup's preferred lane must match its physical line.";
    } else if (source.pickup_lane_lines !== undefined) {
        return "Physical lines can only be set for a bend pickup.";
    }
    if (source.pickup_layout === "front-straight-end" && source.near_lane !== 1 && source.near_lane !== 2) {
        return "Choose lane 1 or 2 for a front pickup at a straight belt end.";
    }
    const length = source.pickup_length ?? (source.pickup_layout ? pickupLengthForLayout(source.pickup_layout) : 1);
    if (!source.pickup_layout) return length === 1 ? null : "Choose the underground pickup layout; half-tile reach alone does not identify the approach.";
    if (length !== pickupLengthForLayout(source.pickup_layout)) return "Pickup layout and exposed length disagree.";
    return null;
}

/**
 * Exposed transport line by lane. The right bend is a quarter circle around the upstream-left corner:
 * a lane offset of 0.235 tile gives radii of 188.16 and 67.84 units. Factorio floors their arc lengths
 * to 295 and 106 units (recorded). pickup_length remains the tile/layout marker, not either arc.
 */
export function pickupLaneLength(layout: BeltPickupLayout, lane: number, exposed_length: number = pickupLengthForLayout(layout)): number {
    if (layout.startsWith("bend-")) return ((layout.startsWith("bend-right-") === (lane === 1)) ? 295 : 106) / 256;
    return exposed_length;
}

/**
 * Whether a lane of the belt ends before the pickup, so that the inserter takes nothing from it: the pickup's path position
 * names the other lane alone
 */
export function laneEndsBeforePickup(source: { path_position?: { "1"?: number; "2"?: number } }, lane: number): boolean {
    return source.path_position !== undefined && source.path_position[lane === 1 ? "1" : "2"] === undefined;
}

/** The configured lane's full path, measured on the physical line it represents. */
export function configuredPickupLaneLength(source: PickupGeometry, lane: number): number {
    return pickupLaneLength(source.pickup_layout ?? "side-straight", source.pickup_lane_lines?.[lane - 1] ?? lane, source.pickup_length);
}
