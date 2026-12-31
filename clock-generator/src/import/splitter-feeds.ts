import type { SplitterFeed } from "../config";
import { sameItem } from "../data/item-ref";
import { buildEntitiesOf, type EntityInput } from "./build-entity";
import { allowsSplitterFeed, nextLanes, type DropHand } from "./flows-helpers";
import type { BuildGeometry } from "./geometry-paths";
import type { BeltId, InserterId } from "./ids";
import type { BeltPiece, BuildWorld } from "./world";

/** Routes from each retained filler to the pickup tiles its item can reach after crossing a splitter. */
export function splitterFeedsOf(
    world: BuildWorld, geometry: BuildGeometry, hands: readonly DropHand[], belts: readonly BeltId[],
    inserters: readonly InserterId[], entities: ReadonlyMap<number, EntityInput>,
): Map<number, SplitterFeed[]> {
    const feeds = new Map<number, SplitterFeed[]>();
    if (!world.pieces.some(piece => piece.splitter !== null)) return feeds;
    const reads = buildEntitiesOf(world, entities.values());
    const arm_of = new Map(inserters.map(arm => [arm.entity_number, arm]));
    const belt_of = new Map(belts.map(belt => [belt.id, belt]));
    const items_of = new Map(hands.map(hand => [hand.inserter, hand.items]));
    const pickups = new Map<number, InserterId[]>();
    for (const pickup of geometry.pickups) {
        const arm = arm_of.get(pickup.inserter);
        if (arm?.source.type !== "belt") continue;
        const arms = pickups.get(pickup.piece) ?? [];
        arms.push(arm);
        pickups.set(pickup.piece, arms);
    }
    for (const drop of geometry.drops) {
        const arm = arm_of.get(drop.inserter);
        const start = world.piece(drop.piece);
        const items = items_of.get(drop.inserter);
        const lane = drop.line.value;
        if (arm?.sink.type !== "belt" || start === undefined || start.splitter !== null || items?.length !== 1
            || (lane !== 1 && lane !== 2)) continue;
        const [item] = items;
        const visited = new Set<string>();
        const pending: [BeltPiece, number, boolean][] = [[start, lane, false]];
        while (pending.length > 0) {
            const [piece, physical, crossed] = pending.pop()!;
            const key = `${piece.entity_number}:${physical}:${crossed}`;
            if (visited.has(key)) continue;
            visited.add(key);
            if (!allowsSplitterFeed(piece, reads.get(piece.entity_number))) continue;
            if (crossed && (physical === 1 || physical === 2)) {
                for (const taker of pickups.get(piece.entity_number) ?? []) {
                    if (taker.source.id === arm.sink.id) continue;
                    const belt = belt_of.get(taker.source.id);
                    const index = belt?.lane_lines?.indexOf(physical);
                    if (index === undefined || index < 0 || !sameItem(belt?.lanes[index]?.ingredient, item)) continue;
                    const routes = feeds.get(taker.entity_number) ?? [];
                    routes.push({ inserter: arm.id, belt: arm.sink.id, lane: index === 0 ? 1 : 2, item });
                    feeds.set(taker.entity_number, routes);
                }
            }
            for (const [next, lane] of nextLanes(world, piece, physical)) {
                pending.push([next, lane, crossed || piece.splitter !== null]);
            }
        }
    }
    return feeds;
}
