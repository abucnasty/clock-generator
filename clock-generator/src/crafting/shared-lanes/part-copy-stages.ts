import { type ItemRef, sameItem } from "../../data/item-ref";
import type { Config } from "../../config";
import { filterRowsOf } from "../../config/belt-buffer";
import { filtersExclude } from "../../config/inserter-filters";
import { EntityId } from "../../entities";
import { traitsOf, traitsOfMachine } from "../../entities/traits/traits-of";

const includes = (items: readonly ItemRef[], item: ItemRef) => items.some(it => sameItem(it, item));
const endId = (end: { type: string; id: number }) => end.type === "machine" ? EntityId.forMachine(end.id).id
    : end.type === "chest" ? EntityId.forChest(end.id).id : EntityId.forBelt(end.id).id;

/**
 * A part copy of a config (`first`: its takers, `chosen`, with the machines at them) with the later stages it needs to make
 * the setpoint's item. It stays `first` where a machine of it makes that item already (takes it in, for a destroyed setpoint),
 * where the later stages do not make it either, and where one of them would stop in the part copy: a result of it has no way out there,
 * or a chest on the way can fill with another item.
 *
 * The later stages are the machines that make that item and that the items of the chosen takers reach: straight or through
 * chests, then with the results of each machine reached, item by item. They come with all that brings their ingredients, so
 * also with the stages between. Two kinds of machine stay out: one with an ingredient that only takers outside the part copy
 * bring (`out`), and one that those takers bring items into and the chosen ones do not (`others`): it is the rest of the copy's.
 * The second kind comes in only as a supplier of a machine that is held.
 */
export function withLaterStages(config: Config, first: ReadonlySet<string>, chosen: ReadonlySet<string>, lane_takers: ReadonlySet<string>): ReadonlySet<string> {
    const traits = traitsOf(config), { item: product, counts } = config.setpoint;
    const isMachine = (id: string) => traits[id]?.kind === "machine";
    const takes = (id: string) => isMachine(id) ? traitsOfMachine(traits, id).input_limits.limits.map(limit => limit.item) : [];
    const makes = (id: string) => {
        const node = traits[id];
        return node?.kind === "machine" || node?.kind === "drill" ? node.yield.results.map(result => result.item) : [];
    };
    const delivers = (id: string) => isMachine(id) && includes(counts === "destroyed" ? takes(id) : makes(id), product);
    if ([...first].some(delivers)) return first;

    const lane_items = new Map(config.belts.map(belt => [EntityId.forBelt(belt.id).id, belt.lanes.flatMap(lane => lane.ingredient ?? [])]));
    // what a chest gives without end (`supplies`: an infinity chest gives only that) and has at the start (`stock`), what an inserter can take
    // from it at all (`gives`), and what each slot has room for: one that starts with an item has none for another
    const chests = new Map((config.chests ?? []).flatMap(chest => {
        const id = EntityId.forChest(chest.id).id, node = traits[id];
        if (node?.kind !== "chest") return [];
        const { gives, accepts, slots } = node.storage, infinity = chest.type === "infinity-chest", rows = infinity ? filterRowsOf(chest) : [];
        const contents = "contents" in chest ? chest.contents ?? [] : [], filters = "slot_filters" in chest ? chest.slot_filters ?? [] : [];
        const in_slot = new Map([...contents, ...filters].flatMap(it => "slot" in it ? [[it.slot, it.item ? [it.item] : []] as const] : []));
        // the item that each slot takes, or null for every item
        const room: readonly (ItemRef | null)[] = slots !== null ? Array.from({ length: slots }, (_, index) => in_slot.get(index + 1) ?? [null]).flat() : Array.isArray(accepts) ? accepts : [null];
        const hasRoom = (item: ItemRef) => room.some(it => it === null || sameItem(it, item));
        const supplies = rows.filter(row => row.request_count > 0).map(row => row.item_name), stock = [...supplies, ...contents.map(content => content.item)];
        return [[id, { supplies, stock, gives, hasRoom, passes_on: rows.length === 0 && !(infinity && chest.remove_unfiltered_items) }] as const];
    }));
    // what moves items: the inserters, and by their own ids the machines that place their results and the drills
    const placing = (id: string, target: { type: string; id: number }) => ({ id, from: id, to: endId(target), filters: {} });
    const moves = [
        ...config.inserters.map((inserter, index) => ({ id: EntityId.forInserter(inserter.id ?? index + 1).id, from: endId(inserter.source), to: endId(inserter.sink), filters: inserter })),
        ...config.machines.flatMap(({ id, result_target }) => result_target === undefined ? [] : [placing(EntityId.forMachine(id).id, result_target)]),
        ...(config.drills?.configs ?? []).map(({ id, target }) => placing(EntityId.forDrill(id).id, target)),
    ];
    type Move = typeof moves[number];
    const carries = ({ from, to, filters }: Move, item: ItemRef) => !filtersExclude(filters, item) && (!isMachine(to) || includes(takes(to), item))
        && includes(chests.get(from)?.gives ?? lane_items.get(from) ?? makes(from), item) && (chests.get(to)?.hasRoom(item) ?? true);
    /** The moves that bring `item` to a machine or a chest without the entities in `without`: from a chest only where it has the item or gets it from elsewhere than `to`; with `lasting`, what it starts with does not count, which runs out */
    const bringing = (to: string, item: ItemRef, without: ReadonlySet<string>, lasting = false): Move[] => {
        const able = moves.filter(move => !without.has(move.id) && !without.has(move.from) && carries(move, item));
        const having = new Set([...chests].filter(([id, { supplies, stock }]) => id !== to && includes(lasting ? supplies : stock, item)).map(([id]) => id));
        const fill = (move: Move) => { if (move.to !== to && chests.get(move.to)?.passes_on) having.add(move.to); };
        for (const move of able) if (!chests.has(move.from)) fill(move);
        // a set gives the chests added while it is read, so this goes on from chest to chest
        for (const chest of having) for (const move of able) if (move.from === chest) fill(move);
        return able.filter(move => move.to === to && (!chests.has(move.from) || having.has(move.from)));
    };
    /** The moves that `item` takes from `first_move` on, through every chest that gives it on, by the moves `among` */
    const route = (first_move: Move, item: ItemRef, among = moves) => {
        const taken = new Set([first_move].filter(move => carries(move, item)));
        for (const { to } of taken) if (chests.get(to)?.passes_on) for (const next of among) if (next.from === to && carries(next, item)) taken.add(next);
        return [...taken];
    };
    /** The moves that the results of a machine take */
    const resultsOf = (machine: string) => moves.filter(move => move.from === machine).flatMap(move => makes(machine).flatMap(item => route(move, item)));

    const out = new Set([...lane_takers].filter(id => !chosen.has(id)));
    const broughtInto = (takers: ReadonlySet<string>) => new Set(moves.filter(move => takers.has(move.id))
        .flatMap(taker => (lane_items.get(taker.from) ?? []).flatMap(item => route(taker, item))).map(move => move.to).filter(isMachine));
    const reached = broughtInto(chosen), others = new Set([...broughtInto(out)].filter(id => !reached.has(id)));
    // what a machine gives back to itself does not keep it going
    const lacks = (id: string) => takes(id).some(item => bringing(id, item, new Set([id]), true).length > 0 && bringing(id, item, new Set([...out, id]), true).length === 0);
    for (let size = -1; size < out.size;) {
        size = out.size;
        for (const id of config.machines.map(machine => EntityId.forMachine(machine.id).id)) if (lacks(id)) out.add(id);
    }

    // a set gives the machines added while it is read, so this goes on through all stages
    const last = new Set<string>();
    for (const machine of reached) {
        if (out.has(machine) || others.has(machine)) continue;
        if (delivers(machine)) last.add(machine);
        for (const { to } of resultsOf(machine)) if (isMachine(to)) reached.add(to);
    }

    const held = new Set(first), supplied = new Set<string>();
    /** Holds what brings a machine its ingredients, with all that this needs itself */
    const hold = (machine: string) => {
        held.add(machine);
        for (const item of takes(machine)) supply(machine, item);
    };
    const supply = (to: string, item: ItemRef) => {
        const key = `${to} ${item.quality} ${item.name}`;
        if (supplied.has(key)) return;
        supplied.add(key);
        for (const { id, from } of bringing(to, item, out)) {
            for (const entity of [id, from]) held.add(entity);
            if (isMachine(from)) hold(from);
            if (chests.has(from)) supply(from, item);
        }
    };
    for (const machine of last) {
        hold(machine);
        for (const { to } of resultsOf(machine)) if (chests.has(to)) held.add(to);
    }
    // a machine stops where one of its results has no way out, and one that places its results needs its target. One of `first` may stop where no result of it is used
    const isHeld = ({ to }: Move) => held.has(to) || lane_items.has(to);
    const stops = (machine: string) => {
        const ways = makes(machine).map(item => moves.filter(move => move.from === machine && carries(move, item)));
        return ways.some(of_item => of_item.length > 0 && !of_item.some(isHeld)) && (!first.has(machine) || ways.some(of_item => of_item.some(isHeld)));
    };
    if (last.size > 0 && ([...held].some(id => isMachine(id) && stops(id)) || moves.some(move => move.id === move.from && held.has(move.id) && !isHeld(move)))) return first;
    // the inserters that the results of the held machines leave by
    for (const machine of [...held].filter(isMachine)) for (const { id, from, to } of resultsOf(machine)) if (held.has(from) && (held.has(to) || lane_items.has(to))) held.add(id);
    // a chest on the way that more than one item can be in can fill with one of them, which stops the others. The product may stay there
    const holding = moves.filter(move => held.has(move.id)), has = (id: string) => chests.get(id)?.stock ?? lane_items.get(id) ?? makes(id);
    const mixed = [...chests].some(([chest, { stock, passes_on }]) => {
        if (!passes_on || !holding.some(move => move.from === chest)) return false;
        const items = [...stock, ...holding.flatMap(move => has(move.from).filter(item => route(move, item, holding).some(({ to }) => to === chest)))].filter(item => !sameItem(item, product));
        return items.some(item => !sameItem(item, items[0]));
    });
    return mixed ? first : held;
}
