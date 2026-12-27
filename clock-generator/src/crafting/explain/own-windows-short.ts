import { roundedDownWindowCycleTicks, subtickClockForWindowCycle, wholeBounds } from "../../common/subtick-window-cycle";
import { itemLabel, sameItem, type ItemRef } from "../../data/item-ref";
import type { Config } from "../../config/schema";
import { MiningDrill } from "../../entities";
import { EntityId } from "../../entities/entity-id";
import type { ConfigTraits, InserterTraits, MachineTraits } from "../../entities/traits/build-traits";
import { decimalOf } from "../../entities/traits/ratio";
import { traitsOf } from "../../entities/traits/traits-of";
import { computeMachineTargetRates } from "../generate/machine-target-rates";
import { graphOf } from "../plan/feasibility/assert-feasible";
import { buildViewOf, destroyedPerSecondOf, destroyersOf, exact } from "../plan/feasibility/demand";
import { capitalized, drillNameInText, insertersInSentence, listedInText, theName, type BuildToName } from "../names/entity-name";
import { ownWindowClocks, windowsOfClock, type InserterClock } from "../sequence/unplanned-inserter-clock";
import { BAR_ROUNDING, minedInTicks } from "../generate/mined-in-ticks";
import type { OwnWindowsText } from "./refused-clock";

/** A figure below another by less than this part of it is a rounding of the same figure */
const SAME = 1e-9;

/** A whole number over another, for a limit that is shown without any rounding of its own */
type Exact = readonly [bigint, bigint];

/** An inserter that brings an item to a machine or a chest, or that takes one out of a machine, or a drill that mines into one */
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
    /** The limit as it is; null where it is known only up to the rounding of its sums, and what is moved can be above it by as much */
    exact: Exact | null;
}

/** Movers that the target needs more of than they can move in one repeat of the clock */
interface Shortage {
    movers: readonly Mover[];
    limit: number;
    need: number;
}

/**
 * Machines that can stand in for each other, and what the target needs of them together a second at least: their "crafts" where
 * they give the same for the same, and only the "items" of their product where they do not, since a craft of one is not worth
 * a craft of another
 */
interface NeededMachines {
    machines: readonly MachineTraits[];
    counted: "crafts" | "items";
    per_second: number;
}

/** The swings an inserter can start in its windows in one repeat of the clock, or the ticks a drill is enabled in it */
interface Starts {
    /** On average, over as many repeats as there are */
    lasting: number;
    /** In a single repeat that begins with a free hand */
    single: number;
    /** `lasting` as it is; null where the clock's length is no whole number and does not fit the windows */
    exact: Exact | null;
}

/** What moves an unknown number of items, so that no place it serves is known to be short */
const unknownMover = (id: string): Mover => ({ id, limit: null, unlimited: null, held_back: false, mean: false, exact: null });

/** What an inserter is that moves `size` items at a time, `unlimited` times in a repeat of the clock with no enable windows, `starts` in its own */
function moverOf(id: string, size: number, unlimited: number, starts: Starts | undefined): Mover {
    const held_back = starts !== undefined && starts.lasting < unlimited * (1 - SAME), times = held_back ? starts.lasting : unlimited;
    const whole = (value: number) => Math.abs(value - Math.round(value)) <= SAME * Math.max(1, value);
    const mean = !whole(times) || !whole(times * size) || (held_back && starts.single > times * (1 + SAME));
    return { id, limit: times * size, unlimited: unlimited * size, held_back, mean, exact: mean ? null : [BigInt(Math.round(times * size)), 1n] };
}

/** The most repeats of the windows that are followed until the hand is free as late into them as it was before */
const MOST_PASSES = 1000;

/**
 * The most swings of `swing` ticks that can start in a repeat of `cycle` ticks while the windows are open. Each starts on the
 * first open tick after the one before is over, across windows and across repeats: nothing that starts later can start more.
 * The open ticks are those of the clock in the blueprint: the windows of a clock of p/q ticks open on other ticks in each of
 * q turns, and only where the exact position is inside them.
 */
function startsInWindows(clock: InserterClock, swing: number, cycle: number): Starts {
    const { window_cycle_ticks: period, scale: turns } = subtickClockForWindowCycle(clock.modulus)
        ?? { window_cycle_ticks: roundedDownWindowCycleTicks(clock.modulus), scale: 1 };
    const windows = [...windowsOfClock(clock)].sort((a, b) => a.start_inclusive - b.start_inclusive);
    /** The first and the last open tick of each window in each turn */
    const openings = Array.from({ length: turns }, (_, turn) => windows.flatMap(window => {
        const from = turn * period / turns;
        const open = wholeBounds(from + window.start_inclusive, Math.min(from + window.end_inclusive, Math.ceil((turn + 1) * period / turns - SAME) - 1));
        return open === null ? [] : [open];
    }));
    /** The swings that start in one turn, and the tick from which the hand is free after it */
    const startIn = (turn: number, free_at: number) => openings[turn].reduce(({ swings, free }, [first, last]) => {
        const start = Math.max(first, free), here = start > last ? 0 : Math.floor((last - start) / swing + SAME) + 1;
        return { swings: swings + here, free: here === 0 ? free : start + here * swing };
    }, { swings: 0, free: free_at });
    const inPeriod = (free_at: number) => openings.reduce(({ swings, free }, _, turn) => {
        const next = startIn(turn, free);
        return { swings: swings + next.swings, free: next.free };
    }, { swings: 0, free: free_at });

    // period after period, until one begins as an earlier one did: from there on they repeat
    const begun = new Map<string, { pass: number; swings: number }>();
    let free = 0, swings = 0, pass = 0, before: { pass: number; swings: number } | undefined;
    for (; pass < MOST_PASSES; pass++) {
        before = begun.get(free.toFixed(6));
        if (before !== undefined) break;
        begun.set(free.toFixed(6), { pass, swings });
        const made = inPeriod(free);
        swings += made.swings;
        free = Math.max(0, made.free - period);
    }
    const started = swings - (before?.swings ?? 0), periods = pass - (before?.pass ?? 0), a_period = started / periods;
    const repeats = cycle * turns / period, whole_repeats = Math.round(repeats);
    const lasting = a_period / turns * repeats, fits = Math.abs(repeats - whole_repeats) <= SAME * repeats;
    const exact: Exact | null = Number.isInteger(cycle) ? [BigInt(started) * BigInt(cycle), BigInt(periods) * BigInt(period)]
        : fits ? [BigInt(started) * BigInt(whole_repeats), BigInt(periods) * BigInt(turns)] : null;
    // a repeat that holds no whole number of turns of the windows holds more of them at one time than at another
    if (!fits) return { lasting, single: Infinity, exact };
    const single = Math.max(...openings.map((_, first) => {
        let hand_free = 0, held = 0;
        for (let step = 0; step < whole_repeats; step++) {
            const turn = first + step, next = startIn(turn % turns, hand_free - Math.floor(turn / turns) * period);
            held += next.swings;
            hand_free = next.free + Math.floor(turn / turns) * period;
        }
        return held;
    }));
    return { lasting, single, exact };
}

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

/** The most an inserter moves in one repeat: every swing that can start while its windows are open, with its largest hand */
function inserterMover(traits: InserterTraits, clock: InserterClock | undefined, cycle: number): Mover {
    const swing = swingTicks(traits), hand = Math.max(...traits.hand.by_item.map(it => it.hand));
    if (swing === null) return unknownMover(traits.entity);
    return moverOf(traits.entity, hand, cycle / swing, clock && startsInWindows(clock, swing, cycle));
}

/** The most a drill mines in one repeat: what both its bars make in every open tick. What an open tick mines drops in the next one. */
function drillMover(drill: MiningDrill, clock: InserterClock | undefined, cycle: number): Mover {
    const id = drill.entity_id.id, mined = minedInTicks(drill), open = clock && startsInWindows(clock, 1, cycle);
    if (mined === null) return unknownMover(id);
    const held_back = open !== undefined && open.lasting < cycle * (1 - SAME);
    const whole = Number.isInteger(cycle);
    const { lasting, single, exact: ticks } = held_back ? open : { lasting: cycle, single: whole ? cycle : Infinity, exact: whole ? [BigInt(cycle), 1n] as const : null };
    const limit = lasting * mined.per_tick, most = mined.most(single);
    const exact: Exact | null = ticks && mined.exact && [ticks[0] * BigInt(mined.exact.items), ticks[1] * BigInt(mined.exact.ticks)];
    return { id, limit, unlimited: cycle * mined.per_tick, held_back, exact,
        mean: exact === null || !Number.isFinite(most) || BigInt(most) * exact[1] > exact[0] };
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
function neededMachines(config: Config, traits: ConfigTraits): NeededMachines[] {
    // the target is what comes in, not what is made (`destroyedShort`)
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
    const visited = new Map<string, NeededMachines["counted"] | null>();
    const mined = (item: ItemRef) => nodes.some(it => it.kind === "drill" && sameItem(it.yield.results[0].item, item));
    /** What of the machines like this one, together, follows from the target: null for nothing */
    const follows = (machine: MachineTraits): NeededMachines["counted"] | null => {
        const known = visited.get(machine.entity);
        if (known !== undefined) return known;
        const product = machine.yield.results[0].item, is_target = sameItem(product, config.setpoint.item);
        const like = machines.filter(it => it.yield.results.some(result => makes(machine, result.item)));
        const counted = like.every(it => alike(machine, it)) ? "crafts" : "items";
        // a loop of machines asks for itself: its other ends decide
        visited.set(machine.entity, counted);
        const goesOnlyFromThem = () => like.every(it => it.placement === null) && !mined(product) && onlyFromThese(product, like);
        // where the crafts are not known, nor is what the build itself uses of the target's item, as an ingredient or as fuel
        const itemsAreKnown = () => like.every(it => sameItem(it.yield.results[0].item, product) && it.placement === null) && !mined(product)
            && !(is_target && inserters.some(it => it.config.sink.type === "machine" && it.traits.hand.items.some(item => sameItem(item, product))));
        const answer = (counted === "crafts" || itemsAreKnown()) && (is_target || goesOnlyFromThem()) ? counted : null;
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
            return taker !== undefined && taker.production.inputs.some(it => sameItem(it.item, product)) && follows(taker) === "crafts";
        });
    };
    const seen = new Set<string>();
    return machines.flatMap(machine => {
        const counted = follows(machine);
        if (counted === null || seen.has(machine.entity)) return [];
        const like = machines.filter(it => makes(it, machine.yield.results[0].item));
        like.forEach(it => seen.add(it.entity));
        const items = like.reduce((sum, it) => sum + (planned.get(it.entity) ?? 0), 0);
        return [{ machines: like, counted, per_second: counted === "items" ? items : items / machine.yield.results[0].expected_per_craft }];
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
 * Where machines that stand in for each other cannot make the crafts needed of them, since the user's windows hold back what
 * serves them. Crafts stand for items where a passage counts one item a craft.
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
 * Where the inserters that bring the target from outside cannot bring what is to be destroyed of it. Those that bring back what
 * the machines give back are not among them: the planner's graph tells them apart, for the plan of the target too.
 */
function destroyedShort(config: Config, inserters: readonly Mover[], cycle: number): Shortage[] {
    const built = graphOf(config);
    if (built === null) return [];
    const view = buildViewOf(built.facts, built.graph), { item, per_copy } = view.facts.target, key = `in ${itemLabel(item)}`;
    return shortPassages(destroyersOf(view).map(it => ({
        most_crafts: destroyedPerSecondOf([it]).toDecimal() * cycle / 60,
        passages: [{ key, movers: inserters.filter(({ id }) => it.edges.some(edge => edge.entity === id)), per_craft: 1 }],
    })), exact(per_copy).toDecimal() * cycle / 60);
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
        return node?.kind !== "drill" ? [] : [{ source: null, sink: it.target, items: [node.yield.results[0].item], mover: drillMover(MiningDrill.fromConfig(it), clocks.get(id), cycle) }];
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
    const found: Shortage[] = config.setpoint.counts === "destroyed" ? destroyedShort(config, inserters.map(it => it.mover), cycle) : [];
    const chest_needs = new Map<number, { item: ItemRef; amount: number }[]>();
    for (const { machines: like, counted, per_second } of neededMachines(config, traits)) {
        const crafts = per_second * cycle / 60;
        if (crafts === 0) continue;
        if (counted === "items") {
            found.push(...shortPassages(like.map(machine => {
                const [product] = machine.yield.results, taking = movers.filter(it => at(it.source, "machine", machineId(machine)));
                return { most_crafts: decimalOf(product.per_second) * cycle / 60, passages: product.product_kind === "fluid" ? [] : passagesOf(taking, [{ item: product.item, amount: 1 }], "out") };
            }), crafts));
            continue;
        }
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

const figure = (value: number, decimals = 2) => value.toFixed(decimals).replace(/\.?0+$/, "");

/** The limit, never below what can be moved, and the need: with two decimals, or as many more as show that the limit is the smaller one and not 0 */
function figuresOf({ movers, limit, need }: Shortage): { limit: string; need: string } {
    let decimals = limit > 0 && limit < 0.005 ? 1 - Math.floor(Math.log10(limit)) : 2;
    const with_drill = movers.some(it => it.id.startsWith("drill:"));
    const exact = movers.reduce<Exact | null>((sum, it) => sum && it.exact && [sum[0] * it.exact[1] + it.exact[0] * sum[1], sum[1] * it.exact[1]], [0n, 1n]);
    /** The limit in units of the last decimal. A drill's is rounded up from the exact one, or else to the next figure above it, also where it looks like a figure itself. */
    const units = (scale: number): number => {
        if (!with_drill) return Math.ceil(limit * scale * (1 - SAME));
        if (exact === null) return Math.floor(limit * scale * (1 + BAR_ROUNDING)) + 1;
        return Number((exact[0] * BigInt(scale) + exact[1] - 1n) / exact[1]);
    };
    const roundedUp = () => units(10 ** decimals) / 10 ** decimals;
    while (decimals < 12 && roundedUp() >= Number(need.toFixed(decimals))) decimals++;
    return { limit: figure(roundedUp(), decimals), need: figure(need, decimals) };
}

/**
 * What the `unstable` note says where the user's own enable windows are the cause (`shortagesOf`), naming the inserters
 * and drills that have them; undefined where they are not known to be. `cycle` is the clock's length in ticks as it is listed: a clock rounded down repeats sooner.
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
    const numbers = (own: readonly string[], kind: string) => own.filter(id => id.startsWith(kind)).map(id => Number(id.slice(kind.length))).sort((a, b) => a - b);
    const why = [...by_names.values()].map(shortage => {
        const { own, movers } = shortage, { limit, need } = figuresOf(shortage);
        const inserters = numbers(own, "inserter:"), drills = numbers(own, "drill:");
        const names = listedInText([...(inserters.length > 0 ? [insertersInSentence(inserters, build).text] : []), ...drills.map(id => theName(drillNameInText(id, build)))]);
        const others = movers.length > own.length ? ", together with what else moves the same items there," : "";
        const on_average = movers.some(it => it.mean) ? " on average" : "";
        return `Your own enable windows give ${names} too little time in this clock. In the ${figure(cycle)} ticks of the clock, `
            + `${own.length > 1 ? "they" : "it"}${others} can move at most ${limit} item${limit === "1" ? "" : "s"}${on_average}, and the target needs ${need}.`;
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
