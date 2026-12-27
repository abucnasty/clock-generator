import { itemLabel, sameItem, type ItemRef } from "../../data/item-ref";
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
    /** Windows of the user's keep it from moving as much as it could: windows that are open all the time do not */
    held_back: boolean;
    /** The limit is a mean over many repeats, of which a single one can hold more */
    mean: boolean;
}

/** Movers that the target needs more of than they can move in one repeat of the clock */
interface Shortage {
    movers: readonly Mover[];
    limit: number;
    need: number;
}

/** Machines that give the same for the same, and the crafts a second that the target needs of them together at least */
interface AlikeMachines {
    machines: readonly MachineTraits[];
    crafts_per_second: number;
}

/**
 * What a mover is that moves `size` items at a time, `unlimited` times in a repeat of the clock with no enable windows. In its
 * windows it does so at most `lasting` times in each of `repeats` turns of them on average, and `single` times in one turn.
 */
function moverOf(id: string, size: number, unlimited: number, { single, lasting, repeats }: { single: number; lasting: number; repeats: number }): Mover {
    const held_back = lasting * repeats < unlimited * (1 - SAME), times = held_back ? lasting * repeats : unlimited;
    const whole = (value: number) => Math.abs(value - Math.round(value)) <= SAME;
    return { id, limit: times * size, unlimited: unlimited * size, held_back, mean: !whole(times) || (held_back && (!whole(repeats) || lasting < single)) };
}

/** How often a mover works in windows that never close */
const ALWAYS = { single: Infinity, lasting: Infinity, repeats: 1 };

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

/**
 * The most swings that can start in one turn of an inserter's windows, each as soon as a window is open and the swing before
 * is over: in a turn from tick 0, and in the turn that lets the fewest start, counted from one of the windows. What starts late
 * in one turn keeps the next from starting early, so the turns hold no more than the fewest on average.
 */
function swingsInWindows(clock: InserterClock, swing: number): { single: number; lasting: number } {
    const windows = [...windowsOfClock(clock)].sort((a, b) => a.start_inclusive - b.start_inclusive);
    const counts = windows.map((_, first) => {
        let free_at = -Infinity, swings = 0;
        for (let step = 0; step < windows.length; step++) {
            const window = windows[(first + step) % windows.length];
            // with a length that is no whole number of ticks, the next turn can come up to a tick later
            const later = first + step < windows.length ? 0 : Math.ceil(clock.modulus);
            const start = Math.max(window.start_inclusive + later, free_at);
            const here = Math.max(0, Math.floor((window.end_inclusive + later - start) / swing + SAME) + 1);
            swings += here;
            if (here > 0) free_at = start + here * swing;
        }
        return swings;
    });
    return { single: counts[0], lasting: Math.min(...counts) };
}

/** The most an inserter moves in one repeat: every swing that can start while its windows are open, the last open tick included, with its largest hand */
function inserterMover(traits: InserterTraits, clock: InserterClock | undefined, cycle: number): Mover {
    const swing = swingTicks(traits), hand = Math.max(...traits.hand.by_item.map(it => it.hand));
    if (swing === null) return { id: traits.entity, limit: null, unlimited: null, held_back: false, mean: false };
    return moverOf(traits.entity, hand, cycle / swing, clock === undefined ? ALWAYS : { ...swingsInWindows(clock, swing), repeats: cycle / clock.modulus });
}

/** The most a drill mines in one repeat: its rate in every open tick */
function drillMover(traits: DrillTraits, clock: InserterClock | undefined, cycle: number): Mover {
    const a_tick = decimalOf(traits.yield.results[0].per_second) / 60;
    if (clock === undefined) return moverOf(traits.entity, 1, a_tick * cycle, ALWAYS);
    const open = windowsOfClock(clock).reduce((sum, window) => sum + Math.floor(window.end_inclusive - window.start_inclusive + SAME) + 1, 0);
    return moverOf(traits.entity, 1, a_tick * cycle, { single: open * a_tick, lasting: open * a_tick, repeats: cycle / clock.modulus });
}

const makes = (machine: MachineTraits, item: ItemRef) => machine.yield.results.some(result => sameItem(result.item, item));

/** Whether two machines give the same for the same, so that a craft of the one stands for a craft of the other */
const alike = (a: MachineTraits, b: MachineTraits) => a.yield.results.length === b.yield.results.length
    && a.yield.results.every((it, index) => sameItem(it.item, b.yield.results[index].item) && it.expected_per_craft === b.yield.results[index].expected_per_craft)
    && a.production.inputs.length === b.production.inputs.length
    && a.production.inputs.every(it => b.production.inputs.some(other => sameItem(other.item, it.item) && other.per_craft === it.per_craft));

/**
 * The machines that the target needs crafts of, those that can stand in for each other together. A machine is left out where
 * the target can be made with fewer crafts than planned: its product can come from another recipe or from a belt, or goes elsewhere.
 */
function neededMachines(config: Config, traits: ConfigTraits): AlikeMachines[] {
    // an item that is destroyed can be brought to any machine that takes it
    if (config.setpoint.counts === "destroyed") return [];
    let planned: Map<string, number>;
    try {
        planned = new Map(computeMachineTargetRates(config).map(it => [EntityId.forMachine(it.machine_id).id, it.output_rate_per_second]));
    } catch {
        // a build whose rates cannot be planned on their own: what it needs is not known
        return [];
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
    const seen = new Set<string>();
    return machines.filter(follows).flatMap(machine => {
        if (seen.has(machine.entity)) return [];
        const like = machines.filter(it => makes(it, machine.yield.results[0].item));
        like.forEach(it => seen.add(it.entity));
        return [{ machines: like, crafts_per_second: like.reduce((sum, it) => sum + (planned.get(it.entity) ?? 0), 0) / machine.yield.results[0].expected_per_craft }];
    });
}

/** A place where items go into a machine or out of it, with what moves them there and how many of them a craft takes or makes */
interface Passage {
    /** The items, which tell the same place at machines that are alike */
    key: string;
    movers: readonly Mover[];
    per_craft: number;
}

const sumOf = (movers: readonly Mover[], of: "limit" | "unlimited") => movers.reduce((total, it) => total + (it[of] ?? Infinity), 0);

/**
 * Where machines that are alike cannot make the crafts needed of them, since the user's windows hold back what serves them.
 * Each machine makes at most what its own crafting speed and its passages let through, and is asked for what the others
 * cannot make up. First each kind of passage on its own; where none is short alone, the narrowest of each machine together.
 */
function shortPassages(machines: readonly { most_crafts: number; passages: readonly Passage[] }[], crafts: number): Shortage[] {
    const most = (passage: Passage | undefined, of: "limit" | "unlimited", most_crafts: number) =>
        passage === undefined ? most_crafts : Math.min(most_crafts, sumOf(passage.movers, of) / passage.per_craft);
    const total = (values: readonly number[]) => values.reduce((sum, it) => sum + it, 0);
    /** The shortages where each machine is held to one of its passages, if to any */
    const shortOf = (held: readonly (Passage | undefined)[]): Shortage[] => {
        const made = machines.map((it, index) => most(held[index], "limit", it.most_crafts));
        const with_no_windows = machines.map((it, index) => most(held[index], "unlimited", it.most_crafts));
        // inserters that are too slow with no enable windows are another cause
        if (total(made) >= crafts * (1 - SAME) || total(with_no_windows) < crafts * (1 - SAME)) return [];
        const blamed = held.map((it, index) => it !== undefined && made[index] < with_no_windows[index] * (1 - SAME) ? it : undefined);
        return [...new Set(blamed.flatMap(it => it?.key ?? []))].map(key => {
            const here = blamed.flatMap(it => it?.key === key ? [it] : []);
            const others = total(made.filter((_, index) => blamed[index]?.key !== key));
            const movers = here.flatMap(it => it.movers);
            return { movers, limit: sumOf(movers, "limit"), need: (crafts - others) * here[0].per_craft };
        });
    };
    const keys = new Set(machines.flatMap(it => it.passages.map(passage => passage.key)));
    const alone = [...keys].flatMap(key => shortOf(machines.map(it => it.passages.find(passage => passage.key === key))));
    return alone.length > 0 ? alone : shortOf(machines.map(({ passages, most_crafts }) => passages.reduce<Passage | undefined>((narrowest, it) =>
        most(it, "limit", most_crafts) < most(narrowest, "limit", most_crafts) ? it : narrowest, undefined)));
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

    /** The passages of an end for its items: one by one, and as each mover carries them together */
    const passagesOf = (there: typeof movers, needs: readonly { item: ItemRef; amount: number }[], side: string): Passage[] => {
        const passages = new Map<string, Passage>();
        for (const set of [...needs.map(it => [it]), ...there.map(it => needs.filter(need => carries(it, need.item)))]) {
            const group = there.filter(it => set.some(need => carries(it, need.item))).map(it => it.mover);
            const key = `${side} ${set.map(it => itemLabel(it.item)).join()}`;
            // what nothing brings, such as a fluid, is not known to be short
            if (group.length > 0) passages.set(key, { key, movers: group, per_craft: set.reduce((sum, it) => sum + it.amount, 0) });
        }
        return [...passages.values()];
    };
    const found: Shortage[] = [];
    const chest_needs = new Map<number, { item: ItemRef; amount: number }[]>();
    for (const { machines: like, crafts_per_second } of neededMachines(config, traits)) {
        const crafts = crafts_per_second * cycle / 60;
        if (crafts === 0) continue;
        const inputs = like[0].production.inputs;
        const ends = like.map(machine => ({ machine, most_crafts: decimalOf(machine.yield.results[0].per_second) / machine.yield.results[0].expected_per_craft * cycle / 60,
            bringing: movers.filter(it => at(it.sink, "machine", machineId(machine))) }));
        found.push(...shortPassages(ends.map(({ machine, most_crafts, bringing }) => {
            const [product] = machine.yield.results;
            // in the order of one machine's inputs at each of them, for the keys
            const needs = inputs.filter(it => !placed(machine.entity, it.item)).map(it => ({ item: it.item, amount: it.per_craft }));
            return { most_crafts, passages: [...passagesOf(bringing, needs, "in"), ...(product.product_kind === "fluid" || machine.placement !== null ? []
                : passagesOf(movers.filter(it => at(it.source, "machine", machineId(machine))), [{ item: product.item, amount: product.expected_per_craft }], "out"))] };
        }), crafts));
        for (const input of inputs) {
            // the chest that a machine gets all of the item from, if it gets it from one
            const chests = ends.map(({ machine, bringing }) => {
                const from = bringing.filter(it => carries(it, input.item)).map(it => it.source), chest = from[0];
                return !placed(machine.entity, input.item) && chest?.type === "chest" && from.every(it => at(it, "chest", chest.id)) ? chest.id : null;
            });
            for (const chest of new Set(chests.filter(it => it !== null))) {
                const others = ends.reduce((sum, it, index) => chests[index] === chest ? sum : sum + it.most_crafts, 0);
                const amount = Math.max(0, crafts - others) * input.per_craft;
                const held = chest_needs.get(chest) ?? [], same = held.find(it => sameItem(it.item, input.item));
                if (same === undefined) chest_needs.set(chest, [...held, { item: input.item, amount }]);
                else same.amount += amount;
            }
        }
    }
    for (const [id, needs] of chest_needs) {
        if (config.chests?.find(it => it.id === id)?.type === "infinity-chest") continue;
        const passages = passagesOf(movers.filter(it => at(it.sink, "chest", id)), needs.filter(it => it.amount > 0 && !placed(EntityId.forChest(id).id, it.item)), "in");
        found.push(...shortPassages([{ most_crafts: Infinity, passages }], 1));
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
        const own = [...new Set(shortage.movers.filter(it => it.held_back).map(it => it.id))].sort();
        const key = own.join(), before = by_names.get(key);
        if (before === undefined || shortage.limit / shortage.need < before.limit / before.need) by_names.set(key, { ...shortage, own });
    }
    if (by_names.size === 0) return undefined;
    const numbers = (own: readonly string[], kind: string) => own.filter(id => id.startsWith(kind)).map(id => Number(id.slice(kind.length)));
    const why = [...by_names.values()].map(({ own, movers, limit, need }) => {
        const inserters = numbers(own, "inserter:"), drills = numbers(own, "drill:");
        const names = listedInText([...(inserters.length > 0 ? [insertersInSentence(inserters, build).text] : []), ...drills.map(id => theName(drillNameInText(id, build)))]);
        const others = movers.length > own.length ? ", together with what else moves the same items there," : "";
        const on_average = movers.some(it => it.mean) ? " on average" : "";
        return `Your own enable windows give ${names} too little time in this clock. In the ${figure(cycle)} ticks of the clock, `
            + `${own.length > 1 ? "they" : "it"}${others} can move at most ${figure(limit)} items${on_average}, and the target needs ${figure(need)}.`;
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
