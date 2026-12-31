/**
 * Checks where a stated physical or flow value contradicts what the blueprint itself proves.
 * A stated value that is merely unusual is not a contradiction.
 */
import { MAX_BELT_STACK_SIZE } from "../config/research-values";
import type { FactorioData } from "../data/factorio-data-types";
import { itemLabel, sameItem, type ItemRef } from "../data/item-ref";
import { own } from "../import/assemble-data";
import { burnerFuelsOf, canBurnFuel } from "../import/burner-fuels";
import { PHYSICAL_LANES, walkBeltLane } from "../import/flows-helpers";
import type { BuildGeometry } from "../import/geometry-paths";
import type { ImportBuild, ImportInputs, StatedContradiction } from "../import/outcome";
import { statedStackAt, type SingleItemFeeders } from "../import/single-item-lanes";
import type { BuildWorld } from "../import/world";

const listOf = (names: readonly string[]): string =>
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

const itemNameOf = (data: FactorioData) => (id: string): string => {
    const name = own(data.names?.item, id) ?? id.replace(/-/g, " ");
    return name.charAt(0).toLowerCase() + name.slice(1);
};

/**
 * Returns each stated value that contradicts what the blueprint proves:
 * - a lane stack size above 4, or above 1 on a lane fed only by single-item feeders;
 * - a lane item (or empty lane) against a proven feed onto that lane (excluding fuel lanes already rejected as a feed conflict);
 * - a fuel on a burner machine that its burner cannot burn.
 */
export function statedContradictionsOf(
    build: Pick<ImportBuild, "layout" | "machines" | "entities" | "questions" | "whole">,
    whole: {
        world: BuildWorld;
        geometry: BuildGeometry;
        singleItemFeeders: SingleItemFeeders;
        proven_lane_feeds: ReadonlyMap<string, readonly ItemRef[]>;
        offered_lane_answers: ReadonlyMap<string, readonly ItemRef[]>;
    },
    inputs: Pick<ImportInputs, "lane_values" | "machine_fuels">,
    data: FactorioData,
): StatedContradiction[] {
    const { lane_values, machine_fuels } = inputs;
    const contradictions: StatedContradiction[] = [];
    const nameOf = itemNameOf(data);

    if (lane_values !== undefined) {
        const held_ids = new Set(build.layout.held_back.belts.map(({ id }) => id));
        const walked_stacks = new Set((build.layout.walked_stack_lanes ?? []).map(({ line, lane }) => `${line}:${lane}`));
        const walked_items = new Set((build.layout.walked_item_lanes ?? []).map(({ line, lane }) => `${line}:${lane}`));
        const rejected_lanes = new Set(build.questions.filter(q => q.kind === "lane-item" && q.feed_conflict !== undefined).map(q => q.key));
        const active_lines = new Set(build.layout.lines
            .filter(line => line.belt !== null || held_ids.has(line.place) || line.pieces.length > 0
                || walked_items.has(`${line.first}:1`) || walked_items.has(`${line.first}:2`))
            .map(line => line.first));
        const line_of_piece = new Map(whole.geometry.lines.flatMap(line => line.pieces.map(piece => [piece, line.first] as const)));
        const pieces_of_line = new Map(whole.geometry.lines.map(line => [line.first, line.pieces]));
        const reachesCut = (first: number): boolean => {
            const pieces = pieces_of_line.get(first) ?? [];
            const seen = new Set<string>();
            let reached = false;
            for (const n of pieces) {
                const piece = whole.world.piece(n);
                if (piece === undefined) continue;
                for (const l of PHYSICAL_LANES) walkBeltLane(whole.world, piece, l, seen, (_, next) => {
                    const line = line_of_piece.get(next.entity_number);
                    if (line !== undefined && active_lines.has(line)) {
                        reached = true;
                        return false;
                    }
                });
                if (reached) return true;
            }
            return false;
        };
        for (const line of build.layout.lines) {
            const has_stack_row = line.belt !== null || held_ids.has(line.place);
            const in_section = build.whole === undefined || active_lines.has(line.first) || reachesCut(line.first);
            for (const lane of [1, 2] as const) {
                const key = `${line.first}:${lane}`;
                if (has_stack_row || walked_stacks.has(key)) {
                    const stack_size = statedStackAt(lane_values, line.first, lane);
                    if (stack_size !== undefined) {
                        if (stack_size > MAX_BELT_STACK_SIZE) {
                            contradictions.push({
                                entity_number: line.first,
                                lane,
                                field: "stack_size",
                                value: stack_size,
                                reason: `Belt ${line.place}, lane ${lane} is stated with stacks of ${stack_size}, which is more than the game's largest belt stack of ${MAX_BELT_STACK_SIZE}.`,
                            });
                        } else if (stack_size > 1) {
                            const feeders = whole.singleItemFeeders(line.first, lane);
                            if (feeders !== null) {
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
                    }
                }
                if (!in_section || rejected_lanes.has(`lane-item:${key}`)) continue;
                const stated_item = lane_values[key]?.item;
                if (stated_item === undefined) continue;
                const offered = whole.offered_lane_answers.get(key);
                if (stated_item !== null && offered?.some(item => sameItem(item, stated_item))) continue;
                const proven = whole.proven_lane_feeds.get(key);
                if (proven === undefined || proven.length === 0) continue;
                const differing = stated_item === null ? proven : proven.filter(item => !sameItem(item, stated_item));
                if (differing.length === 0) continue;
                const dropped = listOf(differing.map(item => itemLabel(item, nameOf)));
                const stated_text = stated_item === null ? "as empty" : `as ${itemLabel(stated_item, nameOf)}`;
                contradictions.push({
                    entity_number: line.first,
                    lane,
                    field: "item",
                    value: stated_item,
                    reason: `Belt ${line.place}, lane ${lane} is stated ${stated_text}, but the build puts ${dropped} onto it.`,
                });
            }
        }
    }

    if (machine_fuels !== undefined) {
        const entity_of_machine = new Map(build.entities.flatMap(({ entity_number, row }) =>
            row?.list === "machines" ? [[row.id, entity_number] as const] : []));
        for (const machine of build.machines) {
            const entity_number = entity_of_machine.get(machine.id);
            if (entity_number === undefined) continue;
            const fuel = machine_fuels[entity_number];
            if (fuel === undefined || machine.prototype === undefined) continue;
            const allowed = burnerFuelsOf(data, machine.prototype);
            if (allowed.length === 0 || canBurnFuel(allowed, fuel)) continue;
            contradictions.push({
                entity_number,
                field: "fuel",
                value: fuel,
                reason: `Machine ${machine.id} cannot burn ${itemLabel(fuel, nameOf)}.`,
            });
        }
    }

    return contradictions;
}
