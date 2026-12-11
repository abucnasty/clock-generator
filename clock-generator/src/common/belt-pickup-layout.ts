/** Physical pickup layouts calibrated by the belt experiments. Supply motion is a separate setting. */
export const BELT_PICKUP_LAYOUTS = [
    "side-straight", "side-entrance", "side-exit", "front-entrance", "front-exit", "over-hood-exit", "bend-right-upstream", "front-straight-end",
] as const;
export type BeltPickupLayout = typeof BELT_PICKUP_LAYOUTS[number];

export function pickupLengthForLayout(layout: BeltPickupLayout): 0.5 | 1 {
    return layout === "side-straight" || layout === "bend-right-upstream" || layout === "front-straight-end" ? 1 : 0.5;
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
};

/** Geometry defaults are safe only for an ordinary straight belt. Underground layouts must be named. */
export function pickupLayoutProblem(source: {pickup_layout?: BeltPickupLayout; pickup_length?: number; near_lane?: number}): string | null {
    if (source.pickup_layout && !BELT_PICKUP_LAYOUTS.includes(source.pickup_layout)) return "Unknown pickup layout.";
    if (source.pickup_layout === "bend-right-upstream" && source.near_lane !== 1) return "Right-bend upstream pickups use lane 1 first.";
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
 * the ordinary 60/256-tile lane offset gives radii 188 and 68 units. Factorio floors their arc lengths
 * to 295 and 106 units (recorded in 2.1.21). pickup_length remains the tile/layout marker, not either arc.
 */
export function pickupLaneLength(layout: BeltPickupLayout, lane: number, exposed_length = pickupLengthForLayout(layout)): number {
    if (layout === "bend-right-upstream") return (lane === 1 ? 295 : 106) / 256;
    return exposed_length;
}
