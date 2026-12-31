/**
 * Checks where a stated physical value contradicts what the blueprint itself proves.
 * A stated value that is merely unusual is not a contradiction.
 */
import { MAX_BELT_STACK_SIZE } from "../config/research-values";
import type { ImportBuild, ImportInputs, StatedContradiction } from "../import/outcome";
import { statedStackAt, type SingleItemFeeders } from "../import/single-item-lanes";

const listOf = (names: readonly string[]): string =>
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/**
 * Returns each stated lane stack size above the game's maximum of 4, or greater than 1 on a lane whose every upstream
 * feeder in the blueprint lays single items. Checked on lines that have a lane-mapped row, a held-back row, or a rowless
 * lane read by the output-line walk.
 */
export function statedContradictionsOf(
    build: Pick<ImportBuild, "layout">,
    singleItemFeeders: SingleItemFeeders,
    lane_values: ImportInputs["lane_values"],
): StatedContradiction[] {
    if (lane_values === undefined) return [];
    const held_ids = new Set(build.layout.held_back.belts.map(({ id }) => id));
    const walked_stacks = new Set((build.layout.walked_stack_lanes ?? []).map(({ line, lane }) => `${line}:${lane}`));
    const contradictions: StatedContradiction[] = [];
    for (const line of build.layout.lines) {
        const has_row = (line.belt !== null && line.lane_lines !== null) || held_ids.has(line.place);
        for (const lane of [1, 2] as const) {
            if (!has_row && !walked_stacks.has(`${line.first}:${lane}`)) continue;
            const stack_size = statedStackAt(lane_values, line.first, lane);
            if (stack_size === undefined) continue;
            if (stack_size > MAX_BELT_STACK_SIZE) {
                contradictions.push({
                    entity_number: line.first,
                    lane,
                    field: "stack_size",
                    value: stack_size,
                    reason: `Belt ${line.place}, lane ${lane} is stated with stacks of ${stack_size}, which is more than the game's largest belt stack of ${MAX_BELT_STACK_SIZE}.`,
                });
                continue;
            }
            if (stack_size <= 1) continue;
            const feeders = singleItemFeeders(line.first, lane);
            if (feeders === null) continue;
            const verb = feeders.length === 1 ? "feeds it, which lays" : "feed it, which lay";
            contradictions.push({
                entity_number: line.first,
                lane,
                field: "stack_size",
                value: stack_size,
                reason: `Belt ${line.place}, lane ${lane} is stated with stacks of ${stack_size}, but only ${listOf(feeders)} ${verb} single items.`,
            });
        }
    }
    return contradictions;
}
