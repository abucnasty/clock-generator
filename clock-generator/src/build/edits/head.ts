/** The edits of what a build states beside its entities */
import type { ConfigOverrides } from "../../config/schema";
import type { ImportUnit } from "../../import/outcome";
import type { StoredBuild } from "../build";
import { isEmpty, unchanged, type LayoutEdit } from "./records";
import { refused } from "./refusals";
import { withFields } from "./standing";
import { oneOf, wholeFrom, yesOrNo } from "./takers";

/** The Advanced settings by the names that a configuration has for them */
export type AdvancedSettings = Pick<ConfigOverrides, "terminal_swing_count" | "search_for_fewer_wake_ups" | "judged_start">;

/** States these Advanced settings and no others */
export function setAdvanced({ terminal_swing_count, search_for_fewer_wake_ups, judged_start }: AdvancedSettings): LayoutEdit {
    return build => {
        if (terminal_swing_count !== undefined && wholeFrom(1)(terminal_swing_count) === undefined) return refused("wrong-value", [], { reason: "Enter a whole number of output swings above zero." });
        const settings = [[search_for_fewer_wake_ups, yesOrNo], [judged_start, oneOf("cold", "backpressure")]] as const;
        if (settings.some(([value, taker]) => value !== undefined && taker(value) === undefined)) return refused("wrong-value", []);
        const stated = { terminal_swing_count, search_for_fewer_wake_ups, judged_start };
        const advanced = withFields({}, { setpoint_swing_count: stated.terminal_swing_count, search_for_fewer_wake_ups, judged_start });
        return { ...unchanged(build), build: { ...build, head: withFields(build.head, { advanced: isEmpty(advanced) ? undefined : advanced }) } };
    };
}

/**
 * The build whose section names every entity of each unit that it names one of. The meaning stays the same, and when an edit
 * removes one of them, the rest of the unit stays chosen. `units` are those of the read.
 */
export function withWholeSection(build: StoredBuild, units: readonly ImportUnit[]): StoredBuild {
    const { section } = build.head;
    if (section?.entities === undefined || section.entities.length === 0) return build;
    const named = new Set(section.entities);
    for (const { machines, drills, chests, inserters } of units) {
        const unit = [...machines, ...drills, ...chests, ...inserters];
        if (unit.some(number => section.entities!.includes(number))) for (const number of unit) named.add(number);
    }
    return { ...build, head: { ...build.head, section: { ...section, entities: [...named].sort((a, b) => a - b) } } };
}
