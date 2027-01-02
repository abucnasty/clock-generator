/** The lanes that a build imports with one item while the whole blueprint drops others onto them too */
import { decodedItemRef } from '../config/chest-filters';
import { ItemSet, sameItem, type ItemRef } from '../data/item-ref';
import { ofKind } from './build-entity';
import { CARDINAL, PHYSICAL_LANES, laneKey, loaderDropLanes, loaderEndsOf, sortedOf, stepFrom, walkBeltLane } from './flows-helpers';
import { laneReadPieces, type FlowInserter, type FlowsSolveContext } from './flows-lanes';
import type { ImportBuild, SharedLane } from './outcome';

/** By `line:lane`, the items that the blueprint's own inserters and loaders drop there. An item only the user names is not one. */
export type LaneDrops = ReadonlyMap<string, ItemRef[]>;

/** Reads the settled flows: what an inserter's hand can hold there, and what a machine makes, null where not known */
export function laneDropsOf(
    ctx: FlowsSolveContext, handItems: (ins: FlowInserter) => ItemSet | null, products: (machine: number) => ItemSet | null,
): LaneDrops {
    const { world, reads, filters, protoOf, lets, containerSupply, inserters, read_lines, outlet_of } = ctx;
    const dropped = new Map<string, ItemSet>();
    let grew: boolean;
    const drop = (start: number, lane: number, items: ItemSet) => {
        walkBeltLane(world, world.piece(start)!, lane, new Set(), (key, piece) => {
            // which way a filtered splitter sends an item is not followed
            if (piece.kind === 'splitter' && ofKind(reads.get(piece.entity_number), 'splitter')?.filter !== undefined) return false;
            const at = dropped.get(key) ?? new ItemSet();
            for (const item of items) {
                if (at.has(item)) continue;
                at.add(item);
                grew = true;
            }
            dropped.set(key, at);
        });
    };
    /** What an inserter surely drops. Of several items, a chest, an unknown recipe or an unclear filter does not show which ones come. */
    const surelyDrops = (ins: FlowInserter): ItemSet => {
        const { source } = ins;
        if (source === null) return new ItemSet();
        const from_belt = source.target === 'belt';
        // of a belt, only what was dropped onto it: the rest of what it holds comes from outside the blueprint
        const items = from_belt
            ? new ItemSet(PHYSICAL_LANES.flatMap(lane => [...(dropped.get(laneKey(source.entity_number, lane)) ?? [])]).filter(item => lets(ins, item)))
            : handItems(ins) ?? new ItemSet();
        const filter = filters.get(ins.n);
        const unclear = source.target === 'chest' || (source.target === 'machine' && products(source.entity_number) === null)
            || (filter?.causes.length ?? 0) > 0
            || (reads.get(ins.n)?.circuit_set?.filters !== undefined && !filter?.items.length);
        return items.size === 1 || !unclear ? items : new ItemSet();
    };

    // the belt graph links no output loader to its belt, so both of its ends are read from the tiles beside them
    for (const loader of world.entities) {
        const read = ofKind(reads.get(loader.entity_number), 'loader');
        const ends = read?.type === 'output' && loader.placed && CARDINAL.includes(loader.direction) ? loaderEndsOf(world, loader) : null;
        if (!read || ends === null || read.filters.some(row => (row.comparator ?? '=') !== '=')) continue;
        const chest = world.entityAt(stepFrom(ends.back, loader.direction, -1))?.entity_number;
        const ahead = world.entityAt(stepFrom(ends.front, loader.direction))?.entity_number;
        const belt = ahead === undefined ? undefined : world.piece(ahead);
        if (chest === undefined || belt === undefined || protoOf(chest) !== 'infinity-container') continue;
        const rows = new ItemSet(read.filters.flatMap(row => decodedItemRef(row.item ?? '', row.quality) ?? []));
        const supply = containerSupply(chest);
        const given = supply.kind === 'itself' ? supply.gives : new ItemSet();
        const items = new ItemSet([...given].filter(item => rows.size === 0 || rows.has(item) !== (read.filter_mode === 'blacklist')));
        for (const lane of loaderDropLanes(belt, loader.direction)) drop(belt.entity_number, lane, items);
    }
    const onto_belts = inserters.flatMap(ins => {
        const piece = ins.sink?.target === 'belt' ? world.piece(ins.sink.entity_number) : undefined;
        const landing = piece && world.laneOfDrop(ins.drop, piece, ins.mirror);
        return piece && landing ? [{ ins, piece: piece.entity_number, lane: landing.line }] : [];
    });
    for (const { ins, piece, lane } of onto_belts) if (ins.source?.target !== 'belt') drop(piece, lane, surelyDrops(ins));
    // an inserter from belt to belt passes on what another one dropped, so this repeats until none adds an item
    const between_belts = onto_belts.filter(({ ins }) => ins.source?.target === 'belt');
    do {
        grew = false;
        for (const { ins, piece, lane } of between_belts) drop(piece, lane, surelyDrops(ins));
    } while (grew);

    const by_lane = new Map<string, ItemRef[]>();
    for (const line of read_lines) {
        const pieces = new Set(line.pieces);
        // a lane is numbered as at the pickups, and what is dropped after the last pickup is on it too
        const starts = line.pickups.length > 0 ? line.pickups.map(pickup => pickup.piece) : laneReadPieces(line, outlet_of);
        for (const lane of PHYSICAL_LANES) {
            const items = new ItemSet();
            const seen = new Set<string>();
            for (const start of starts) walkBeltLane(world, world.piece(start)!, lane, seen, (key, piece, at) => {
                if (at !== lane || !pieces.has(piece.entity_number)) return false;
                for (const item of dropped.get(key) ?? []) items.add(item);
            });
            if (items.size > 0) by_lane.set(laneKey(line.first, lane), sortedOf(items));
        }
    }
    return by_lane;
}

/**
 * The lanes of `build`, the whole paste or a section of it, that carry more than the item they are imported with. Two
 * qualities of one item are left to their own cause, `mixed-quality-lane`.
 */
export function sharedLanesOf(build: Pick<ImportBuild, 'belts' | 'layout'>, drops: LaneDrops, whole_causes: ImportBuild['paste_causes']): SharedLane[] {
    return build.layout.lines.flatMap(({ first, place, belt, lane_lines }) => {
        const lanes = build.belts.find(row => row.id === belt)?.lanes ?? [];
        return lanes.flatMap(({ ingredient: item }, index): SharedLane[] => {
            const lane = lane_lines?.[index];
            if (lane === undefined || item === null) return [];
            const said = whole_causes.flatMap(cause => cause.code === 'mixed-quality-lane' && cause.entity_number === first && cause.lane === lane
                && cause.items.some(quality => sameItem(quality, item)) ? cause.items : []);
            const others = (drops.get(laneKey(first, lane)) ?? []).filter(other => ![item, ...said].some(known => sameItem(known, other)));
            return others.length === 0 ? [] : [{ line: first, place, lane, item, others }];
        });
    });
}
