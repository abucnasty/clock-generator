type WiringKind = "inserter" | "drill";

export const WIRING_DETAILS_OPEN_LIMIT = 6;

export function wiringGroupCount(kind: WiringKind, count: number): string {
    return `${count} ${kind}${count === 1 ? "" : "s"}`;
}

export const endpointKindOf = (label: string): string => label.replace(/ \d+$/, "");

function endsText(ends: ReadonlySet<string>): string {
    const labels = [...ends];
    const machines = labels.filter(label => endpointKindOf(label) === "Machine");
    const names = machines.length > 1 ? ["machines", ...labels.filter(label => endpointKindOf(label) !== "Machine")] : labels;
    if (names.length <= 2) return names.join(" and ");
    const last = names.length === 3 ? names[2] : `${names.length - 2} more`;
    return `${names[0]}, ${names[1]} and ${last}`;
}

/**
 * The count and the transfers a combinator controls. Group routes by source kind so mixed pickups and drops stay
 * distinct. Name the belts and containers, and group repeated machines whose individual numbers are in the details.
 */
export function wiringGroupSummary(
    kind: WiringKind,
    count: number,
    moves: readonly { from?: string; to?: string }[],
): string {
    const groups = new Map<string, { from: Set<string>; to: Set<string> }>();
    for (const { from, to } of moves) {
        if (to === undefined || (kind === "inserter" && from === undefined)) continue;
        const key = from === undefined ? "" : endpointKindOf(from);
        const group = groups.get(key) ?? { from: new Set<string>(), to: new Set<string>() };
        if (from !== undefined) group.from.add(from);
        group.to.add(to);
        groups.set(key, group);
    }
    const routes = [...groups.values()].slice(0, 2).map(group =>
        group.from.size === 0 ? `into ${endsText(group.to)}` : `${endsText(group.from)} → ${endsText(group.to)}`);
    const remaining = groups.size - routes.length;
    if (remaining > 0) routes.push(`${remaining} more ${remaining === 1 ? "route" : "routes"}`);
    return [wiringGroupCount(kind, count), ...routes].join(" · ");
}
