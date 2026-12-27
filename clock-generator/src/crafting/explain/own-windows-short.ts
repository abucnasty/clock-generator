import { sameItem, type ItemRef } from "../../data/item-ref";
import type { Config } from "../../config/schema";
import { EntityId } from "../../entities/entity-id";
import type { ConfigTraits, DrillTraits, InserterTraits, MachineTraits } from "../../entities/traits/build-traits";
import { decimalOf } from "../../entities/traits/ratio";
import { traitsOf } from "../../entities/traits/traits-of";
import { computeMachineTargetRates } from "../generate/machine-target-rates";
import { capitalized, drillNameInText, insertersInSentence, listedInText, theName, type BuildToName } from "../names/entity-name";
import { ownWindowClocks, windowsOfClock, type InserterClock } from "../sequence/unplanned-inserter-clock";
import type { OwnWindowsText } from "./refused-clock";

/** A figure below another by less than this part of it is a rounding of the same figure */
const SAME = 1e-9;

/** An inserter or a drill that brings an item to a machine or a chest, or that takes one out of a machine */
interface Mover {
    id: string;
    /** The most items it moves in one repeat of the clock; null where no sound limit is known */
    limit: number | null;
    /** The same with no enable windows */
    unlimited: number | null;
    own_windows: boolean;
}

/** Movers that the target needs more of than they can move in one repeat of the clock */
interface Shortage {
    movers: readonly Mover[];
    limit: number;
    need: number;
}

const ticksOf = (clock: InserterClock) => windowsOfClock(clock).map(window => window.end_inclusive - window.start_inclusive);

/**
 * The fewest ticks from one swing to the next, or null where they are not known. A hand that is not waited for can leave part
 * full, sooner than the floor of a full one: its pickup and its drop take a tick each at least.
 */
function swingTicks({ hand, timing }: InserterTraits): number | null {
    const floors = timing.by_item.map(it => it.floor.cycle);
    if (floors.length === 0 || floors.some(it => it === null)) return null;
    const waits = hand.full_hand.elsewhere && hand.full_hand.at_placing_source;
    return Math.min(timing.planned.cycle, waits ? Math.min(...floors as number[]) : 2 * timing.rotation_ticks + 2);
}

/** The most an inserter moves in one repeat: every swing that can start in an opening, the last open tick included, with its largest hand */
function inserterMover(traits: InserterTraits, clock: InserterClock | undefined, cycle: number): Mover {
    const swing = swingTicks(traits), hand = Math.max(...traits.hand.by_item.map(it => it.hand));
    const unlimited = swing === null ? null : cycle / swing * hand;
    if (clock === undefined || swing === null || unlimited === null) return { id: traits.entity, limit: unlimited, unlimited, own_windows: clock !== undefined };
    const swings = ticksOf(clock).reduce((sum, ticks) => sum + Math.floor(ticks / swing + SAME) + 1, 0);
    return { id: traits.entity, limit: Math.min(unlimited, swings * hand * cycle / clock.modulus), unlimited, own_windows: true };
}

/** The most a drill mines in one repeat: its rate in every open tick */
function drillMover(traits: DrillTraits, clock: InserterClock | undefined, cycle: number): Mover {
    const a_tick = decimalOf(traits.yield.results[0].per_second) / 60, unlimited = a_tick * cycle;
    if (clock === undefined) return { id: traits.entity, limit: unlimited, unlimited, own_windows: false };
    const open = ticksOf(clock).reduce((sum, ticks) => sum + Math.floor(ticks + SAME) + 1, 0);
    return { id: traits.entity, limit: Math.min(unlimited, open * a_tick * cycle / clock.modulus), unlimited, own_windows: true };
}

const makes = (machine: MachineTraits, item: ItemRef) => machine.yield.results.some(result => sameItem(result.item, item));

/** Whether two machines give the same for the same, so that a craft of the one stands for a craft of the other */
const alike = (a: MachineTraits, b: MachineTraits) => a.yield.results.length === b.yield.results.length
    && a.yield.results.every((it, index) => sameItem(it.item, b.yield.results[index].item) && it.expected_per_craft === b.yield.results[index].expected_per_craft)
    && a.production.inputs.length === b.production.inputs.length
    && a.production.inputs.every(it => b.production.inputs.some(other => sameItem(other.item, it.item) && other.per_craft === it.per_craft));

/**
 * The crafts a second that each machine makes at least where the build makes its target, by entity id. What the machines
 * like it can make at full speed is taken off, since they can make up for it. A machine is left out where the target can be
 * made with fewer of its crafts than planned: its product can come from another recipe or from a belt, or goes elsewhere.
 */
function neededCrafts(config: Config, traits: ConfigTraits): Map<string, number> {
    // an item that is destroyed can be brought to any machine that takes it
    if (config.setpoint.counts === "destroyed") return new Map();
    let planned: Map<string, number>;
    try {
        planned = new Map(computeMachineTargetRates(config).map(it => [EntityId.forMachine(it.machine_id).id, it.output_rate_per_second]));
    } catch {
        // a build whose rates cannot be planned on their own: what it needs is not known
        return new Map();
    }
    const nodes = Object.values(traits);
    const machines = nodes.filter(it => it.kind === "machine");
    const inserters = config.inserters.map((it, index) => ({ config: it, traits: traits[EntityId.forInserter(it.id ?? index + 1).id] as InserterTraits }));
    const placed_into = new Set(nodes.flatMap(it => (it.kind === "machine" || it.kind === "drill") && it.placement?.target ? [it.placement.target] : []));
    const visited = new Map<string, boolean>();
    /** Whether the crafts of the machines like this one, together, follow from the target */
    const follows = (machine: MachineTraits): boolean => {
        const known = visited.get(machine.entity);
        if (known !== undefined) return known;
        // a loop of machines asks for itself: its other ends decide
        visited.set(machine.entity, true);
        const product = machine.yield.results[0].item;
        const like = machines.filter(it => it.yield.results.some(result => makes(machine, result.item)));
        const answer = like.every(it => alike(machine, it)) && (sameItem(product, config.setpoint.item)
            || (like.every(it => it.placement === null) && !nodes.some(it => it.kind === "drill" && sameItem(it.yield.results[0].item, product)) && onlyFromThese(product, like)));
        visited.set(machine.entity, answer);
        return answer;
    };
    /** Whether the product goes only from these machines to machines that need it, straight or through a chest nothing else fills */
    const onlyFromThese = (product: ItemRef, like: readonly MachineTraits[]): boolean => {
        const from = new Set(like.map(it => it.entity));
        const carrying = inserters.filter(it => it.traits.hand.items.some(item => sameItem(item, product)));
        const filled = new Set(carrying.filter(it => it.config.sink.type === "chest").map(it => it.config.sink.id));
        return carrying.length > 0 && carrying.every(({ config: { source, sink } }) => {
            if (source.type === "machine" ? !from.has(EntityId.forMachine(source.id).id) : source.type !== "chest" || !filled.has(source.id)) return false;
            if (sink.type === "chest") {
                return config.chests?.find(it => it.id === sink.id)?.type !== "infinity-chest" && !placed_into.has(EntityId.forChest(sink.id).id)
                    && carrying.some(it => it.config.source.type === "chest" && it.config.source.id === sink.id);
            }
            const taker = machines.find(it => sink.type === "machine" && it.entity === EntityId.forMachine(sink.id).id);
            return taker !== undefined && taker.production.inputs.some(it => sameItem(it.item, product)) && follows(taker);
        });
    };
    return new Map(machines.filter(follows).flatMap(machine => {
        const like = machines.filter(it => makes(it, machine.yield.results[0].item));
        const total = like.reduce((sum, it) => sum + (planned.get(it.entity) ?? 0), 0);
        const others = like.reduce((sum, it) => it === machine ? sum : sum + decimalOf(it.yield.results[0].per_second), 0);
        return total > others ? [[machine.entity, (total - others) / machine.yield.results[0].expected_per_craft] as const] : [];
    }));
}

/**
 * The inserters and drills whose own enable windows (the user's, `overrides.enable_control` CLOCKED) cannot move what the
 * target needs through them in a clock that repeats every `cycle` ticks, whatever else the clock does. It compares a limit
 * that no run can pass with a need that no run can go below; where either is not known, nothing is said.
 */
function shortagesOf(config: Config, cycle: number): Shortage[] {
    // read from the config, which holds only what the user set, not from the clocks of a result, where the generator adds its own
    const clocks = ownWindowClocks(config, cycle);
    if (clocks.size === 0) return [];
    const traits = traitsOf(config);
    const crafts = neededCrafts(config, traits);
    const inserters = config.inserters.flatMap((it, index) => {
        const id = EntityId.forInserter(it.id ?? index + 1).id, node = traits[id];
        return node?.kind !== "inserter" || node.hand.by_item.length === 0 ? []
            : [{ source: it.source, sink: it.sink, items: node.hand.items, mover: inserterMover(node, clocks.get(id), cycle) }];
    });
    const drills = (config.drills?.configs ?? []).flatMap(it => {
        const id = EntityId.forDrill(it.id).id, node = traits[id];
        return node?.kind !== "drill" ? [] : [{ source: null, sink: it.target, items: [node.yield.results[0].item], mover: drillMover(node, clocks.get(id), cycle) }];
    });
    const movers = [...inserters, ...drills];
    const machines = Object.values(traits).filter(it => it.kind === "machine");
    const at = (end: { type: string; id: number } | null, type: string, id: number) => end?.type === type && end.id === id;
    const machineId = (machine: MachineTraits) => Number(machine.entity.slice("machine:".length));
    const carries = (it: typeof movers[number], item: ItemRef) => it.items.some(other => sameItem(other, item));
    const placed = (target: string, item: ItemRef) => machines.some(it => it.placement?.target === target && makes(it, item));

    const found: Shortage[] = [];
    /** Compares what an end needs of its items, one by one and as each mover carries them together, with what brings them or takes them away */
    const compare = (there: typeof movers, needs: readonly { item: ItemRef; amount: number }[]) => {
        for (const set of [...needs.map(it => [it]), ...there.map(it => needs.filter(need => carries(it, need.item)))]) {
            const group = there.filter(it => set.some(need => carries(it, need.item))).map(it => it.mover);
            const sum = (of: "limit" | "unlimited") => group.reduce((total, it) => total + (it[of] ?? Infinity), 0);
            const need = set.reduce((total, it) => total + it.amount, 0), limit = sum("limit");
            // inserters that are too slow with no enable windows are another cause
            if (group.some(it => it.own_windows) && limit < need * (1 - SAME) && sum("unlimited") >= need * (1 - SAME)) found.push({ movers: group, limit, need });
        }
    };
    const chest_needs = new Map<number, { item: ItemRef; amount: number }[]>();
    for (const machine of machines) {
        const made = (crafts.get(machine.entity) ?? 0) * cycle / 60, id = machineId(machine);
        if (made === 0) continue;
        const bringing = movers.filter(it => at(it.sink, "machine", id));
        const needs = machine.production.inputs.map(it => ({ item: it.item, amount: it.per_craft * made })).filter(it => !placed(machine.entity, it.item));
        compare(bringing, needs);
        for (const need of needs) {
            const from = bringing.filter(it => carries(it, need.item)).map(it => it.source);
            const chest = from[0];
            if (chest?.type !== "chest" || !from.every(it => at(it, "chest", chest.id))) continue;
            const held = chest_needs.get(chest.id) ?? [], same = held.find(it => sameItem(it.item, need.item));
            if (same === undefined) chest_needs.set(chest.id, [...held, { ...need }]);
            else same.amount += need.amount;
        }
        const [product] = machine.yield.results;
        if (product.product_kind !== "fluid" && machine.placement === null) {
            compare(movers.filter(it => at(it.source, "machine", id)), [{ item: product.item, amount: product.expected_per_craft * made }]);
        }
    }
    for (const [id, needs] of chest_needs) {
        if (config.chests?.find(it => it.id === id)?.type === "infinity-chest") continue;
        compare(movers.filter(it => at(it.sink, "chest", id)), needs.filter(it => !placed(EntityId.forChest(id).id, it.item)));
    }
    return found;
}

const figure = (value: number) => Number(value.toFixed(2)).toString();

/**
 * What the `unstable` note says where the user's own enable windows are the cause (`shortagesOf`), naming the inserters and
 * drills that have them; undefined where they are not known to be. `cycle` is the clock's length in ticks as it is listed: a clock rounded down repeats sooner.
 */
export function ownWindowsShort(config: Config, cycle: number, build: BuildToName): OwnWindowsText | undefined {
    // the same inserters can fall short of one item and of several: said once, for the widest gap
    const by_names = new Map<string, Shortage & { own: readonly string[] }>();
    for (const shortage of shortagesOf(config, cycle)) {
        const own = [...new Set(shortage.movers.filter(it => it.own_windows).map(it => it.id))].sort();
        const key = own.join(), before = by_names.get(key);
        if (before === undefined || shortage.limit / shortage.need < before.limit / before.need) by_names.set(key, { ...shortage, own });
    }
    if (by_names.size === 0) return undefined;
    const numbers = (own: readonly string[], kind: string) => own.filter(id => id.startsWith(kind)).map(id => Number(id.slice(kind.length)));
    const why = [...by_names.values()].map(({ own, movers, limit, need }) => {
        const inserters = numbers(own, "inserter:"), drills = numbers(own, "drill:");
        const names = listedInText([...(inserters.length > 0 ? [insertersInSentence(inserters, build).text] : []), ...drills.map(id => theName(drillNameInText(id, build)))]);
        const others = movers.length > own.length ? ", together with what else moves the same items there," : "";
        return `Your own enable windows give ${names} too little time in this clock. In the ${figure(cycle)} ticks of the clock, `
            + `${own.length > 1 ? "they" : "it"}${others} can move at most ${figure(limit)} items, and the target needs ${figure(need)}.`;
    }).join(" ");
    const all = new Set([...by_names.values()].flatMap(it => it.own));
    const kinds = new Set([...all].map(id => id.split(":")[0]));
    const who = kinds.size > 1 ? "these inserters and drills" : all.size > 1 ? `these ${[...kinds][0]}s` : `this ${[...kinds][0]}`;
    return {
        why: capitalized(why),
        explanation: `Give ${who} more time: make the enable windows wider, add another window, or remove them so that the generator sets them. `
            + "A clock marked Stable, where there is one, holds with your windows as they are.",
    };
}
