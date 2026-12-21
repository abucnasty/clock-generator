import { sameItem } from "../../data/item-ref";
import { type ItemRef } from "../../data/item-ref";
import { plannedOutputLinesOf, endsOfDrops } from "../../config/output-lines-plan";
import { copySpacingOf, outputBeltGeometry } from "../../config/output-belt";
import type { Config } from "../../config/schema";
import type { InserterConfig } from "../../config";
import { Belt } from "../../entities/belt/belt";
import { BeltSpeed, beltSpeedOf, laneStackFor } from "../../entities/belt/belt-speed";
import { JoinModel, type JoinLayout } from "../../entities/belt/join/join-model";
import { GAP, LOADER_TAKE_POSITION, STEP } from "../../entities/belt/join/join-rules";
import { outputInserterIdsOf, outputLineDropKey, outputLineOf, type OutputLineDrop } from "../../entities/belt/join/output-line";
import { laneKey } from "../../entities/traits/lane";
import type { OutputLane } from "../../data-types/planner-facts";
import { dropSpotLaneOf } from "../../common/belt-drop-spot";

/** Until a stack can clear the landing reach, a side load, split or loader cannot shorten a hand's free cadence. */
function retainsDrops(layout: JoinLayout, drop: OutputLineDrop): boolean {
    const lines = new Map(layout.lines.map(line => [line.id, line]));
    const visited = new Set<string>();
    let distance = drop.spot;
    let line = lines.get(drop.line);
    while (line !== undefined && !visited.has(line.id)) {
        if (line.end === "loader") return distance >= GAP + STEP + LOADER_TAKE_POSITION;
        if (line.feeds === undefined) return distance >= GAP + STEP;
        visited.add(line.id);
        line = lines.get(line.feeds);
        if (line !== undefined) distance += line.length;
    }
    return false;
}

function routedDrops(config: Config) {
    if (config.output_lines !== undefined) {
        const planned = plannedOutputLinesOf(config);
        if (planned === null) return null;
        // Preflight is eligibility. Check the model and keep fallback drops in the local model.
        new JoinModel(planned.line.layout);
        return { ...planned, local: true, one_copy: planned.line.copies === 1 };
    }
    if (config.output_belt === undefined) return null;
    const line = outputLineOf(config);
    if (line === null) return null;
    const ids = outputInserterIdsOf(config);
    const all_modelled = config.inserters.every(({ sink, id }, at) => !ids.includes(id ?? at + 1) ||
        (sink.type === "belt" && sink.drop === undefined && config.belts.some(belt =>
            belt.id === sink.id && belt.type === "turbo-transport-belt" && belt.lanes.every(lane => lane.stack_size === 4))));
    if (!all_modelled) return null;
    const geometry = outputBeltGeometry(config.output_belt, copySpacingOf(config.setpoint.copy_offset) ?? 0);
    const one_copy = geometry.drops.every(drop => drop.copy <= ids.length) && geometry.side_loads.every(({ sender }) =>
        !("side_belt_of_copy" in sender) || sender.side_belt_of_copy <= ids.length);
    new JoinModel(line.layout);
    return { line, drops: [...line.drops.values()], local: false, one_copy };
}

export function beltOutputOf(config: Config) {
    // A section that cannot be read contributes no new proof. Config validation still reports its own error.
    const routed = (() => {
        try {
            return routedDrops(config);
        } catch {
            return null;
        }
    })();
    const routed_ends = routed === null ? new Map<string, string[]>() : endsOfDrops(routed);
    const terminals = new Map(routed?.line.terminal_lanes.map(lane => [lane.line, lane] as const));
    const possible_replacement = new Set(outputInserterIdsOf(config));
    const picked_belts = new Set(config.inserters.filter(arm => arm.source.type === "belt").map(arm => arm.source.id));
    const unfixed_belts = new Set(config.inserters.flatMap(({ sink }) =>
        sink.type === "belt" && (sink.drop === undefined || sink.drop_capture !== undefined) ? [sink.id] : []));
    return (arm: InserterConfig, id: number, item: ItemRef, max_stack: number) => {
        const sink = arm.sink;
        if (sink.type !== "belt") return null;
        const belt = config.belts.find(each => each.id === sink.id)!;
        const speed = beltSpeedOf(belt.type);
        const drops = routed?.drops.filter(drop => drop.inserter === id) ?? [];
        const can_route = possible_replacement.has(id) && (config.output_belt !== undefined || config.output_lines !== undefined);
        // A local independent drop has no stack removal in its landing reach. Routed timing uses every stated
        // position, including the copies, and also allows the same free cadence at a local fallback.
        const local_cadence = sink.drop === undefined && sink.drop_capture === undefined;
        const cadence = arm.source.type !== "belt" && max_stack === 1 && !picked_belts.has(belt.id) && (can_route
            ? routed !== null && (local_cadence || drops.length > 0) && drops.every(drop => retainsDrops(routed.line.layout, drop))
            : local_cadence);

        let lanes: OutputLane[] = [];
        const copy = outputLineDropKey(id, 1);
        const stated = routed?.local && max_stack > 1;
        if (stated && routed.one_copy && config.setpoint.copies === 1 && sameItem(item, config.setpoint.item)
            && drops.length > 0 && !picked_belts.has(belt.id)) {
            lanes = (routed_ends.get(copy) ?? []).flatMap(key => {
                const terminal = terminals.get(key);
                if (terminal === undefined) return [];
                const end_belt = config.belts.find(row => row.id === terminal.belt)!;
                const end = routed.line.layout.lines.find(row => row.id === key)?.end;
                return [{ key: `terminal:${key}`, belt: terminal.belt, lane: terminal.lane as 1 | 2,
                    speed: beltSpeedOf(end_belt.type), stack: end === "shut" ? 0 : Math.min(laneStackFor(end_belt, terminal.lane), max_stack) }];
            });
        }
        // A one-copy legacy run skips the entire installation if it names a later copy. A skipped or unlisted
        // arm has its original route. Imported components may fall back at installation, so include a local
        // alternative wherever preflight alone cannot establish a shared terminal.
        if (!stated && routed?.one_copy && config.setpoint.copies === 1 && sameItem(item, config.setpoint.item)
            && drops.length > 0 && !picked_belts.has(belt.id)) {
            lanes = (routed_ends.get(copy) ?? []).map(key => ({
                key: `output:${key}`, speed: BeltSpeed.TURBO_TRANSPORT_BELT, belt: belt.id,
                lane: routed.line.terminal_lanes.find(lane => lane.line === key)?.physical ?? (key.includes("left lane") ? 1 : 2),
                stack: Math.min(laneStackFor(belt, 1), max_stack),
            }));
            // Even an eligible imported drop may fall back at run time. Count its independent local route
            // as an alternative. Its guessed hand lane does not eliminate either physical side.
            if (routed.local && lanes.length > 0) {
                for (const lane of [1, 2] as const) {
                    lanes.push({ key: `fallback:${id}/${lane}`, speed, belt: belt.id, lane, stack: laneStackFor(belt, lane) });
                }
            }
        }
        // Only the stated drop spot proves that these local arms share a lane. Do not use the lane chosen
        // to round the hand. A lane with pickups can have independent upstream supply and nearer outlets.
        if (lanes.length === 0 && sink.drop !== undefined && !unfixed_belts.has(belt.id) && !picked_belts.has(belt.id)
            && !can_route && !belt.lanes.some(lane => lane.supply_rate !== undefined)) {
            const lane = dropSpotLaneOf(sink.drop);
            lanes = [{
                key: laneKey(belt.id, lane), speed, belt: belt.id, lane,
                stack: Math.min(laneStackFor(belt, lane), max_stack),
            }];
        }
        return { cadence, speed, lanes };
    };
}

/** Pick the least time per item across every legal hand. A slower full hand cannot set the shared-arm budget. */
export function fastestSingleItemHand(speed: BeltSpeed, hand: number, pickup: number, rotation: number) {
    const overhead = pickup + 2 * rotation;
    const first = Belt.dropDuration(speed, 1, 1).ticks;
    let best = { hand: 1, drop: first, cycle: overhead + first };
    for (let items = 2; items <= hand; items++) {
        const drop = Belt.dropDuration(speed, 1, items).ticks;
        const cycle = overhead + drop;
        if (cycle * best.hand < best.cycle * items) best = { hand: items, drop, cycle };
    }
    return best;
}
